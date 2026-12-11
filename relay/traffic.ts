/**
 * The traffic log: everything that passes between a person's AI tools and
 * Archipelago, on their own computer, in one place. Each message a session
 * sends to a map and each answer that comes back (relay.ts, through the
 * proxy), and each analysis payload (analysis.ts), is one line of
 * `<home>/traffic.log`:
 *
 *   { "at", "kind": "mcp", "dir": "out" | "in", "pid", "client", "repo", "map", "named", "to", "method", "tool", "id", "status", "ms", "msg" | "text" | "error" }
 *   { "at", "kind": "analysis", "map", "to", "payload" }
 *
 * What is logged is what crossed the wire, written whole: a message as it
 * left, and the answer as it came back, never cut. A message the relay
 * answers itself (no map reached, or the map isn't running) never left, so
 * it isn't here. No token is: it travels in a header, which isn't logged.
 *
 * The file is its owner's only (0600 where the system has modes; on Windows
 * the home folder's own access list, which is its user's). It is bounded:
 * past TRAFFIC_MAX bytes it moves to `traffic.log.1`, replacing the one
 * before, so at most two files' worth is kept.
 *
 * Plain Node, no imports from the repository but the registry.
 */
import { chmodSync, closeSync, mkdirSync, openSync, readSync, renameSync, statSync, writeSync } from "node:fs";
import { join } from "node:path";
import { homeOf } from "../plugins/claude-code/registry.ts";

export const trafficLog = (home = homeOf()) => join(home, "traffic.log");
/** A log file's most bytes before it rotates. */
export const TRAFFIC_MAX = 8 << 20;
/** The most bytes read back from the end of the log, for the page and `lastSent`. */
export const TAIL_MAX = 4 << 20;
/** The most exchanges one read returns. */
export const SHOW_MAX = 200;

export interface McpLine {
  at: string;
  kind: "mcp";
  /** out: to the map; in: back from it. */
  dir: "out" | "in";
  /** The session: its relay's process, its client, its repository. */
  pid: number;
  client?: string;
  repo?: string;
  map?: string;
  /** The call named its map itself (a tool's `map` argument), in place of the session's route. */
  named?: true;
  /** The map's address. */
  to?: string;
  method?: string;
  /** For a tool call, the tool. */
  tool?: string;
  id?: string | number | null;
  /** In: the map's HTTP status, how long it took, and the answer: JSON as `msg`, anything else as `text`, a failure as `error`. */
  status?: number;
  ms?: number;
  msg?: unknown;
  text?: string;
  error?: string;
}
export interface AnalysisLine {
  at: string;
  kind: "analysis";
  map: string;
  to: string;
  payload: unknown;
}
export type Line = McpLine | AnalysisLine;

/** Appends one line, rotating first when it would pass `max`. Never throws: logging must not stop a call. */
export function append(line: Line, home = homeOf(), max = TRAFFIC_MAX): void {
  const file = trafficLog(home);
  const text = `${JSON.stringify(line)}\n`;
  try {
    mkdirSync(home, { recursive: true });
    let size = 0;
    try {
      size = statSync(file).size;
    } catch {}
    if (size > 0 && size + Buffer.byteLength(text) > max) {
      try {
        renameSync(file, `${file}.1`);
        size = 0;
      } catch {}
    }
    const fd = openSync(file, "a", 0o600);
    try {
      writeSync(fd, text);
    } finally {
      closeSync(fd);
    }
    // Made by another, or before modes were set: made its owner's.
    if (size === 0) chmodSync(file, 0o600);
  } catch {}
}

/** The last `bytes` of a file, from its first whole line. */
function tailOf(file: string, bytes: number): string {
  let size: number;
  try {
    size = statSync(file).size;
  } catch {
    return "";
  }
  const len = Math.min(size, bytes);
  if (len <= 0) return "";
  const buf = Buffer.alloc(len);
  const fd = openSync(file, "r");
  try {
    readSync(fd, buf, 0, len, size - len);
  } finally {
    closeSync(fd);
  }
  const start = len < size ? buf.indexOf(0x0a) + 1 : 0;
  return start <= 0 && len < size ? "" : buf.subarray(start).toString("utf8");
}

let cache: { key: string; lines: Line[] } | undefined;

/** The newest lines of the log, oldest first: at most `bytes` read, the rotated file first when the current one is short. */
export function tail(home = homeOf(), bytes = TAIL_MAX): Line[] {
  const file = trafficLog(home);
  const stamp = (f: string) => {
    try {
      const s = statSync(f);
      return `${s.size}:${s.mtimeMs}`;
    } catch {
      return "-";
    }
  };
  const key = `${file}|${bytes}|${stamp(file)}|${stamp(`${file}.1`)}`;
  if (cache?.key === key) return cache.lines;
  const now = tailOf(file, bytes);
  const rest = bytes - Buffer.byteLength(now);
  const before = rest > 0 ? tailOf(`${file}.1`, rest) : "";
  const lines = `${before}${now}`.split("\n").flatMap((l): Line[] => {
    if (!l) return [];
    try {
      const j = JSON.parse(l) as Record<string, unknown>;
      return j.kind === "mcp" || j.kind === "analysis" ? [j as unknown as Line] : [];
    } catch {
      return [];
    }
  });
  cache = { key, lines };
  return lines;
}

export interface TrafficSession {
  /** A session's relay process, or `analysis` for the payloads analysis sent. */
  session: string;
  client?: string;
  repo?: string;
  /** The maps it reached. */
  maps: string[];
  first: string;
  last: string;
  /** Messages out, answers back. */
  out: number;
  in: number;
}

/** The sessions in the log, the one heard from last first; analysis is one more. */
export function trafficSessions(lines: Line[]): TrafficSession[] {
  const by = new Map<string, TrafficSession>();
  for (const l of lines) {
    const key = l.kind === "analysis" ? "analysis" : String(l.pid);
    const s = by.get(key) ?? { session: key, maps: [], first: l.at, last: l.at, out: 0, in: 0 };
    if (l.kind === "mcp") {
      if (l.client) s.client = l.client;
      if (l.repo) s.repo = l.repo;
    }
    if (l.map && !s.maps.includes(l.map)) s.maps.push(l.map);
    s.last = l.at;
    if (l.kind === "analysis" || l.dir === "out") s.out++;
    else s.in++;
    by.set(key, s);
  }
  return [...by.values()].sort((a, b) => b.last.localeCompare(a.last));
}

/** One message out and what came back for it. */
export interface Exchange {
  at: string;
  method?: string;
  tool?: string;
  map?: string;
  to?: string;
  /** What left, whole. */
  sent?: unknown;
  /** What came back, whole: JSON, or text, or why nothing did. */
  back?: unknown;
  backText?: string;
  error?: string;
  status?: number;
  ms?: number;
  /** Whether an answer came back (a notification's is the map's 202). */
  answered: boolean;
  sentBytes: number;
  backBytes: number;
}

const bytesOf = (v: unknown) => (v === undefined ? 0 : Buffer.byteLength(typeof v === "string" ? v : JSON.stringify(v)));

/** A session's exchanges, newest first, at most `limit` (up to SHOW_MAX): each message out with its answer. */
export function exchangesOf(lines: Line[], session: string, limit = 50): Exchange[] {
  const out: Exchange[] = [];
  /** Messages out waiting for their answer: by id, or by method for a notification. */
  const waiting = new Map<string, number[]>();
  const keyOf = (id: unknown, method: unknown) => (id === undefined || id === null ? `n:${String(method)}` : `i:${JSON.stringify(id)}`);
  for (const l of lines) {
    if (session === "analysis") {
      if (l.kind === "analysis") out.push({ at: l.at, method: "analysis", map: l.map, to: l.to, sent: l.payload, answered: false, sentBytes: bytesOf(l.payload), backBytes: 0 });
      continue;
    }
    if (l.kind !== "mcp" || String(l.pid) !== session) continue;
    if (l.dir === "out") {
      const x: Exchange = { at: l.at, ...(l.method ? { method: l.method } : {}), ...(l.tool ? { tool: l.tool } : {}), ...(l.map ? { map: l.map } : {}), ...(l.to ? { to: l.to } : {}), sent: l.msg, answered: false, sentBytes: bytesOf(l.msg), backBytes: 0 };
      const k = keyOf(l.id, l.method);
      waiting.set(k, [...(waiting.get(k) ?? []), out.length]);
      out.push(x);
      continue;
    }
    const k = keyOf(l.id, l.method);
    const queue = waiting.get(k);
    const i = queue?.shift();
    const x: Exchange = i === undefined ? { at: l.at, ...(l.method ? { method: l.method } : {}), ...(l.tool ? { tool: l.tool } : {}), ...(l.map ? { map: l.map } : {}), ...(l.to ? { to: l.to } : {}), answered: false, sentBytes: 0, backBytes: 0 } : out[i]!;
    x.answered = true;
    if (l.msg !== undefined) x.back = l.msg;
    if (l.text !== undefined) x.backText = l.text;
    if (l.error !== undefined) x.error = l.error;
    if (l.status !== undefined) x.status = l.status;
    if (l.ms !== undefined) x.ms = l.ms;
    x.backBytes = bytesOf(l.msg ?? l.text);
    if (i === undefined) out.push(x);
  }
  return out.reverse().slice(0, Math.max(1, Math.min(limit, SHOW_MAX)));
}
