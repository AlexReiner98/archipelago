/**
 * The code plugin: the MCP tool `code`, a trial. An agent sends one script,
 * which calls some of the map's other tools and returns only what it needs:
 * memory work across many items at once (spec/memory.md), beside the three
 * memory tools an agent uses for one search or one item.
 *
 * - Any run whose calls the host can make as its own (`run.call`): a hooked
 *   Claude Code call, or a client's MCP session. Never a guessed run, which
 *   has no `run.call`. A hosted map has hosted.ts instead of this file
 *   (app/tree.ts), so only a map on the person's own machine runs scripts.
 * - A script sends a tool's name and arguments, nothing else. Each name is
 *   checked here against the allowed list, and the call is made with
 *   `run.call`, as the run's own, so nodes hear it and it is recorded. A
 *   script is never given the run, the actor, or any action.
 * - What runs the script is `code.executor` (process.ts provides it). The
 *   checks here don't depend on it. Neither is a security boundary.
 *
 * The exchange cuts a call's long text, so the latest scripts are kept here
 * whole for the page: only in memory, `keep` of them, read with the action
 * `code.scripts`, which writes nothing.
 *
 * Injects mcp.host, code.executor and action.register.
 */
import type { ActionRegister } from "../../spec/action.ts";
import type { Json } from "../../spec/common.ts";
import type { Context, Plugin } from "../../runtime/core.ts";
import { deeper, EXECUTOR, type Ended, type Executor, type Limits, type Reply } from "./executor.ts";
import { HOST, type McpHost, type ToolDef, type ToolResult, type ToolRun } from "../mcp/host.ts";
import { ARGS_KEPT, ERROR_KEPT, READ, RESULT_KEPT, SAID_KEPT, type Call, type CodeState, type Script } from "./log.ts";
import { describe, NAME } from "./sdk.ts";

export const TOOL = "code";
/** The tools a script can never call, whatever the config says: any action at all, the run, the harness's record, or this one. */
export const NEVER: readonly string[] = ["act", "tell", "run", TOOL];
/** The memory tools: a script reads with recall and writes only through remember and forget, each call one change set. */
export const ALLOW: readonly string[] = ["recall", "remember", "forget"];

/** `together` is 1 because Claude Code's adapter runs inner calls one at a time: one handed over early could still start after its script ended. */
export const LIMITS: Limits = { source: 20_000, time: 10_000, memory: 64, calls: 50, together: 1, message: 20_000, output: 40_000 };
/** The most a config can set each limit to. */
export const MOST: Limits = { source: 100_000, time: 60_000, memory: 512, calls: 200, together: 16, message: 100_000, output: 200_000 };
/** How many tools a config can allow. */
const ALLOW_MOST = 20;
/** How long an error or a refusal is, at most, for the script and the agent, in characters. */
const ERROR_MAX = 2000;
/** How long the answer waits for calls still running once a script is over, in ms, and the most a config can set. */
const GRACE = 30_000;
const GRACE_MOST = 60_000;

export interface CodeConfig {
  /** The tools a script can call. Default ALLOW. A tool in NEVER is left out. */
  allow?: string[];
  /** Over LIMITS, each from 1 to MOST. */
  limits?: Partial<Limits>;
  /** How many scripts run at once, for every agent together. Default 2. */
  scripts?: number;
  /** How many scripts the record keeps. Default 20. */
  keep?: number;
  /** How long the answer waits, once a script is over, for calls that are still running, in ms. Default 30000. */
  grace?: number;
}

const whole = (name: string, v: unknown, most: number): number => {
  if (!Number.isSafeInteger(v) || (v as number) < 1 || (v as number) > most) throw new Error(`code: ${name} is a whole number from 1 to ${most}`);
  return v as number;
};

/** The limits a config gives. Throws when one isn't known, or is out of range. */
export function limitsOf(given: Partial<Limits> = {}): Limits {
  const out = { ...LIMITS };
  for (const [k, v] of Object.entries(given)) {
    if (!Object.hasOwn(MOST, k)) throw new Error(`code: there is no limit ${k}`);
    out[k as keyof Limits] = whole(`limits.${k}`, v, MOST[k as keyof Limits]);
  }
  return out;
}

/** The tools a config allows, without the ones that are never allowed. Throws when it isn't a list of names. */
export function allowOf(given: readonly string[] = ALLOW): string[] {
  if (!Array.isArray(given) || given.length > ALLOW_MOST || given.some((n) => typeof n !== "string" || !NAME.test(n))) throw new Error(`code: allow is a list of at most ${ALLOW_MOST} tool names`);
  return [...new Set(given)].filter((n) => !NEVER.includes(n));
}

const cut = (text: string, most: number) => (text.length > most ? `${text.slice(0, most)}… (${text.length - most} more)` : text);
const bytes = (text: string) => Buffer.byteLength(text);
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** What nodes said, each thing once. Never cut: a node may not say the same words again in this context. */
export const saidOf = (all: readonly string[]): string => [...new Set(all)].join("\n\n");

/** The trace the agent gets: each call's name, how long it took, whether it worked, and its size. */
const traceOf = (calls: readonly Call[]): Json =>
  calls.map((c) => ({ tool: c.tool, ...(c.ms === undefined ? { unfinished: true } : { ms: c.ms, ok: c.state === "ok", bytes: c.bytes ?? 0 }) }));

const code: Plugin<CodeConfig> = {
  id: "code",
  about: "A trial tool: an agent sends one script to work on many things at once.",
  category: "agents",
  inject: [HOST, EXECUTOR, "action.register"],
  apply(ctx: Context, config: CodeConfig = {}) {
    const host = ctx.get<McpHost>(HOST);
    const executor = ctx.get<Executor>(EXECUTOR);
    const limits = limitsOf(config.limits);
    const allow = allowOf(config.allow);
    const most = whole("scripts", config.scripts ?? 2, 8);
    const keep = whole("keep", config.keep ?? 20, 100);
    const grace = whole("grace", config.grace ?? GRACE, GRACE_MOST);

    const since = new Date().toISOString();
    const scripts: Script[] = [];
    const refused: CodeState["refused"] = { count: 0 };
    const running = new Map<AbortController, Promise<unknown>>();
    let made = 0;

    // Unloading stops each script, and waits until its process is gone.
    let unload!: () => void;
    const unloading = new Promise<void>((ok) => void (unload = ok));
    ctx.effect(() => async () => {
      const all = [...running.values()];
      unload();
      for (const stop of running.keys()) stop.abort();
      await Promise.all(all);
    });

    /** The allowed tools that are served now. */
    const served = (): ToolDef[] => (host.tools?.() ?? []).filter((t) => allow.includes(t.name));
    const now = () => Math.round(performance.now());

    const refuse = (why: string): ToolResult => {
      refused.count++;
      refused.last = { time: new Date().toISOString(), why };
      return { text: why, isError: true };
    };

    /** Runs one script, and keeps its record up to date as it goes. */
    const runScript = async (source: string, run: ToolRun, stop: AbortController): Promise<ToolResult> => {
      const script: Script = { id: `s${++made}`, run: run.run, actor: run.actor.id, time: new Date().toISOString(), state: "running", made: 0, source: source.slice(0, limits.source), limits, calls: [] };
      scripts.unshift(script);
      scripts.length = Math.min(scripts.length, keep);
      const began = now();

      const said: string[] = [];
      /** The calls that reached a tool and haven't ended. */
      const flying = new Set<Promise<void>>();
      /** Set once the script is over: no call is made after that. */
      let over = false;
      /** Set once the answer is made: the record doesn't change after that. */
      let answered = false;
      /** The limit this plugin stopped the script at. The executor only knows that it was stopped. */
      let hit: Ended | undefined;

      // `together` calls at once: the others wait their turn.
      let busy = 0;
      const turns: (() => void)[] = [];
      const turn = () => (busy < limits.together ? (busy++, Promise.resolve()) : new Promise<void>((ok) => void turns.push(ok)));
      const next = () => {
        const first = turns.shift();
        if (first) first();
        else busy--;
      };

      const ended = { ok: false, error: "The script has ended." } as const;
      const call = async (tool: string, args: { [key: string]: Json }): Promise<Reply> => {
        if (over) return ended;
        if (script.made >= limits.calls) {
          over = true;
          hit = { state: "limit", limit: "calls", error: `The script made more than ${limits.calls} calls.` };
          stop.abort();
          return ended;
        }
        const entry: Call = { tool: cut(tool, 40), args: cut(JSON.stringify(args), ARGS_KEPT), at: now() - began, state: "waiting" };
        script.calls.push(entry);
        script.made = script.calls.length;
        const finish = (reply: Reply, size = 0): Reply => {
          if (!answered) Object.assign(entry, { state: reply.ok ? "ok" : "failed", ms: now() - began - entry.at, bytes: size, ...(reply.ok ? {} : { error: cut(reply.error, ERROR_KEPT) }) });
          return reply;
        };
        if (!allow.includes(tool) || NEVER.includes(tool)) return finish({ ok: false, error: `A script can't call ${cut(tool, 40)}. It can call ${allow.join(", ") || "nothing"}.` });
        if (!served().some((t) => t.name === tool)) return finish({ ok: false, error: `${tool} isn't served now.` });

        await turn();
        if (over) {
          next();
          return ended;
        }
        entry.state = "running";
        entry.waited = now() - began - entry.at;
        const one = (async (): Promise<Reply> => {
          try {
            const out = await run.call!(tool, args);
            if (out.said && !answered) said.push(out.said);
            const size = bytes(out.text);
            // A node's refusal has no text of the tool's own, and its words are for the agent, not the script.
            if (out.isError) return finish({ ok: false, error: out.text ? `${tool}: ${cut(out.text, ERROR_MAX)}` : `A node on the map refused ${tool}. What it said comes back with the script's answer.` }, size);
            try {
              return finish({ ok: true, value: JSON.parse(out.text) as Json }, size);
            } catch {
              return finish({ ok: false, error: `${tool}'s answer isn't JSON, so a script can't use it.` }, size);
            }
          } catch (e) {
            return finish({ ok: false, error: `${tool} failed: ${cut(message(e), ERROR_MAX)}` });
          } finally {
            next();
          }
        })();
        const flight = one.then(() => void flying.delete(flight));
        flying.add(flight);
        return one;
      };

      let how: Ended;
      if (source.length > limits.source) how = { state: "limit", limit: "source", error: `The script is ${source.length} characters long, and can be at most ${limits.source}.` };
      else {
        const job = { source, tools: served().map((t) => t.name), limits, call, signal: stop.signal };
        how = await executor.run(job).catch((e: unknown): Ended => ({ state: "error", error: `The script couldn't be run: ${cut(message(e), ERROR_MAX)}` }));
      }
      over = true;
      for (const go of turns.splice(0)) go();
      if (hit) how = hit;
      // The answer is checked again, whatever the executor is.
      let result: string | undefined;
      if (how.state === "done") {
        const json = deeper(how.value) ? undefined : JSON.stringify(how.value ?? null);
        if (json === undefined) how = { state: "error", error: "What the script returned is nested too deeply." };
        else if (bytes(json) > limits.output) how = { state: "limit", limit: "output", error: `The script returned more than ${limits.output} bytes. Return less.` };
        else result = json;
      }
      // However the script ended, a call that was handed over can still reach nodes, and what they say belongs in the
      // answer. So it waits for those calls, but not forever, and not when the plugin unloads.
      if (flying.size) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([Promise.all(flying), unloading, new Promise<void>((ok) => void (timer = setTimeout(ok, grace)))]);
        clearTimeout(timer);
      }
      answered = true;

      const ms = now() - began;
      const heard = saidOf(said);
      Object.assign(script, { state: how.state, ms, ...(heard ? { said: cut(heard, SAID_KEPT) } : {}) });
      const tail = { calls: traceOf(script.calls), ms };
      let text: string;
      if (how.state === "done") {
        Object.assign(script, { result: cut(result!, RESULT_KEPT), bytes: bytes(result!) });
        text = JSON.stringify({ value: how.value ?? null, ...tail });
      } else {
        const limit = how.state === "limit" ? { limit: how.limit } : {};
        Object.assign(script, { error: how.error, ...limit });
        text = JSON.stringify({ error: how.error, ...limit, ...tail });
      }
      return { text: heard ? `${text}\n\n${heard}` : text, ...(how.state === "done" ? {} : { isError: true }) };
    };

    // With no list of tools, the description can't say what a script can call, so the tool isn't added.
    if (host.tools) {
      host.add({
        name: TOOL,
        description: () => describe(served(), limits),
        annotations: { readOnlyHint: false, destructiveHint: allow.includes("forget"), openWorldHint: false },
        inputSchema: { type: "object", properties: { script: { type: "string", description: `Plain JavaScript, at most ${limits.source} characters.` } }, required: ["script"] },
        async call({ script: source }, run) {
          if (!run) return refuse("The code tool needs to know whose call this is, and this server can't tell. Use the other tools.");
          if (!run.call) return refuse("The code tool isn't available for this call: this server can't make a script's calls as yours. Use the other tools.");
          if (typeof source !== "string" || !source.trim()) return refuse("Give script: the JavaScript to run.");
          if (running.size >= most) return refuse(`${most} scripts are already running. Try again when one has ended.`);
          const stop = new AbortController();
          const done = runScript(source, run, stop);
          running.set(stop, done.catch(() => {}));
          return done.finally(() => running.delete(stop));
        },
      });
    }

    ctx.get<ActionRegister>("action.register").register({
      name: READ,
      title: "The code tool's state, and its latest scripts",
      doc: "Whether the code tool can be used, its limits, and the latest scripts, newest first. id gives that script whole: its source, calls, and result or error. They are kept only in memory. Writes nothing.",
      input: { type: "object", properties: { id: { type: "string", description: "A script's id, from the list." } } },
      async run({ id }: { id?: string }) {
        const script = id ? scripts.find((s) => s.id === id) : undefined;
        const state: CodeState = {
          ...(host.tools ? { state: "on" } : { state: "unavailable", why: "This server's tools can't call each other yet, so there is nothing a script can call." }),
          allow,
          tools: served().map((t) => t.name),
          limits,
          executor: executor.about,
          refused,
          keep,
          since,
          scripts: scripts.map(({ id, run, actor, time, state, limit, ms, made }) => ({ id, run, actor, time, state, made, ...(limit ? { limit } : {}), ...(ms === undefined ? {} : { ms }) })),
          ...(script ? { script } : {}),
        };
        return structuredClone(state) as unknown as Json;
      },
    });
  },
};

export default code;
