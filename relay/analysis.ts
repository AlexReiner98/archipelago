/**
 * Analysis, optional (issue #129, step 5): the relay reads the transcripts of
 * the repositories the person turned on, filters them here, on their
 * computer, and sends what is left to the map the repository reaches, where
 * it is recorded as runs (plugins/claude-code/intake.ts). Every payload sent
 * is written first to the traffic log, `<home>/traffic.log` (traffic.ts),
 * beside every message the sessions send, so the person can read exactly
 * what left.
 *
 *   <home>/analysis.json     { "repos": { "<repo>": { "level": "filtered" | "full", "since": "<time>" } } }
 *   <home>/transcripts.json  where each transcript was read to (its byte offset), and calls still waiting for a result
 *   <home>/traffic.log       one line per payload sent: when, to which map, and the payload (traffic.ts)
 *
 * Off unless turned on, per repository (`archipelago analysis on --here`, or
 * the Connections page). Nothing older than the moment it was turned on is
 * read. A folder outside git is never read.
 *
 * The filter, `filtered` (the default): prompts and replies, tool names, the
 * path a tool call names when it is inside the repository (relative to its
 * top), how long each call took, token counts, and whether each call worked.
 * Never a file's contents, an edit, a command, its output or a tool's result.
 * `full` adds each call's input and result, cut at TEXT_MAX characters.
 *
 * A compaction (the transcript's `compact_boundary`) is sent as one too:
 * what started it and the context's tokens before and after.
 *
 * Each batch names the session it is (issue #146), so the map can link the
 * transcript's run to the MCP session's: the `Mcp-Session-Id` the relay
 * holds for that client (sessions.ts, `mcp`). Only when exactly one Claude
 * Code session is connected in the transcript's folder, it started before
 * what is sent, and it reaches the same map; with two, or none, nothing is
 * named rather than a guess.
 *
 * Transcripts read: Claude Code's (`~/.claude/projects`, or
 * `CLAUDE_CONFIG_DIR`). Codex's and Gemini CLI's are not read yet.
 *
 * Plain Node, no imports from the repository but the registry, the routes,
 * the sessions and the intake's types.
 */
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { alive, homeOf, reachOf } from "../plugins/claude-code/registry.ts";
import { RUNS_METHOD, TEXT_MAX, type RunBatch, type RunEvent } from "../plugins/claude-code/intake.ts";
import { repoOf, routeOf, type Repo } from "./routes.ts";
import { sessions, type Session } from "./sessions.ts";
import { append, tail } from "./traffic.ts";

export type Level = RunBatch["level"];
export interface Setting {
  level: Level;
  /** When it was turned on: nothing before is read. */
  since: string;
}

export const analysisFile = (home = homeOf()) => join(home, "analysis.json");
const stateFile = (home: string) => join(home, "transcripts.json");
const lockFile = (home: string) => join(home, "analysis.lock");

const write = (file: string, value: unknown) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(`${file}.${process.pid}.tmp`, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(`${file}.${process.pid}.tmp`, file);
};

/** Each repository turned on, and how. */
export function settings(home = homeOf()): Record<string, Setting> {
  try {
    const j = JSON.parse(readFileSync(analysisFile(home), "utf8")) as { repos?: Record<string, Setting> };
    const out: Record<string, Setting> = {};
    for (const [k, v] of Object.entries(j.repos ?? {})) if ((v?.level === "filtered" || v?.level === "full") && typeof v.since === "string") out[k] = { level: v.level, since: v.since };
    return out;
  } catch {
    return {};
  }
}

/** Turns a repository on (`filtered` or `full`) or off (`undefined`). Turned on again, it keeps when it was first turned on. */
export function setAnalysis(repo: string, level: Level | undefined, home = homeOf(), now = new Date().toISOString()): Record<string, Setting> {
  const all = settings(home);
  if (level === undefined) delete all[repo];
  else all[repo] = { level, since: all[repo]?.since ?? now };
  write(analysisFile(home), { repos: all });
  return all;
}

/** Where Claude Code keeps its transcripts. */
export const claudeProjects = (env: Record<string, string | undefined> = process.env) => join(env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "projects");

interface Pending {
  name: string;
  time: string;
  path?: string;
  input?: unknown;
  tokens?: RunEvent["tokens"];
  model?: string;
}
interface FileState {
  offset: number;
  /** Tool calls seen, waiting for their result: by the call's id. */
  pending?: Record<string, Pending>;
  /** Message ids whose token counts were already sent. */
  counted?: string[];
  /** A message's token counts, until an event of it takes them. */
  carry?: { id: string; tokens: NonNullable<RunEvent["tokens"]> };
}
type State = Record<string, FileState>;
const readState = (home: string): State => {
  try {
    return JSON.parse(readFileSync(stateFile(home), "utf8")) as State;
  } catch {
    return {};
  }
};

/** The path a tool call names, relative to the repository's top; nothing for one outside it. */
export function pathIn(input: unknown, root: string | undefined): string | undefined {
  if (!root || !input || typeof input !== "object") return undefined;
  const i = input as Record<string, unknown>;
  const p = [i.file_path, i.notebook_path, i.path].find((x): x is string => typeof x === "string" && !!x);
  if (!p || !isAbsolute(p)) return undefined;
  const rel = relative(root, p);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) return undefined;
  return rel.replace(/\\/g, "/");
}

const textOf = (content: unknown): string | undefined => {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return undefined;
  const t = content.filter((b) => b?.type === "text" && typeof b.text === "string").map((b) => b.text as string);
  return t.length ? t.join("\n") : undefined;
};
const cutText = (s: string) => (s.length > TEXT_MAX ? `${s.slice(0, TEXT_MAX)}…` : s);

/** A message's token counts, as the intake takes them. */
const tokensOf = (u: Record<string, unknown> | undefined): RunEvent["tokens"] | undefined => {
  if (!u) return undefined;
  const n = (k: string) => (typeof u[k] === "number" ? (u[k] as number) : undefined);
  const t = { input: n("input_tokens"), output: n("output_tokens"), cache_read: n("cache_read_input_tokens"), cache_write: n("cache_creation_input_tokens") };
  return Object.values(t).some((v) => v !== undefined) ? (Object.fromEntries(Object.entries(t).filter((e) => e[1] !== undefined)) as RunEvent["tokens"]) : undefined;
};

/**
 * One transcript record, filtered: the events it makes. `fs` keeps the calls
 * waiting for their result, and the messages already counted, across reads.
 */
export function eventsOf(r: Record<string, any>, level: Level, root: string | undefined, fs: FileState): RunEvent[] {
  const time = typeof r.timestamp === "string" ? r.timestamp : undefined;
  if (time && r.type === "system" && r.subtype === "compact_boundary") {
    const m = r.compactMetadata ?? {};
    const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined);
    const tokens = { ...(n(m.preTokens) !== undefined ? { before: n(m.preTokens) } : {}), ...(n(m.postTokens) !== undefined ? { after: n(m.postTokens) } : {}) };
    return [{ time, kind: "compact", ...(typeof m.trigger === "string" && m.trigger ? { trigger: m.trigger.slice(0, 40) } : {}), ...(Object.keys(tokens).length ? { tokens } : {}) }];
  }
  if (!time || r.isMeta || r.isCompactSummary) return [];
  const content = r.message?.content;
  const out: RunEvent[] = [];
  if (r.type === "user") {
    if (Array.isArray(content)) {
      for (const b of content) {
        if (b?.type !== "tool_result" || typeof b.tool_use_id !== "string") continue;
        const p = fs.pending?.[b.tool_use_id];
        if (!p) continue;
        delete fs.pending![b.tool_use_id];
        const ms = Date.parse(time) - Date.parse(p.time);
        out.push({
          time: p.time,
          kind: "tool",
          tool: p.name,
          ok: b.is_error !== true,
          ...(Number.isFinite(ms) && ms >= 0 ? { ms } : {}),
          ...(p.path ? { path: p.path } : {}),
          ...(p.tokens ? { tokens: p.tokens } : {}),
          ...(p.model ? { model: p.model } : {}),
          ...(level === "full" ? { input: p.input as never, output: (textOf(b.content) ?? b.content) as never } : {}),
        });
      }
    }
    // A person's prompt: text they wrote, not a tool's result coming back.
    const said = r.toolUseResult === undefined && (r.origin?.kind === undefined || r.origin?.kind === "human") ? textOf(content) : undefined;
    if (said && !(Array.isArray(content) && content.some((b) => b?.type === "tool_result"))) out.push({ time, kind: "prompt", text: cutText(said) });
    return out;
  }
  if (r.type !== "assistant" || !Array.isArray(content)) return out;
  // A message comes in several records; its token counts are sent once, with its first.
  const id = typeof r.message?.id === "string" ? r.message.id : undefined;
  // A message's first record is often its thinking, which makes no event: its tokens wait for the first that does.
  if (id && !(fs.counted ?? []).includes(id)) {
    const t = tokensOf(r.message?.usage);
    fs.counted = [...(fs.counted ?? []), id].slice(-50);
    if (t) fs.carry = { id, tokens: t };
    else delete fs.carry;
  }
  let tokens = fs.carry && fs.carry.id === id ? fs.carry.tokens : undefined;
  const spent = () => {
    tokens = undefined;
    delete fs.carry;
  };
  const model = typeof r.message?.model === "string" ? r.message.model : undefined;
  for (const b of content) {
    if (b?.type === "text" && typeof b.text === "string" && b.text.trim()) {
      out.push({ time, kind: "reply", text: cutText(b.text), ...(tokens ? { tokens } : {}), ...(model ? { model } : {}) });
      spent();
    } else if (b?.type === "tool_use" && typeof b.id === "string" && typeof b.name === "string") {
      const path = pathIn(b.input, root);
      fs.pending = { ...(fs.pending ?? {}), [b.id]: { name: b.name.slice(0, 120), time, ...(path ? { path } : {}), ...(level === "full" ? { input: b.input } : {}), ...(tokens ? { tokens } : {}), ...(model ? { model } : {}) } };
      spent();
      // A call that never gets a result is let go after the 200 newest.
      const keys = Object.keys(fs.pending);
      if (keys.length > 200) for (const k of keys.slice(0, keys.length - 200)) delete fs.pending[k];
    }
  }
  return out;
}

/** Claude Code's transcripts changed since `after`: each session's, and its subagents'. */
export function transcripts(root = claudeProjects(), after = 0): string[] {
  const out: string[] = [];
  const add = (f: string) => {
    try {
      if (statSync(f).mtimeMs >= after) out.push(f);
    } catch {}
  };
  let dirs: string[];
  try {
    dirs = readdirSync(root);
  } catch {
    return out;
  }
  for (const d of dirs) {
    const dir = join(root, d);
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      continue;
    }
    for (const n of names) {
      if (n.endsWith(".jsonl")) add(join(dir, n));
      else if (existsSync(join(dir, n, "subagents"))) for (const s of readdirSync(join(dir, n, "subagents"))) if (s.endsWith(".jsonl")) add(join(dir, n, "subagents", s));
    }
  }
  return out;
}

/** One read of a transcript, and the most of one transcript read in a pass. */
export const READ_MAX = 1 << 20;
export const PASS_MAX = 32 << 20;

/** The whole lines from `offset`, up to READ_MAX bytes, and where the next read starts. */
function linesFrom(file: string, offset: number): { lines: string[]; next: number } {
  const size = statSync(file).size;
  if (size < offset) offset = 0; // a file written again from the start
  if (size === offset) return { lines: [], next: offset };
  const len = Math.min(size - offset, READ_MAX);
  const buf = Buffer.alloc(len);
  const fd = openSync(file, "r");
  try {
    readSync(fd, buf, 0, len, offset);
  } finally {
    closeSync(fd);
  }
  const end = buf.lastIndexOf(0x0a);
  if (end < 0) return { lines: [], next: len === READ_MAX ? offset + len : offset };
  return { lines: buf.subarray(0, end).toString("utf8").split("\n"), next: offset + end + 1 };
}

export interface Pass {
  /** Transcripts read this pass. */
  read: number;
  /** Runs and events sent, by map. */
  sent: { map: string; runs: number; events: number }[];
  /** Repositories turned on whose map couldn't be reached: they are read again next pass. */
  waiting: string[];
}

export interface PassOptions {
  home?: string;
  projects?: string;
  /** How a folder's repository is found (routes.ts). */
  repoAt?: (folder: string) => Repo | undefined;
  /** How a payload is posted: the map's answer, or an error. */
  post?: (url: string, token: string | undefined, body: unknown) => Promise<{ ok: boolean; result?: unknown; why?: string }>;
  /** The sessions connected now (sessions.ts). */
  sessions?: () => Session[];
  now?: () => string;
}

/** Two folders, as one compares on this computer. */
const sameFolder = (a: string, b: string) => {
  const n = (f: string) => (process.platform === "win32" ? resolve(f).toLowerCase() : resolve(f));
  return n(a) === n(b);
};

/**
 * The map's session id for a transcript (issue #146): only when exactly one
 * Claude Code session (or one not yet named) is connected in its folder, it
 * started by `from`, and the map it holds a session with is `map`.
 */
export function sessionFor(live: Session[], folder: string, map: string, from: string): string | undefined {
  const here = live.filter((s) => (s.client === undefined || s.client === "claude-code") && sameFolder(s.folder, folder));
  const s = here.length === 1 ? here[0]! : undefined;
  return s?.mcp?.map === map && Date.parse(s.started) <= Date.parse(from) ? s.mcp.id : undefined;
}

/** An older map takes only prompts, replies and tools: what it refuses with, and the call without the rest. */
const OLD_REFUSAL = "an event is a prompt, a reply or a tool";
const withoutNew = (runs: RunBatch[]) => runs.map((b) => ({ ...b, events: b.events.filter((e) => e.kind === "prompt" || e.kind === "reply" || e.kind === "tool") })).filter((b) => b.events.length);

const defaultPost: NonNullable<PassOptions["post"]> = async (url, token, body) => {
  try {
    const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body), signal: AbortSignal.timeout(15_000) });
    if (!r.ok) return { ok: false, why: `the map answered ${r.status}` };
    const j = (await r.json()) as { result?: unknown; error?: { message?: string } };
    return j.error ? { ok: false, why: j.error.message ?? "refused" } : { ok: true, result: j.result };
  } catch (e) {
    return { ok: false, why: (e as Error).message };
  }
};

/**
 * One pass: every transcript changed since the earliest repository was
 * turned on, read from where it was left, filtered, and sent to its map.
 * A transcript's place moves on only once its map took what was read, or
 * when it belongs to no repository turned on.
 */
export async function pass(opts: PassOptions = {}): Promise<Pass> {
  const home = opts.home ?? homeOf();
  const on = settings(home);
  const out: Pass = { read: 0, sent: [], waiting: [] };
  const since = Object.values(on).map((s) => Date.parse(s.since));
  if (!since.length) return out;
  const state = readState(home);
  const repos = new Map<string, Repo | undefined>();
  const repoAt = (folder: string) => {
    if (!repos.has(folder)) repos.set(folder, (opts.repoAt ?? repoOf)(folder));
    return repos.get(folder);
  };
  // Each map's batches, and the transcripts' new places, kept until the map takes them.
  const byMap = new Map<string, { batches: RunBatch[]; moves: [string, FileState][] }>();
  let live: Session[] | undefined;
  for (const file of transcripts(opts.projects ?? claudeProjects(), Math.min(...since) - 60_000)) {
    const known = state[file];
    // A transcript first seen, last written before any repository was turned on: nothing in it is new.
    if (!known && statSync(file).mtimeMs < Math.min(...since)) {
      state[file] = { offset: statSync(file).size };
      continue;
    }
    const fs: FileState = structuredClone(known ?? { offset: 0 });
    // On to the end, at most PASS_MAX bytes of one transcript a pass.
    const lines: string[] = [];
    let next = fs.offset;
    for (let read = 0; read < PASS_MAX; ) {
      const part = linesFrom(file, next);
      if (part.next === next) break;
      lines.push(...part.lines);
      read += part.next - next;
      next = part.next;
    }
    if (next === fs.offset) continue;
    out.read++;
    const records = lines.map((l) => {
      try {
        return JSON.parse(l) as Record<string, any>;
      } catch {
        return undefined;
      }
    }).filter((r): r is Record<string, any> => !!r);
    const head = records.find((r) => typeof r.cwd === "string" && typeof r.sessionId === "string");
    const repo = head ? repoAt(head.cwd) : undefined;
    const setting = repo ? on[repo.key] : undefined;
    fs.offset = next;
    if (!head || !repo || !setting) {
      // Not a repository turned on: nothing is kept but where it was read to.
      state[file] = { offset: next };
      continue;
    }
    const sinceMs = Date.parse(setting.since);
    const events = records.filter((r) => Date.parse(r.timestamp ?? "") >= sinceMs).flatMap((r) => eventsOf(r, setting.level, repo.root, fs));
    const route = routeOf(repo.key, home);
    const reach = route.map ? reachOf(route.map, home) : undefined;
    if (!reach) {
      if (events.length) out.waiting.push(repo.key);
      else state[file] = fs;
      continue;
    }
    const sub = typeof head.agentId === "string" && head.agentId ? head.agentId : undefined;
    // The session's own run names its MCP session; a subagent's shares it.
    live ??= opts.sessions?.() ?? sessions(home);
    const mcp = !sub && events.length ? sessionFor(live, repo.root, reach.map, events[0]!.time) : undefined;
    const batch: RunBatch = {
      run: sub ? `${head.sessionId}:${sub}` : head.sessionId,
      client: "claude-code",
      repo: repo.key,
      level: setting.level,
      events,
      ...(typeof head.gitBranch === "string" && head.gitBranch ? { branch: head.gitBranch } : {}),
      ...(sub ? { parent: head.sessionId } : {}),
      ...(mcp ? { session: mcp } : {}),
    };
    const m = byMap.get(reach.map) ?? { batches: [], moves: [] };
    if (events.length) m.batches.push(batch);
    m.moves.push([file, fs]);
    byMap.set(reach.map, m);
  }
  for (const [map, m] of byMap) {
    const reach = reachOf(map, home)!;
    // At most 50 runs and 2000 events a call (intake.ts).
    const calls: RunBatch[][] = [];
    let cur: RunBatch[] = [];
    let n = 0;
    for (const b of m.batches) {
      for (let i = 0; i < b.events.length; i += 2000) {
        const part = { ...b, events: b.events.slice(i, i + 2000) };
        if (cur.length >= 50 || n + part.events.length > 2000) {
          calls.push(cur);
          cur = [];
          n = 0;
        }
        cur.push(part);
        n += part.events.length;
      }
    }
    if (cur.length) calls.push(cur);
    let ok = true;
    let runs = 0;
    let events = 0;
    for (const runsOf of calls) {
      const send = (runs: RunBatch[]) => {
        const body = { jsonrpc: "2.0", id: `runs-${Date.now()}`, method: RUNS_METHOD, params: { runs } };
        // What leaves is written down first.
        append({ at: opts.now?.() ?? new Date().toISOString(), kind: "analysis", map, to: reach.mcp, payload: body.params }, home);
        return (opts.post ?? defaultPost)(reach.mcp, reach.token, body);
      };
      let r = await send(runsOf);
      // A map from before compactions refuses the call: it is sent again without them, so the rest isn't held back.
      if (!r.ok && r.why === OLD_REFUSAL) {
        const old = withoutNew(runsOf);
        r = old.length ? await send(old) : { ok: true };
      }
      if (!r.ok) {
        ok = false;
        break;
      }
      runs += runsOf.length;
      events += runsOf.reduce((s, b) => s + b.events.length, 0);
    }
    if (ok) {
      for (const [file, fs] of m.moves) state[file] = fs;
      if (m.batches.length) out.sent.push({ map, runs, events });
    } else out.waiting.push(...new Set(m.batches.map((b) => b.repo)));
  }
  // Transcripts gone from the disk are forgotten.
  for (const f of Object.keys(state)) if (!existsSync(f)) delete state[f];
  write(stateFile(home), state);
  return out;
}

/** The last `n` payloads sent, newest last: what the person can read back (from the end of the traffic log). */
export function lastSent(n = 20, home = homeOf()): { at: string; map: string; runs: number; events: number }[] {
  return tail(home)
    .filter((l) => l.kind === "analysis")
    .slice(-n)
    .flatMap((l) => {
      const runs = (l.payload as { runs?: RunBatch[] } | undefined)?.runs;
      return Array.isArray(runs) ? [{ at: l.at, map: l.map, runs: runs.length, events: runs.reduce((s, b) => s + (b.events?.length ?? 0), 0) }] : [];
    });
}

/**
 * Runs a pass every `every` ms while this process holds the lock: one relay
 * on a computer reads, however many sessions run. Returns a stop.
 */
export function watch(home = homeOf(), every = 15_000, run: () => Promise<unknown> = () => pass({ home })): () => void {
  let held = false;
  let busy = false;
  const take = () => {
    if (held) return true;
    try {
      const pid = Number(readFileSync(lockFile(home), "utf8"));
      if (pid && pid !== process.pid && alive(pid)) return false;
    } catch {}
    mkdirSync(home, { recursive: true });
    writeFileSync(lockFile(home), String(process.pid));
    held = Number(readFileSync(lockFile(home), "utf8")) === process.pid;
    return held;
  };
  const tick = async () => {
    if (busy || !Object.keys(settings(home)).length || !take()) return;
    busy = true;
    try {
      await run();
    } catch {
    } finally {
      busy = false;
    }
  };
  const t = setInterval(tick, every);
  t.unref();
  void tick();
  return () => {
    clearInterval(t);
    if (held) rmSync(lockFile(home), { force: true });
  };
}
