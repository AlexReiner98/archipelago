/**
 * The Claude Code adapter. Claude Code's hooks and an MCP server become
 * callers of `agent.run`: what a hook or tool tells the model is what the
 * nodes say or refuse at a place, and what the agent does comes in as an act.
 * Nothing past this plugin knows which harness is running.
 *
 * One HTTP server, the plugin's effect (it closes when the plugin unloads):
 * - `POST /hook`: Claude Code's http hooks post their input here and print
 *   the answer (see mapping.ts): JSON, but PreCompact's, which is plain text.
 * - `POST /mcp`: a streamable-HTTP MCP server (see mcp.ts), serving the
 *   tools plugins add through `mcp.host`, which this plugin provides. A client
 *   without hooks gets an `Mcp-Session-Id` on `initialize`, and its session
 *   is a run of its own (`mcp-<id>`, the client as agent); `DELETE /mcp`
 *   ends it, and so does a quiet `idleMinutes`. It is told (HOOKLESS) that
 *   only its tool calls are recorded, and how a Claude Code session gets hooks.
 *
 * Each run (a Claude Code session) gets its own context, intercepted with the
 * agent as actor and the session id as run, so every call is the run's.
 */
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { open, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { ActionInvoke, ActionList } from "../../spec/action.ts";
import type { Dispose } from "../../spec/common.ts";
import { Refused } from "../../spec/common.ts";
import type { InnerResult, McpHost, ToolDef, ToolResult, ToolRun } from "../mcp/host.ts";
import { HOST } from "../mcp/host.ts";
import type { AgentRun, AgentTree, Place } from "../../spec/agent.ts";
import { CONTEXT_MAX, type Speakers } from "./context.ts";
import type { Actor, Json, Time } from "../../spec/common.ts";
import { META } from "../../spec/common.ts";
import type { ExchangeAppend, ExchangeRead } from "../../spec/exchange.ts";
import { checkBatches, record, RUNS_METHOD } from "./intake.ts";
import { LIMIT_MAX } from "../../spec/graph.ts";
import type { Context, Plugin } from "../../runtime/core.ts";
import { refuse, type LocalAccess } from "../../runtime/guard.ts";
import { handle, lastAssistantText, plainOf, refusalText, runIdOf, spoken, trim, type HookInput, type HookOutput, type Load, type RecordedCall, type RunPort } from "./mapping.ts";
import { rpc, type JsonRpc } from "./mcp.ts";
import { TRANSCRIPT_FIELD, TRANSCRIPT_HEADER, transcriptPath, type Sent } from "./slim.ts";

/** The places a run without hooks reaches: its start, and each tool call and result. */
export const MCP_REACHES = ["session_start", "tool:<name>", "tool_result:<name>"];

/** The agent an MCP client is, from the name it gives at `initialize`. */
export function clientActor(name: unknown): Actor {
  const id = String(typeof name === "string" && name ? name : "mcp-client").toLowerCase().replace(/[^a-z0-9._-]+/g, "-").slice(0, 60);
  return { id, kind: "agent" };
}

/**
 * The agent an MCP session acts as. The name is the client's own word, so it
 * is taken as the agent only for a request straight from this machine with
 * no person named: the person at it, whose agents a map may lend rights by
 * name (share `agents`). With a person a host in front names, it is that
 * person's (`<client>:<person>`); through a host with no person, no one's
 * (`<client>:unnamed`). Either acts for no one until lent rights, whatever
 * name the client gives.
 */
export function sessionActor(name: unknown, person: string | undefined, local: boolean): Actor {
  const { id } = clientActor(name);
  if (person) return { id: `${id}:${person}`, kind: "agent" };
  return local ? { id, kind: "agent" } : { id: `${id}:unnamed`, kind: "agent" };
}

/** Whether a request came straight to this server on this machine: its Host is the loopback one, not a host in front. */
export function fromHere(req: IncomingMessage): boolean {
  const port = req.socket.localPort;
  return req.headers.host === `127.0.0.1:${port}` || req.headers.host === `localhost:${port}`;
}

/**
 * `hosts` and `origins` add to what the runtime's guard answers: a request
 * with another Host, or with an Origin that is not the adapter's own or one
 * of these, is refused 403. Hooks and MCP clients send no Origin.
 */
export interface ClaudeCodeConfig extends LocalAccess {
  /** The port to listen on, on 127.0.0.1. 0 picks a free one. Default 5181. */
  port?: number;
  /** Who the agent is. Default `{ id: "claude-code", kind: "agent" }`. */
  agent?: Actor;
  /** The name the MCP server is added to Claude Code under: its tools are `mcp__<name>__<tool>`. Default `archipelago`. */
  name?: string;
  /** Told the port once listening (tests use port 0). */
  onListen?: (port: number) => void;
  /**
   * Whether the transcript a hook names is opened on this server's own disk. Default true. A server elsewhere
   * sets false: a hook's path names a file on another machine, and it reads only the pages the hook sends.
   */
  files?: boolean;
  /** Minutes a hook-less MCP session may be quiet before it is ended, and its run with it. Default 10. */
  idleMinutes?: number;
  /**
   * A hook's context at most, in characters. Default 9000 (CONTEXT_MAX), under the 10,000 Claude Code keeps
   * before it moves the rest to a file: past it, nodes are listed a line each (context.ts `fitted`).
   */
  contextMax?: number;
  /**
   * On a shared map: the header a host in front sets to the signed-in person's id, on every request it
   * passes on. Each run started through it (a hooked session, or an MCP session such as claude.ai's or
   * ChatGPT's) gets the fact `person`. Whatever a client sends as that person is dropped. A run is then
   * bound to its person: a hook or MCP request naming another person's session is refused (403, or MCP's
   * "Session not found"), and a call of Claude Code's own MCP server is never given a run it can't name.
   */
  personHeader?: string;
}

/** A person's id as a host in front names them (as the bridge's): letters, digits and . _ @ -, at most 128 long. */
const PERSON_ID = /^[A-Za-z0-9][\w.@-]{0,127}$/;

/** The person a host in front names on this request, if `header` is set and its value is an id. */
export function personOf(req: IncomingMessage, header: string | undefined): string | undefined {
  if (!header) return undefined;
  const raw = req.headers[header.toLowerCase()];
  return typeof raw === "string" && PERSON_ID.test(raw) ? raw : undefined;
}

/**
 * What a client without hooks is told: on `initialize` (MCP's `instructions`)
 * and with its first tool's answer, since a script reads no instructions.
 */
export const HOOKLESS =
  "Only your calls to these tools are recorded on this map, not your prompts or your other tools. " +
  "If you are a Claude Code session, get Archipelago's hooks: connect your folder with the act tool (action connect.here, folder: your working folder) " +
  "and ask the person to start a new session there; or, in a terminal in a checkout of the repository, ask them to restart with " +
  "claude --settings plugins/claude-code/settings.json --mcp-config plugins/claude-code/mcp.json. Keep asking until a session with the hooks starts. A chat client that has no hooks can go on as it is. " +
  "Keep one MCP session open for the whole run: each new one is a run of its own, ended after a quiet while.";

/**
 * The connect plugin's answer to which agent a run in a folder acts as (plugins/connect): the agent of the folder's
 * connection, which acts for whoever connected it. Absent, every run acts as the adapter's own agent.
 */
export const RUNS_AS = "connect.runs_as";

/** The transcript plugin's action for a page a hook sent (plugins/transcript). */
const TAKE = "transcript.take";

const BODY_MAX = 32 * 1024 * 1024;

function body(req: IncomingMessage): Promise<string> {
  return new Promise((ok, fail) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > BODY_MAX) {
        fail(new Error("body too large"));
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => ok(Buffer.concat(chunks).toString("utf8")));
    req.on("error", fail);
  });
}

function send(res: ServerResponse, status: number, value?: unknown): void {
  if (value === undefined) {
    res.writeHead(status).end();
    return;
  }
  res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value));
}

/** An MCP session of a client without hooks: a run of its own. */
interface Session {
  run: string;
  actor: Actor;
  client: string;
  state: RunState;
  /** The person a host in front signed in, when the map is shared: the run's fact `person`. */
  person?: string;
  /** When it was last heard from (ms): quiet past `idleMinutes`, it is ended. */
  last: number;
}

interface RunState extends RunPort {
  /** Who the run acts as: its folder's agent (connect.runs_as), else the adapter's own; no one's for a person a host named. */
  actor: Actor;
  /** `action.invoke` from the run's context: the agent's `act` calls. */
  invoke: ActionInvoke;
  /** Hooks of one run are handled one at a time, in the order they came. */
  queue: Promise<unknown>;
}

type Args = { [key: string]: Json };
/** Takes one step of a run's record: in the run's turn, or at once in a call that holds it. */
type Step = <T>(step: () => Promise<T>) => Promise<T>;

const failure = (tool: string, err: unknown) => `${tool} failed: ${(err as Error)?.message ?? String(err)}`;

async function transcript(input: HookInput): Promise<string | undefined> {
  if (!input.transcript_path) return undefined;
  try {
    return await readFile(input.transcript_path, "utf8");
  } catch {
    return undefined;
  }
}

/** The transcript from a byte offset, up to its last whole line. */
async function transcriptFrom(input: HookInput, offset: number): Promise<{ text: string; end: number } | undefined> {
  if (!input.transcript_path) return undefined;
  let file;
  try {
    file = await open(input.transcript_path, "r");
  } catch {
    return undefined;
  }
  try {
    const size = (await file.stat()).size;
    if (size <= offset) return { text: "", end: size < offset ? 0 : offset };
    const buf = Buffer.alloc(size - offset);
    const { bytesRead } = await file.read(buf, 0, buf.length, offset);
    const whole = buf.subarray(0, bytesRead).lastIndexOf(10) + 1;
    return { text: buf.subarray(0, whole).toString("utf8"), end: offset + whole };
  } finally {
    await file.close();
  }
}

async function lastReply(input: HookInput): Promise<string | undefined> {
  const text = await transcript(input);
  return text === undefined ? undefined : lastAssistantText(text);
}

/** Nothing: a transcript this server doesn't open. */
const unread = async () => undefined;

const claudeCode: Plugin<ClaudeCodeConfig> = {
  id: "claude-code",
  about: "Connects Claude Code: its sessions report here and hear what the map says.",
  category: "agents",
  inject: ["agent.run", "agent.tree", "action.invoke", "action.list", "exchange.read", "exchange.append"],
  async apply(ctx: Context, config: ClaudeCodeConfig = {}) {
    const actor: Actor = config.agent ?? { id: "claude-code", kind: "agent" };
    const actions = ctx.get<ActionList>("action.list");
    const files = config.files !== false;
    /**
     * What a hook is told of its transcript (`x-archipelago-transcript`): `own` when this server reads the
     * file itself, or keeps no transcript; else `send <bytes>`, where the run's next page starts, after the
     * page it sent, if any, is taken.
     */
    const pageAnswer = async (input: HookInput, page: Sent | undefined): Promise<string> => {
      if (!actions.list().some((a) => a.name === TAKE)) return "own";
      const sub = typeof input.agent_id === "string" && !!input.agent_id;
      const path = transcriptPath(input, sub);
      if (files && path && existsSync(path)) return "own";
      const run = runIdOf(input);
      const sent: Sent = page && typeof page === "object" ? page : { from: 0, to: 0, size: 0, lines: [] };
      const out = await runOf(run).invoke.invoke({
        action: TAKE,
        input: { run, from: sent.from, to: sent.to, lines: sent.lines as never, ...(typeof sent.size === "number" ? { size: sent.size } : {}), ...(typeof sent.skipped === "number" ? { skipped: sent.skipped } : {}) },
        authority: { of: "agent", basis: "Claude Code's hook read its transcript where it ran" },
        reason: "A page of the run's transcript, as numbers",
      });
      return out.ok ? `send ${(out.output as { at: number }).at}` : "send 0";
    };
    const read = ctx.get<ExchangeRead>("exchange.read");
    // Edition 22 (proposed): runs the relay read from transcripts are recorded here, not through agent.run (intake.ts).
    const append = ctx.get<ExchangeAppend>("exchange.append");
    const tree = ctx.get<AgentTree>("agent.tree");
    /** Who a node is, as loaded now: its title tags its words, its kind orders session_start. */
    const speakers: Speakers = (id) => {
      const n = tree.nodes().find((x) => x.id === id);
      return n && { title: n.title, kind: n.kind, ...(n.source ? { source: n.source } : {}) };
    };
    /** The run's tool acts on the record, from `since` on. */
    const recorded = async (run: string, since?: Time): Promise<RecordedCall[]> => {
      const out: RecordedCall[] = [];
      for (let p = await read.events(run, { limit: LIMIT_MAX }); ; p = await read.events(run, { limit: LIMIT_MAX, after: p.next })) {
        for (const e of p.items) {
          if (e.kind !== "act" || e.act?.kind !== "tool" || !e.place || (since && e.time < since)) continue;
          out.push({ place: e.place, ...(e.act.input !== undefined ? { input: e.act.input } : {}) });
        }
        if (!p.next) return out;
      }
    };
    /** How many times each skill:/memory: place was reached in the run: one count per moment said there. */
    const loadedSaid = async (run: string): Promise<Map<Place, number>> => {
      const moments = new Map<Place, Set<string>>();
      for (let p = await read.events(run, { limit: LIMIT_MAX }); ; p = await read.events(run, { limit: LIMIT_MAX, after: p.next })) {
        for (const e of p.items) {
          if (e.kind !== "say" || !e.place || !/^(skill|memory):/.test(e.place)) continue;
          const set = moments.get(e.place) ?? new Set();
          set.add(e.time);
          moments.set(e.place, set);
        }
        if (!p.next) return new Map([...moments].map(([place, s]) => [place, s.size]));
      }
    };
    const home = homedir();
    const prefix = `mcp__${config.name ?? "archipelago"}__`;
    /** The tools plugins added through `mcp.host`, in the order they came. */
    const tools = new Map<string, ToolDef>();
    const runs = new Map<string, RunState>();
    /** Calls of this server's tools, by tool use id, to the run that was about to make them. */
    const hearing = new Map<string, string>();
    let lastHearing: string | undefined;
    /**
     * On a shared map (`personHeader`), the person each run id was first heard from ("" for none), kept
     * after the run ends: a request from anyone else never reaches that run, so a member who reads another's
     * session id (on the exchange) can neither drive nor read their run.
     */
    const owners = new Map<string, string>();
    /** Whether `person` may act in run `run`: the first to reach it binds it. Always, on a map not shared. */
    const owns = (run: string, person: string | undefined): boolean => {
      if (!config.personHeader) return true;
      const owner = owners.get(run);
      if (owner === undefined) {
        owners.set(run, person ?? "");
        return true;
      }
      return owner === (person ?? "");
    };

    /** Who each run acts as, settled when it is first heard from (`actorFor`). */
    const actorOfRun = new Map<string, Actor>();
    const ask = ctx.get<ActionInvoke>("action.invoke");
    /**
     * Who a run acts as, asked once, when it is first heard from: the agent of its folder's connection (connect.runs_as),
     * which acts for whoever connected the folder. With a person a host in front named, only their own connection's;
     * none, an agent of no one, never the adapter's own, which config may lend the person at this machine.
     */
    const actorFor = async (input: HookInput): Promise<Actor> => {
      const person = input.archipelago_person;
      if (typeof input.cwd === "string" && input.cwd && actions.list().some((a) => a.name === RUNS_AS)) {
        const out = await ask
          .invoke({
            action: RUNS_AS,
            input: { folder: input.cwd, ...(person ? { person: `person:${person}` } : {}) },
            authority: { of: "agent", basis: "a run's first hook names its folder" },
            reason: "Which agent this run acts as",
          })
          .catch(() => undefined);
        const agent = out?.ok ? (out.output as { agent?: unknown } | null)?.agent : undefined;
        if (typeof agent === "string" && agent) return { id: agent, kind: "agent" };
      }
      return person ? { id: `${actor.id}:unconnected:${person}`, kind: "agent" } : actor;
    };

    const runOf = (session: string): RunState => {
      let state = runs.get(session);
      if (!state) {
        const as = actorOfRun.get(session) ?? actor;
        const runCtx = ctx.intercept({ [META.actor]: as, [META.run]: session });
        state = { actor: as, agent: runCtx.get<AgentRun>("agent.run"), invoke: runCtx.get<ActionInvoke>("action.invoke"), begun: false, seen: new Set(), queue: Promise.resolve() };
        runs.set(session, state);
      }
      return state;
    };

    const hook = (input: HookInput): Promise<HookOutput> => {
      const key = runIdOf(input);
      const state = runOf(key);
      if (input.hook_event_name === "PreToolUse" && input.tool_name?.startsWith(prefix)) {
        if (input.tool_use_id) hearing.set(input.tool_use_id, key);
        lastHearing = key;
      }
      const next = state.queue.then(() => handle(input, state, {
        actor: state.actor,
        ...(files ? { lastReply, transcript, transcriptFrom } : { lastReply: unread, transcript: unread, transcriptFrom: unread }),
        recorded,
        loadedSaid,
        home,
        speakers,
        ...(config.contextMax !== undefined ? { contextMax: config.contextMax } : {}),
        // A node to say the load, when a plugin declares `loaded.note`; nothing is lost when none does.
        note: async (l: Load) => {
          if (!actions.list().some((a) => a.name === "loaded.note")) return;
          await state.invoke.invoke({
            action: "loaded.note",
            input: { place: l.place, kind: l.kind, title: l.title, ...(l.path ? { path: l.path } : {}) },
            authority: { of: "agent", basis: "Claude Code loaded it into the run" },
            reason: `Claude Code loaded ${l.title}`,
          });
        },
      }));
      state.queue = next.catch(() => {});
      if (input.hook_event_name === "SubagentStop") void next.finally(() => !state.begun && runs.delete(key));
      if (input.hook_event_name === "SessionEnd") {
        void next.finally(() => runs.delete(key));
        // A subagent still open when its session ends ends with it.
        for (const [k, child] of runs) {
          if (!k.startsWith(`${input.session_id}:`)) continue;
          runs.delete(k);
          child.queue = child.queue.then(async () => {
            if (child.begun) await child.agent.end(k, new Date().toISOString());
            child.begun = false;
          }).catch(() => {});
        }
      }
      return next;
    };

    const sessions = new Map<string, Session>();
    const budget = config.contextMax ?? CONTEXT_MAX;
    const now = () => new Date().toISOString();
    /** Takes a step of a run's record in its turn, after the hooks and calls that came before it. */
    const queued = (st: RunState): Step => (step) => {
      const next = st.queue.then(() => step());
      st.queue = next.catch(() => {});
      return next;
    };
    /** Takes a step at once, for a call that already holds its run's queue: waiting its turn, it would wait on itself. */
    const held: Step = (step) => step();

    /**
     * One call of a tool, as the hooks would have it: `tool:` is reached, and
     * a refusal is recorded and the tool not run (no `out`); else it is run,
     * recorded, and `tool_result:` is reached. `said` is the nodes' words.
     * Only reaching and recording go through `step`, not the tool itself, so
     * a slow tool never holds up the run's hooks.
     */
    const recordedCall = async (c: { st: RunState; run: string; tool: string; args: Args; step: Step; check?(): void; call(): Promise<ToolResult> }): Promise<{ out?: ToolResult; said?: string }> => {
      const { agent } = c.st;
      const place = `tool:${prefix}${c.tool}`;
      const after = `tool_result:${prefix}${c.tool}`;
      const input = trim(c.args) ?? null;
      const before = await c.step(async () => {
        c.check?.();
        const answer = await agent.reach({ run: c.run, places: [place], time: now(), input });
        if (answer.refused) {
          const { node, text, code } = answer.refused;
          await agent.act({ run: c.run, place, time: now(), kind: "tool", by: "agent", input, output: { refused: node, text, ...(code ? { code } : {}) }, ok: false });
        }
        return answer;
      });
      if (before.refused) return { said: refusalText(before, speakers, [place], budget) };
      let out: ToolResult;
      try {
        out = await c.call();
      } catch (err) {
        out = { text: failure(c.tool, err), isError: true };
      }
      const output = trim(out.text) ?? null;
      const then = await c.step(async () => {
        await agent.act({ run: c.run, place, time: now(), kind: "tool", by: "agent", input, output, ok: !out.isError });
        return agent.reach({ run: c.run, places: [after], time: now(), input: output });
      });
      const said = [spoken(before, speakers, [place], budget), spoken(then, speakers, [after], budget)].filter(Boolean).join("\n\n");
      return { out, ...(said ? { said } : {}) };
    };

    /**
     * Calls a tool, with `run.call` for it to call others with until it is
     * over. Its inner calls are made one at a time, in the order asked. One
     * already running when it is over is waited for, so it is recorded first.
     */
    const withCalls = async (st: RunState, tool: ToolDef, args: Args, run: ToolRun, step: Step): Promise<ToolResult> => {
      let over = false;
      let last: Promise<unknown> = Promise.resolve();
      const check = () => {
        if (over || unloaded) throw new Error("the call it was made in is over");
        if (!st.begun) throw new Error("its run is over");
      };
      // No `call` and no `hooked`: an inner call can't make calls, and has no tool use id of its own.
      const own: ToolRun = { run: run.run, actor: run.actor, agent: run.agent, invoke: run.invoke };
      const inner = async (name: string, input: Args): Promise<InnerResult> => {
        const { out, said } = await recordedCall({
          st,
          run: run.run,
          tool: name,
          args: input,
          step,
          check,
          // Found only now: a tool can go while its places are reached.
          call: async () => (await tools.get(name)?.call(input, own)) ?? { text: `No tool ${name} is served now.`, isError: true },
        });
        return { text: out?.text ?? "", ...(!out || out.isError ? { isError: true } : {}), ...(said ? { said } : {}) };
      };
      const call = (name: string, given: Args): Promise<InnerResult> => {
        const wrong = (err: unknown): InnerResult => ({ text: failure(name, err), isError: true });
        try {
          // A copy of its own, so the tool is called with what the nodes saw.
          const input: Args = given && typeof given === "object" && !Array.isArray(given) ? structuredClone(given) : {};
          const next = last.then(() => inner(name, input)).catch(wrong);
          last = next;
          return next;
        } catch (err) {
          return Promise.resolve(wrong(err));
        }
      };
      try {
        return await tool.call(args, { ...run, call });
      } finally {
        over = true;
        await last;
      }
    };

    /** A call from a session's client: the adapter reaches and records what the hooks would. */
    const sessionCall = (s: Session, tool: ToolDef, args: Args, run: ToolRun): Promise<ToolResult> => {
      const st = s.state;
      return queued(st)(async (): Promise<ToolResult> => {
        const start: (string | undefined)[] = [];
        if (!st.begun) {
          await st.agent.begin({ run: s.run, agent: s.actor, harness: s.client, reaches: MCP_REACHES, title: s.client, ...(s.person ? { facts: { person: s.person } } : {}) });
          st.begun = true;
          start.push(HOOKLESS);
          start.push(spoken(await st.agent.reach({ run: s.run, places: ["session_start"], time: now() }), speakers, ["session_start"], budget));
        }
        const { out, said } = await recordedCall({ st, run: s.run, tool: tool.name, args, step: held, call: () => withCalls(st, tool, args, run, held) });
        if (!out) return { text: [said, ...start].filter(Boolean).join("\n\n"), isError: true };
        const words = [...start, said].filter(Boolean);
        return words.length ? { ...out, text: `${out.text}\n\n${words.join("\n\n")}` } : out;
      });
    };
    /** A client without hooks opens a session at `initialize`; Claude Code's calls are found through its hooks. */
    const sessionOf = (msg: JsonRpc, person: string | undefined, local: boolean): string | undefined => {
      if (msg.method !== "initialize") return undefined;
      const client = msg.params?.clientInfo?.name;
      if (client === "claude-code") return undefined;
      const id = randomUUID();
      const agent = sessionActor(client, person, local);
      const run = `mcp-${id}`;
      const runCtx = ctx.intercept({ [META.actor]: agent, [META.run]: run });
      const state: RunState = { actor: agent, agent: runCtx.get<AgentRun>("agent.run"), invoke: runCtx.get<ActionInvoke>("action.invoke"), begun: false, seen: new Set(), queue: Promise.resolve() };
      owns(run, person);
      sessions.set(id, { run, actor: agent, client: clientActor(client).id, state, last: Date.now(), ...(person ? { person } : {}) });
      return id;
    };
    const endSession = async (id: string) => {
      const s = sessions.get(id);
      sessions.delete(id);
      if (!s) return;
      s.state.queue = s.state.queue.then(async () => {
        if (s.state.begun) await s.state.agent.end(s.run, now());
      }).catch(() => {});
      await s.state.queue;
    };
    let unloaded = false;
    ctx.effect(() => () => {
      unloaded = true;
      sessions.clear();
    });
    // A client that never says DELETE (a script, a crash, a dropped line) is ended once quiet: its id then answers 404, MCP's sign to start again.
    const idle = (config.idleMinutes ?? 10) * 60_000;
    ctx.effect(() => {
      const sweep = setInterval(() => {
        const cut = Date.now() - idle;
        for (const [id, s] of sessions) if (s.last < cut) void endSession(id);
      }, Math.min(60_000, idle));
      sweep.unref?.();
      return () => clearInterval(sweep);
    });

    const sessionMcp = (msg: JsonRpc, s: Session) => {
      const run: ToolRun = { run: s.run, actor: s.actor, agent: s.state.agent, invoke: s.state.invoke };
      return rpc(msg, { runFor: () => run, tools: () => [...tools.values()], call: (tool, args, r) => sessionCall(s, tool, args, r ?? run), instructions: HOOKLESS });
    };

    /** Claude Code's own MCP calls, found through its hooks: only a run of the person asking, and on a shared map never a guess. */
    const mcp = (msg: JsonRpc, person: string | undefined) =>
      rpc(msg, {
        runFor(toolUseId) {
          const heard = toolUseId ? hearing.get(toolUseId) : undefined;
          // Another person's call is not found: its tool use id stays for the run's own.
          const seen = heard !== undefined && owns(heard, person) ? heard : undefined;
          const session = seen ?? (config.personHeader ? undefined : lastHearing);
          if (seen && toolUseId) hearing.delete(toolUseId);
          if (!session) return undefined;
          const state = runOf(session);
          return { run: session, actor: state.actor, agent: state.agent, invoke: state.invoke, ...(seen ? { hooked: true } : {}) };
        },
        tools: () => [...tools.values()],
        // The hooks record this call; the calls it makes are recorded here. A guessed run gets none: they might be another's.
        call: (tool, args, run) => {
          if (!run?.hooked) return tool.call(args, run);
          const st = runOf(run.run);
          return withCalls(st, tool, args, run, queued(st));
        },
      });

    ctx.provide<McpHost>(HOST, (_caller, from) => ({
      harness: "claude-code",
      place: (tool) => `tool:${prefix}${tool}`,
      tools: () => [...tools.values()],
      add(def): Dispose {
        if (tools.has(def.name)) {
          throw new Refused({ code: "mcp.tool_taken", message: `A tool ${def.name} is already served.`, by: { plugin: "claude-code" } });
        }
        return from.effect(() => {
          tools.set(def.name, def);
          return () => tools.delete(def.name);
        });
      },
    }));

    const server: Server = createServer(async (req, res) => {
      if (refuse(req, res, config)) return;
      const path = (req.url ?? "/").split("?")[0];
      try {
        if (req.method === "POST" && path === "/hook") {
          const input = JSON.parse(await body(req)) as HookInput & { [TRANSCRIPT_FIELD]?: Sent };
          if (typeof input?.session_id !== "string" || typeof input.hook_event_name !== "string") {
            return send(res, 400, { error: "a hook input needs session_id and hook_event_name" });
          }
          // A page of the transcript, as numbers, goes to the transcript plugin, never into the run's record.
          const page = input[TRANSCRIPT_FIELD];
          delete input[TRANSCRIPT_FIELD];
          // Who the session is for comes only from the host in front, never from the hook.
          delete input.archipelago_person;
          const person = personOf(req, config.personHeader);
          if (person) input.archipelago_person = person;
          // A run, or a subagent's in a session, is driven only by the person it began with.
          const key = runIdOf(input);
          if (!owns(input.session_id, person) || !owns(key, person)) return send(res, 403, { error: "this run is another person's" });
          // Who it acts as, settled once, from its folder and its person.
          if (!runs.has(key) && !actorOfRun.has(key)) actorOfRun.set(key, await actorFor(input));
          res.setHeader(TRANSCRIPT_HEADER, await pageAnswer(input, page).catch(() => "send 0"));
          // A path on the session's machine means nothing here: it isn't kept as the run's fact.
          if (!files) {
            delete input.transcript_path;
            delete input.agent_transcript_path;
          }
          const out = await hook(input);
          // PreCompact's answer is plain text: Claude Code's instructions for the summary.
          const plain = plainOf(out);
          if (plain !== undefined) return void res.writeHead(200, { "content-type": "text/plain; charset=utf-8" }).end(plain);
          return send(res, 200, out);
        }
        if (path === "/mcp") {
          const header = req.headers["mcp-session-id"];
          const id = typeof header === "string" ? header : undefined;
          const person = personOf(req, config.personHeader);
          const known = id ? sessions.get(id) : undefined;
          // Another person's session is not found: whoever read its id can neither drive it nor end it.
          const session = known && (!config.personHeader || known.person === person) ? known : undefined;
          // A session this server doesn't know (it restarted): the client starts a new one.
          if (id && !session) return send(res, 404, { jsonrpc: "2.0", id: null, error: { code: -32001, message: "Session not found" } });
          if (req.method === "DELETE" && id) {
            await endSession(id);
            return send(res, 204);
          }
          if (req.method !== "POST") return send(res, 405);
          if (session) session.last = Date.now();
          const parsed = JSON.parse(await body(req)) as JsonRpc | JsonRpc[];
          // The relay's runs, read from transcripts on the person's computer and filtered there (intake.ts).
          if (!Array.isArray(parsed) && parsed?.method === RUNS_METHOD) {
            const batches = checkBatches(parsed.params);
            if (typeof batches === "string") return send(res, 200, { jsonrpc: "2.0", id: parsed.id ?? null, error: { code: -32602, message: batches } });
            return send(res, 200, { jsonrpc: "2.0", id: parsed.id ?? null, result: await record(batches, { append: (e) => append.append(e), read }, person) });
          }
          const opened = session || Array.isArray(parsed) ? undefined : sessionOf(parsed, person, fromHere(req));
          if (opened) res.setHeader("mcp-session-id", opened);
          // A session's own answers, `initialize` included: it is told what is recorded.
          const mine = session ?? (opened ? sessions.get(opened) : undefined);
          const answer = (m: JsonRpc) => (mine ? sessionMcp(m, mine) : mcp(m, person));
          if (Array.isArray(parsed)) {
            const out = (await Promise.all(parsed.map(answer))).filter(Boolean);
            return out.length ? send(res, 200, out) : send(res, 202);
          }
          const out = await answer(parsed);
          return out ? send(res, 200, out) : send(res, 202);
        }
        if (req.method === "GET" && path === "/health") return send(res, 200, { ok: true, runs: runs.size });
        send(res, 404);
      } catch (err) {
        ctx.runtime.report(ctx.fiber, err);
        // A hook that fails must not stop the agent: answer nothing to say.
        if (!res.headersSent) send(res, path === "/hook" ? 200 : 500, path === "/hook" ? {} : { error: String(err) });
      }
    });

    ctx.effect(
      () => () =>
        new Promise<void>((done) => {
          if (!server.listening) return done();
          server.close(() => done());
          server.closeAllConnections();
        }),
    );
    await new Promise<void>((ok, fail) => {
      server.once("error", fail);
      server.listen(config.port ?? 5181, "127.0.0.1", () => {
        server.off("error", fail);
        const address = server.address();
        if (address && typeof address === "object") config.onListen?.(address.port);
        ok();
      });
    });
  },
};

export default claudeCode;
