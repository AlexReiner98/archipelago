/**
 * Runs as the relay reads them from transcripts (issue #129, step 5): the
 * relay on a person's computer reads the transcripts of the repositories
 * they turned on, filters them there, and sends what is left as one
 * JSON-RPC call on the map's own MCP address, `archipelago/runs`, with the
 * same token as every other call. Here each run is recorded on the exchange:
 * a `begin` the first time it is seen, then an act for each prompt, reply and
 * tool call.
 *
 * What comes is only what the relay's filter let through (relay/analysis.ts):
 * by default the prompts and replies, tool names, paths inside the
 * repository, timings and token counts, and whether each call worked; never
 * a file's contents, an edit, a command's output or a tool's result, unless
 * the person chose `full` for that repository.
 *
 * Who a run is for comes from the host in front (`person`), never from the
 * relay; a run already on the record for another person is refused.
 *
 * Its MCP session (issue #146): a batch may name the `Mcp-Session-Id` the
 * relay holds for the session the transcript is (`session`). Where that
 * session is open here and the same person's, the two runs name each other
 * by facts: the transcript run's `mcp` is the MCP run (`mcp-<id>`), and the
 * MCP run's `transcript` is the transcript run, which carries its tokens.
 * One the map doesn't know, or another person's, links nothing.
 */
import type { Act, RunStart } from "../../spec/agent.ts";
import type { Json, Time } from "../../spec/common.ts";
import type { ExchangeAppend, ExchangeRead } from "../../spec/exchange.ts";

/** Most of a title: a few words, as an item's title is. */
const TITLE_MOST = 60;

/**
 * A run's title from a prompt: a slash command as itself (`/review 12`),
 * else the words outside any tagged block the harness wraps around pasted or
 * injected text, on one line, cut at a word to 60 characters. Undefined when
 * nothing is left: the next prompt is asked.
 */
export function promptTitle(prompt: string): string | undefined {
  const cmd = /<command-name>([^<]*)<\/command-name>/.exec(prompt);
  const args = /<command-args>([^<]*)<\/command-args>/.exec(prompt);
  const text = cmd
    ? `${cmd[1]!.trim()} ${args?.[1] ?? ""}`
    : prompt.replace(/<([\w-]+)[^>]*>[\s\S]*?<\/\1>/g, " ").replace(/<[^>]*>/g, " ");
  const s = text.replace(/\s+/g, " ").trim();
  if (!s) return undefined;
  if (s.length <= TITLE_MOST) return s;
  const cut = s.slice(0, TITLE_MOST - 1);
  return `${cut.includes(" ") ? cut.slice(0, cut.lastIndexOf(" ")) : cut}…`;
}

/** The method the relay calls. */
export const RUNS_METHOD = "archipelago/runs";
/** The most runs, and the most events, one call may carry. */
export const RUNS_MAX = 50;
export const EVENTS_MAX = 2000;
/** The longest text kept from one prompt, reply, input or output. */
export const TEXT_MAX = 4000;

/** One thing a run did, as the relay sends it. */
export interface RunEvent {
  time: Time;
  /** `compact`: the harness compacted the run's context (its `compact_boundary`). */
  kind: "prompt" | "reply" | "tool" | "compact";
  /** A prompt's or a reply's text. */
  text?: string;
  /** A tool call's name. */
  tool?: string;
  /** The file it touched, relative to the repository's top. */
  path?: string;
  ok?: boolean;
  /** How long a tool call took, in milliseconds. */
  ms?: number;
  /** The model's tokens for the message this came in; a compaction's: the context before it, and after if the harness says. */
  tokens?: { input?: number; output?: number; cache_read?: number; cache_write?: number; before?: number; after?: number };
  /** What started a compaction: `auto` or `manual`. */
  trigger?: string;
  model?: string;
  /** With `full` only: the call's input and its result. */
  input?: Json;
  output?: Json;
}

/** One run's next events. */
export interface RunBatch {
  /** The session's id (a subagent's: `<session>:<agent>`). */
  run: string;
  /** The client the transcript is from: `claude-code`. */
  client: string;
  /** The repository's key (relay/routes.ts). */
  repo: string;
  branch?: string;
  /** The run that started this one (a subagent's session). */
  parent?: string;
  /** `filtered` (the default) or `full`. */
  level: "filtered" | "full";
  /** The map's `Mcp-Session-Id` for the session this transcript is, when the relay can tell which one it is. */
  session?: string;
  events: RunEvent[];
}

/** The kinds of event the map takes; another (from a newer relay) is passed over, not refused. */
const KINDS = new Set(["prompt", "reply", "tool", "compact"]);

const cut = (v: unknown): Json | undefined => {
  if (v === undefined) return undefined;
  if (typeof v === "string") return v.length > TEXT_MAX ? `${v.slice(0, TEXT_MAX)}…` : v;
  const s = JSON.stringify(v);
  if (s === undefined) return undefined;
  return s.length > TEXT_MAX ? `${s.slice(0, TEXT_MAX)}…` : (v as Json);
};

const RUN_ID = /^[A-Za-z0-9._:-]{1,200}$/;
const TOOL = /^[A-Za-z0-9._:-]{1,120}$/;

/** A batch as sent, checked; what is wrong with it otherwise. */
export function checkBatches(params: unknown): RunBatch[] | string {
  const runs = (params as { runs?: unknown })?.runs;
  if (!Array.isArray(runs)) return "runs: a list";
  if (runs.length > RUNS_MAX) return `at most ${RUNS_MAX} runs a call`;
  let events = 0;
  for (const r of runs as RunBatch[]) {
    if (!r || typeof r.run !== "string" || !RUN_ID.test(r.run)) return "each run needs its id";
    if (typeof r.repo !== "string" || !r.repo || r.repo.length > 300) return "each run needs its repository";
    if (typeof r.client !== "string" || !TOOL.test(r.client)) return "each run needs its client";
    if (r.parent !== undefined && (typeof r.parent !== "string" || !RUN_ID.test(r.parent))) return "a parent is a run's id";
    if (r.session !== undefined && (typeof r.session !== "string" || !RUN_ID.test(r.session))) return "a session is an MCP session's id";
    if (r.level !== "filtered" && r.level !== "full") return "level: filtered or full";
    if (!Array.isArray(r.events)) return "each run needs its events";
    events += r.events.length;
    for (const e of r.events) {
      if (!e || typeof e.time !== "string" || Number.isNaN(Date.parse(e.time))) return "each event needs its time";
      if (typeof e.kind !== "string") return "each event needs its kind";
      if (e.kind === "tool" && (typeof e.tool !== "string" || !TOOL.test(e.tool))) return "a tool event needs its tool";
    }
  }
  if (events > EVENTS_MAX) return `at most ${EVENTS_MAX} events a call`;
  return runs as RunBatch[];
}

/** A compaction as the exchange keeps it (spec/exchange.ts, `compact`): what started it, and the context's tokens before and after. */
export function compactOf(e: RunEvent): Json {
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.round(v) : undefined);
  const before = n(e.tokens?.before);
  const after = n(e.tokens?.after);
  const tokens = { ...(before !== undefined ? { before } : {}), ...(after !== undefined ? { after } : {}) };
  return { ...(typeof e.trigger === "string" && e.trigger ? { trigger: e.trigger.slice(0, 40) } : {}), ...(Object.keys(tokens).length ? { tokens } : {}) };
}

/** An event as the exchange keeps it: an act at its place. */
export function actOf(e: RunEvent, level: RunBatch["level"]): { place: string; act: Omit<Act, "run" | "place" | "time">; detail?: Json } {
  const detail: Record<string, Json> = {};
  if (e.ms !== undefined && Number.isFinite(e.ms)) detail.ms = Math.max(0, Math.round(e.ms));
  if (e.tokens) detail.tokens = e.tokens as Json;
  if (typeof e.model === "string") detail.model = e.model.slice(0, 80);
  const more = Object.keys(detail).length ? { detail: detail as Json } : {};
  if (e.kind === "prompt") return { place: "prompt", act: { kind: "prompt", by: "person", input: cut(e.text) ?? null }, ...more };
  if (e.kind === "reply") return { place: "reply_end", act: { kind: "reply", by: "agent", output: cut(e.text) ?? null }, ...more };
  const path = typeof e.path === "string" && e.path && !/^([a-z]:|[\\/])/i.test(e.path) && !e.path.split(/[\\/]/).includes("..") ? e.path.slice(0, 400) : undefined;
  const input = level === "full" ? (cut(e.input) ?? null) : path ? { path } : null;
  return {
    place: `tool:${e.tool}`,
    act: { kind: "tool", by: "agent", input, output: level === "full" ? (cut(e.output) ?? null) : null, ok: e.ok !== false },
    ...more,
  };
}

/** Runs given their title since this server started: each is named once. */
const titled = new Set<string>();

/** What a call recorded, or why a run was turned away. */
export interface Recorded {
  runs: number;
  events: number;
  refused: string[];
}

/** Transcript runs linked to their MCP run since this server started: a later begin keeps the fact. */
const linked = new Map<string, string>();

/**
 * Links a transcript run to the MCP session the relay named: the MCP run's
 * id when that session is open here and `person`'s, after it was told which
 * run carries its tokens; undefined otherwise.
 */
export type Link = (session: string, run: string, person: string | undefined) => Promise<string | undefined>;

/** Records each batch on the exchange. `person`: who the host says sent it. `link`: the MCP sessions open here (index.ts). */
export async function record(batches: RunBatch[], ex: { append: ExchangeAppend["append"]; read: ExchangeRead }, person?: string, link?: Link): Promise<Recorded> {
  const out: Recorded = { runs: 0, events: 0, refused: [] };
  for (const b of batches) {
    const first = (await ex.read.events(b.run, { limit: 1 })).items[0];
    const owner = (first?.detail as { facts?: { person?: unknown } } | undefined)?.facts?.person;
    if (first && (owner ?? "") !== (person ?? "")) {
      out.refused.push(b.run);
      continue;
    }
    const events = b.events.filter((e) => KINDS.has(e.kind));
    if (!events.length) continue;
    // The run is named by its first prompt that says something, as a run from hooks is (a later begin says more).
    const title = (first?.detail as { title?: unknown } | undefined)?.title || titled.has(b.run) ? undefined : events.filter((e) => e.kind === "prompt").map((e) => promptTitle(e.text ?? "")).find(Boolean);
    if (title) titled.add(b.run);
    // Its MCP session's run, when the relay named one and it is this person's (issue #146).
    const facts = ((first?.detail as { facts?: Record<string, Json> } | undefined)?.facts ?? {}) as Record<string, Json>;
    // A subagent shares its session's MCP session: only the session's own run is linked.
    const mcp = b.session && link && !b.parent ? await link(b.session, b.run, person) : undefined;
    const relinked = mcp !== undefined && facts.mcp !== mcp;
    if (mcp) linked.set(b.run, mcp);
    if (first && (title || relinked)) {
      const was = linked.get(b.run);
      const detail = { ...(first.detail as object), ...(title ? { title } : {}), facts: { ...facts, ...(was ? { mcp: was } : {}) } };
      await ex.append({ run: b.run, time: events[0]!.time, direction: "from_agent", kind: "begin", plugin: "claude-code", detail: detail as Json });
    }
    if (!first) {
      const start: RunStart & { started: Time } = {
        run: b.run,
        agent: { id: b.client, kind: "agent" },
        harness: b.client,
        reaches: [],
        ...(b.parent ? { parent: b.parent } : {}),
        ...(title ? { title } : {}),
        started: events[0]!.time,
        facts: { remote: b.repo, source: "transcript", level: b.level, ...(b.branch ? { branch: b.branch.slice(0, 200) } : {}), ...(person ? { person } : {}), ...(mcp ? { mcp } : {}) },
      };
      await ex.append({ run: b.run, time: start.started, direction: "from_agent", kind: "begin", plugin: "claude-code", detail: start as unknown as Json });
    }
    for (const e of events) {
      if (e.kind === "compact") {
        await ex.append({ run: b.run, time: e.time, place: "compact", direction: "from_agent", kind: "compact", plugin: "claude-code", detail: compactOf(e) });
        out.events++;
        continue;
      }
      const { place, act, detail } = actOf(e, b.level);
      await ex.append({ run: b.run, time: e.time, place, direction: "from_agent", kind: "act", plugin: "claude-code", act, ...(detail !== undefined ? { detail } : {}) });
      out.events++;
    }
    out.runs++;
  }
  return out;
}
