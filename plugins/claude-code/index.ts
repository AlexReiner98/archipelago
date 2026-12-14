/**
 * The MCP adapter, named for the first client it served: an MCP server whose
 * sessions become callers of `agent.run`. Nothing past this plugin knows
 * which client is calling. There are no hooks (#129): every client, Claude
 * Code included, reaches the map through MCP alone, usually by the relay.
 *
 * One HTTP server, the plugin's effect (it closes when the plugin unloads):
 * `POST /mcp`, a streamable-HTTP MCP server (see mcp.ts), serving the tools
 * plugins add through `mcp.host`, which this plugin provides. A client gets
 * an `Mcp-Session-Id` on `initialize`, and its session is a run of its own
 * (`mcp-<id>`, its agent as `sessionActor` says); `DELETE /mcp` ends it, and
 * so does a quiet `idleMinutes`. It is told (HOOKLESS) the memory surface's
 * standing note: what the map is, and when to recall, remember and forget.
 *
 * Each run gets its own context, intercepted with the agent as actor and the
 * session's run, so every call is the run's.
 */
import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { ActionInvoke } from "../../spec/action.ts";
import type { Dispose } from "../../spec/common.ts";
import { Refused } from "../../spec/common.ts";
import type { InnerResult, McpHost, ToolDef, ToolResult, ToolRun } from "../mcp/host.ts";
import { HOST } from "../mcp/host.ts";
import { MEMORY_INSTRUCTIONS } from "../mcp/memory.ts";
import type { AgentRun, AgentTree, RunStart } from "../../spec/agent.ts";
import { CONTEXT_MAX, refusalText, spoken, trim, type Speakers } from "./context.ts";
import type { Actor, Json } from "../../spec/common.ts";
import { META } from "../../spec/common.ts";
import type { ExchangeAppend, ExchangeRead } from "../../spec/exchange.ts";
import { checkBatches, record, RUNS_METHOD, type Link } from "./intake.ts";
import type { Context, Plugin } from "../../runtime/core.ts";
import { refuse, type LocalAccess } from "../../runtime/guard.ts";
import { rpc, type JsonRpc } from "./mcp.ts";

/** The places a session's run reaches: its start, and each tool call and result. */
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
 * of these, is refused 403. MCP clients send no Origin.
 */
export interface ClaudeCodeConfig extends LocalAccess {
  /** The port to listen on, on 127.0.0.1. 0 picks a free one. Default 5181. */
  port?: number;
  /** The name the MCP server is added to Claude Code under: its tools are `mcp__<name>__<tool>`. Default `archipelago`. */
  name?: string;
  /** Told the port once listening (tests use port 0). */
  onListen?: (port: number) => void;
  /** Minutes an MCP session may be quiet before it is ended, and its run with it. Default 10. */
  idleMinutes?: number;
  /**
   * What the map says with a result at most, in characters. Default 9000 (CONTEXT_MAX), under the 10,000
   * Claude Code keeps before it moves the rest to a file: past it, nodes are listed a line each (context.ts `fitted`).
   */
  contextMax?: number;
  /**
   * On a shared map: the header a host in front sets to the signed-in person's id, on every request it
   * passes on. Each session started through it gets the fact `person`, and an agent of that person's
   * (`sessionActor`). A session is then bound to its person: a request naming another person's session is
   * answered as for one that isn't there (MCP's "Session not found").
   */
  personHeader?: string;
  /**
   * With `personHeader`: the header the same host sets to what it calls that person (their name, else their
   * address), URI-encoded. Given to share with their client's first call (`share.agent` `name`), it names their node
   * on the map in place of one made from their id. Without it, a host's opaque id is all the map has to call them by.
   */
  nameHeader?: string;
  /**
   * With `personHeader`: the header a host in front sets when the request comes from an app the person drives, which
   * they approved as acting as them (a hosted site's device link of kind `app`): the app's name as they approved it,
   * URI-encoded. Never taken from the caller: the host sets it or drops it. A session opened through it is that app's:
   * its calls carry the person's authority (`of: "human"`) and are for them (`META.for`), so their sight and rights
   * apply and its change sets name them, with the session's agent as actor. A request may mark its calls an agent's
   * (`AUTHORITY_HEADER`), and then they are the agent's, as any session's. The session is bound to the app: a request
   * without the header, or naming another app, finds no such session.
   */
  appHeader?: string;
}

/**
 * What a client may say of the calls in one request: `agent`, they are an agent's own judgement, whoever's token it
 * is. Only ever lowers: in an app's session (`appHeader`) the call is then the session's agent's, as in any other
 * session; elsewhere it changes nothing. Any other value is refused (400), so a client never reads it as a way up.
 */
export const AUTHORITY_HEADER = "x-archipelago-authority";

/** Whether a request marks its calls an agent's (`AUTHORITY_HEADER`): true, false, or undefined for a value it can't take. */
export function agentMarked(req: IncomingMessage): boolean | undefined {
  const raw = req.headers[AUTHORITY_HEADER];
  if (raw === undefined) return false;
  return raw === "agent" ? true : undefined;
}

/** The person a host in front names, as an actor: what an app's calls are for. */
const personActor = (person: string): Actor => ({ id: `person:${person}`, kind: "person" });

/** A person's id as a host in front names them (as the bridge's): letters, digits and . _ @ -, at most 128 long. */
const PERSON_ID = /^[A-Za-z0-9][\w.@-]{0,127}$/;

/** The person a host in front names on this request, if `header` is set and its value is an id. */
export function personOf(req: IncomingMessage, header: string | undefined): string | undefined {
  if (!header) return undefined;
  const raw = req.headers[header.toLowerCase()];
  return typeof raw === "string" && PERSON_ID.test(raw) ? raw : undefined;
}

/** What a host in front calls the person on this request (`nameHeader`, URI-encoded), if it says: at most 120 long. */
export function nameOf(req: IncomingMessage, header: string | undefined): string | undefined {
  if (!header) return undefined;
  const raw = req.headers[header.toLowerCase()];
  if (typeof raw !== "string" || !raw) return undefined;
  let name: string;
  try {
    name = decodeURIComponent(raw);
  } catch {
    return undefined;
  }
  name = name.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().replace(/\s+/g, " ");
  return name ? name.slice(0, 120) : undefined;
}

/**
 * What a client is told: on `initialize` (MCP's `instructions`)
 * and with its first tool's answer, since a script reads no instructions. The
 * memory surface's standing note (plugins/mcp/memory.ts, spec/memory.md).
 */
export const HOOKLESS = MEMORY_INSTRUCTIONS;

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

/** An MCP session: a run of its own. */
interface Session {
  run: string;
  actor: Actor;
  client: string;
  state: RunState;
  /** The person a host in front signed in, when the map is shared: the run's fact `person`. */
  person?: string;
  /** What that host calls them (`nameHeader`), for their node on the map. */
  name?: string;
  /** The app the session is, as the host in front named it (`appHeader`): its calls are the person's unless marked an agent's. */
  app?: string;
  /** The run the relay read from this session's transcript, which carries its tokens (intake.ts): the run's fact `transcript`. */
  transcript?: string;
  /** When it was last heard from (ms): quiet past `idleMinutes`, it is ended. */
  last: number;
}

interface RunState {
  /** `agent.run` from the run's own intercepted context. */
  agent: AgentRun;
  /** Whether `begin` has been called for it here. */
  begun: boolean;
  /** `action.invoke` from the run's context. */
  invoke: ActionInvoke;
  /** In an app's session: `action.invoke` from the run's context for its person (`META.for`). */
  asPerson?: ActionInvoke;
  /** The run's calls are recorded one at a time, in the order they came. */
  queue: Promise<unknown>;
}

type Args = { [key: string]: Json };
/** Takes one step of a run's record: in the run's turn, or at once in a call that holds it. */
type Step = <T>(step: () => Promise<T>) => Promise<T>;

const failure = (tool: string, err: unknown) => `${tool} failed: ${(err as Error)?.message ?? String(err)}`;

const claudeCode: Plugin<ClaudeCodeConfig> = {
  id: "claude-code",
  about: "Lets any AI tool reach the map's tools.",
  category: "agents",
  inject: ["agent.run", "agent.tree", "action.invoke", "exchange.read", "exchange.append"],
  async apply(ctx: Context, config: ClaudeCodeConfig = {}) {
    const read = ctx.get<ExchangeRead>("exchange.read");
    // Edition 22 (proposed): runs the relay read from transcripts are recorded here, not through agent.run (intake.ts).
    const append = ctx.get<ExchangeAppend>("exchange.append");
    const tree = ctx.get<AgentTree>("agent.tree");
    /** Who a node is, as loaded now: its title tags its words, its kind orders session_start. */
    const speakers: Speakers = (id) => {
      const n = tree.nodes().find((x) => x.id === id);
      return n && { title: n.title, kind: n.kind, ...(n.source ? { source: n.source } : {}) };
    };
    const prefix = `mcp__${config.name ?? "archipelago"}__`;
    /** The tools plugins added through `mcp.host`, in the order they came. */
    const tools = new Map<string, ToolDef>();
    const sessions = new Map<string, Session>();
    const budget = config.contextMax ?? CONTEXT_MAX;
    const now = () => new Date().toISOString();
    /** Takes a step of a run's record in its turn, after the calls that came before it. */
    const queued = (st: RunState): Step => (step) => {
      const next = st.queue.then(() => step());
      st.queue = next.catch(() => {});
      return next;
    };
    /** Takes a step at once, for a call that already holds its run's queue: waiting its turn, it would wait on itself. */
    const held: Step = (step) => step();

    /**
     * One call of a tool: `tool:` is reached, and
     * a refusal is recorded and the tool not run (no `out`); else it is run,
     * recorded, and `tool_result:` is reached. `said` is the nodes' words.
     * Only reaching and recording go through `step`, not the tool itself, so
     * a slow tool never holds up the run's other calls.
     */
    const recordedCall = async (c: { st: RunState; run: string; tool: string; args: Args; step: Step; by: "agent" | "person"; check?(): void; call(): Promise<ToolResult> }): Promise<{ out?: ToolResult; said?: string }> => {
      const { agent } = c.st;
      const place = `tool:${prefix}${c.tool}`;
      const after = `tool_result:${prefix}${c.tool}`;
      const input = trim(c.args) ?? null;
      const before = await c.step(async () => {
        c.check?.();
        const answer = await agent.reach({ run: c.run, places: [place], time: now(), input });
        if (answer.refused) {
          const { node, text, code } = answer.refused;
          await agent.act({ run: c.run, place, time: now(), kind: "tool", by: c.by, input, output: { refused: node, text, ...(code ? { code } : {}) }, ok: false });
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
        await agent.act({ run: c.run, place, time: now(), kind: "tool", by: c.by, input, output, ok: !out.isError });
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
      // No `call`: an inner call can't make calls. Its say-so is the outer call's.
      const { call: _outer, ...own } = run;
      const inner = async (name: string, input: Args): Promise<InnerResult> => {
        const { out, said } = await recordedCall({
          st,
          run: run.run,
          tool: name,
          args: input,
          step,
          by: run.for ? "person" : "agent",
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

    /**
     * A session a host names a person for: on its first call, the person's client is given their rights, through
     * share's declared action run as that person (`share.agent`): its agent made and lent to them once, so what they
     * narrowed or took back since stands. A map without share, or one that refuses it, leaves the agent acting for no one.
     */
    const lendOnce = async (s: Session) => {
      const person = personActor(s.person!);
      const invoke = ctx.intercept({ [META.actor]: person }).get<ActionInvoke>("action.invoke");
      await invoke
        .invoke({
          action: "share.agent",
          input: { client: s.client, ...(s.name ? { name: s.name } : {}) },
          authority: { of: "human", basis: "signed in at the host this session came through" },
          reason: `Lend ${s.name ?? s.person}'s rights to their ${s.client}, on its first call`,
        })
        .catch(() => undefined);
    };
    /** A session's run as it begins: its person and, once the relay linked it, its transcript's run. */
    const startOf = (s: Session): RunStart => {
      const facts = { ...(s.person ? { person: s.person } : {}), ...(s.app ? { app: s.app } : {}), ...(s.transcript ? { transcript: s.transcript } : {}) };
      return { run: s.run, agent: s.actor, harness: s.client, reaches: MCP_REACHES, title: s.client, ...(Object.keys(facts).length ? { facts } : {}) };
    };
    /**
     * The relay's transcript run for an open session (issue #146): the session is told which run carries its tokens,
     * in its first begin, or in a later one if it began already. Only a session open here and the same person's.
     */
    const linkFor = (app: string | undefined): Link => async (id, transcript, person) => {
      const s = sessions.get(id);
      if (!s || (s.person ?? "") !== (person ?? "") || (s.app ?? "") !== (app ?? "")) return undefined;
      if (s.transcript !== transcript) {
        s.transcript = transcript;
        if (s.state.begun) await queued(s.state)(() => s.state.agent.begin(startOf(s)));
      }
      return s.run;
    };
    /** A call from a session's client: the adapter reaches its places and records it. */
    const sessionCall = (s: Session, tool: ToolDef, args: Args, run: ToolRun): Promise<ToolResult> => {
      const st = s.state;
      return queued(st)(async (): Promise<ToolResult> => {
        const start: (string | undefined)[] = [];
        if (!st.begun) {
          if (s.person) await lendOnce(s);
          await st.agent.begin(startOf(s));
          st.begun = true;
          start.push(HOOKLESS);
          start.push(spoken(await st.agent.reach({ run: s.run, places: ["session_start"], time: now() }), speakers, ["session_start"], budget));
        }
        const { out, said } = await recordedCall({ st, run: s.run, tool: tool.name, args, step: held, by: run.for ? "person" : "agent", call: () => withCalls(st, tool, args, run, held) });
        if (!out) return { text: [said, ...start].filter(Boolean).join("\n\n"), isError: true };
        const words = [...start, said].filter(Boolean);
        return words.length ? { ...out, text: `${out.text}\n\n${words.join("\n\n")}` } : out;
      });
    };
    /**
     * A client that never sends its session's id back (ChatGPT's connector, found on 8 Dec 2026) would have every call
     * outside a run: no run, and no rights lent. Where a host in front names the person, such a call is theirs, so it
     * goes to their standing session: one per person and client (its User-Agent), named by what that client gave at its
     * `initialize`, ended once quiet like any other. Nothing is guessed: with no person named, a call outside a session
     * is still no run's.
     */
    const standing = new Map<string, string>();
    /** What each person's client gave as its name at `initialize`, by person and User-Agent; the latest 500. */
    const named = new Map<string, unknown>();
    const standingKey = (person: string, app: string | undefined, req: IncomingMessage) => `${person}\n${app ?? ""}\n${req.headers["user-agent"] ?? ""}`;
    const standingFor = (req: IncomingMessage, person: string, local: boolean, name?: string, app?: string): Session => {
      const key = standingKey(person, app, req);
      const known = standing.get(key);
      const s = known ? sessions.get(known) : undefined;
      if (s) return s;
      const id = open(named.get(key), person, local, name, app);
      standing.set(key, id);
      return sessions.get(id)!;
    };
    /** A client opens a session at `initialize`. */
    const sessionOf = (msg: JsonRpc, req: IncomingMessage, person: string | undefined, local: boolean, name?: string, app?: string): string | undefined => {
      if (msg.method !== "initialize") return undefined;
      const client = msg.params?.clientInfo?.name;
      if (person) {
        const key = standingKey(person, app, req);
        named.delete(key);
        named.set(key, client);
        if (named.size > 500) named.delete(named.keys().next().value!);
      }
      return open(client, person, local, name, app);
    };
    /** A session's run: its agent and run, and in an app's session the invoke that acts for its person too. Only with a person named. */
    const open = (client: unknown, person: string | undefined, local: boolean, name?: string, app?: string): string => {
      const id = randomUUID();
      const agent = sessionActor(client, person, local);
      const run = `mcp-${id}`;
      const runCtx = ctx.intercept({ [META.actor]: agent, [META.run]: run });
      const state: RunState = { agent: runCtx.get<AgentRun>("agent.run"), invoke: runCtx.get<ActionInvoke>("action.invoke"), begun: false, queue: Promise.resolve() };
      const isApp = person && app ? app : undefined;
      if (isApp) state.asPerson = ctx.intercept({ [META.actor]: agent, [META.for]: personActor(person!), [META.run]: run }).get<ActionInvoke>("action.invoke");
      sessions.set(id, { run, actor: agent, client: clientActor(client).id, state, last: Date.now(), ...(person ? { person, ...(name ? { name } : {}) } : {}), ...(isApp ? { app: isApp } : {}) });
      return id;
    };
    /** Ends a session: its client said so (DELETE), or `quiet`, past `idleMinutes` with no call. */
    const endSession = async (id: string, how?: "quiet") => {
      const s = sessions.get(id);
      sessions.delete(id);
      for (const [key, standingId] of standing) if (standingId === id) standing.delete(key);
      if (!s) return;
      s.state.queue = s.state.queue.then(async () => {
        if (s.state.begun) await s.state.agent.end(s.run, now(), how);
      }).catch(() => {});
      await s.state.queue;
    };
    let unloaded = false;
    ctx.effect(() => () => {
      unloaded = true;
      sessions.clear();
      standing.clear();
    });
    // A client that never says DELETE (a script, a crash, a dropped line) is ended once quiet: its id then answers 404, MCP's sign to start again.
    const idle = (config.idleMinutes ?? 10) * 60_000;
    ctx.effect(() => {
      const sweep = setInterval(() => {
        const cut = Date.now() - idle;
        for (const [id, s] of sessions) if (s.last < cut) void endSession(id, "quiet");
      }, Math.min(60_000, idle));
      sweep.unref?.();
      return () => clearInterval(sweep);
    });

    /**
     * A call's run. In an app's session, unless the request marks it an agent's, it is the person's: their authority,
     * for them, through the invoke that acts for them. Otherwise the session's agent's, as always.
     */
    const runOf = (s: Session, agentCall: boolean): ToolRun => {
      const own: ToolRun = { run: s.run, actor: s.actor, agent: s.state.agent, invoke: s.state.invoke };
      if (!s.app || !s.person || !s.state.asPerson || agentCall) return own;
      const who = s.name ?? s.person;
      return { ...own, invoke: s.state.asPerson, for: personActor(s.person), authority: { of: "human", basis: `${who} used ${s.app}, which they linked to act as them` } };
    };
    const sessionMcp = (msg: JsonRpc, s: Session, agentCall: boolean) => {
      const run = runOf(s, agentCall);
      return rpc(msg, { runFor: () => run, tools: () => [...tools.values()], call: (tool, args, r) => sessionCall(s, tool, args, r ?? run), instructions: HOOKLESS });
    };

    /** A message outside any session (no `initialize` yet): tools are listed, and a call has no run. */
    const noSession = (msg: JsonRpc) => rpc(msg, { runFor: () => undefined, tools: () => [...tools.values()] });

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
        if (path === "/mcp") {
          const header = req.headers["mcp-session-id"];
          const id = typeof header === "string" ? header : undefined;
          const person = personOf(req, config.personHeader);
          // An app the host in front names, only with a person it names: never the caller's own word.
          const app = person ? nameOf(req, config.appHeader) : undefined;
          const known = id ? sessions.get(id) : undefined;
          // Another person's session, or another app's (or an app's, without it), is not found: whoever read its id can
          // neither drive it nor end it. So a token that isn't the app never takes up an app's session and its say-so.
          const session = known && (!config.personHeader || (known.person === person && (known.app ?? "") === (app ?? ""))) ? known : undefined;
          // A session this server doesn't know (it restarted): the client starts a new one.
          if (id && !session) return send(res, 404, { jsonrpc: "2.0", id: null, error: { code: -32001, message: "Session not found" } });
          if (req.method === "DELETE" && id) {
            await endSession(id);
            return send(res, 204);
          }
          if (req.method !== "POST") return send(res, 405);
          const agentCall = agentMarked(req);
          if (agentCall === undefined) return send(res, 400, { jsonrpc: "2.0", id: null, error: { code: -32600, message: `${AUTHORITY_HEADER}: only "agent", to mark the calls an agent's` } });
          const parsed = JSON.parse(await body(req)) as JsonRpc | JsonRpc[];
          // The relay's runs, read from transcripts on the person's computer and filtered there (intake.ts).
          if (!Array.isArray(parsed) && parsed?.method === RUNS_METHOD) {
            const batches = checkBatches(parsed.params);
            if (typeof batches === "string") return send(res, 200, { jsonrpc: "2.0", id: parsed.id ?? null, error: { code: -32602, message: batches } });
            return send(res, 200, { jsonrpc: "2.0", id: parsed.id ?? null, result: await record(batches, { append: (e) => append.append(e), read }, person, linkFor(app)) });
          }
          const opened = session || Array.isArray(parsed) ? undefined : sessionOf(parsed, req, person, fromHere(req), nameOf(req, config.nameHeader), app);
          if (opened) res.setHeader("mcp-session-id", opened);
          // A session's own answers, `initialize` included: it is told what is recorded. A named person's call outside
          // any session is their standing session's.
          const mine =
            session ??
            (opened ? sessions.get(opened) : undefined) ??
            (config.personHeader && person && !Array.isArray(parsed) ? standingFor(req, person, fromHere(req), nameOf(req, config.nameHeader), app) : undefined);
          if (mine) mine.last = Date.now();
          const answer = (m: JsonRpc) => (mine ? sessionMcp(m, mine, agentCall) : noSession(m));
          if (Array.isArray(parsed)) {
            const out = (await Promise.all(parsed.map(answer))).filter(Boolean);
            return out.length ? send(res, 200, out) : send(res, 202);
          }
          const out = await answer(parsed);
          return out ? send(res, 200, out) : send(res, 202);
        }
        if (req.method === "GET" && path === "/health") return send(res, 200, { ok: true, runs: sessions.size });
        send(res, 404);
      } catch (err) {
        ctx.runtime.report(ctx.fiber, err);
        if (!res.headersSent) send(res, 500, { error: String(err) });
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
