/**
 * The sessions connected now: each relay process writes one file while its
 * client runs, `<home>/sessions/<pid>.json`, and takes it out when the
 * client goes. A file whose process is gone (a hard stop) is taken out by
 * whoever reads the list next.
 *
 * Plain Node, no imports from the repository but the registry.
 */
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { alive, homeOf } from "../plugins/claude-code/registry.ts";

export interface Session {
  pid: number;
  /** The client, as its `initialize` names it (`claude-code`, `codex`, …); absent until then. */
  client?: string;
  /** The folder it runs in. */
  folder: string;
  /** Its repository's key (routes.ts); absent outside git. */
  repo?: string;
  /** This session's own map, or `off`, chosen on the Connections page; it comes before its repository's. */
  map?: string;
  /** The session the map it reaches gave the client (`Mcp-Session-Id`): analysis names it with the transcript's runs (issue #146). */
  mcp?: { map: string; id: string };
  started: string;
}

export const sessionsDir = (home = homeOf()) => join(home, "sessions");
const fileOf = (pid: number, home: string) => join(sessionsDir(home), `${pid}.json`);

/** Writes (or rewrites) a session's file. */
export function record(s: Session, home = homeOf()): void {
  mkdirSync(sessionsDir(home), { recursive: true });
  writeFileSync(fileOf(s.pid, home), `${JSON.stringify(s)}\n`);
}

/** One session's file, whether or not its process is there. */
export function sessionOf(pid: number, home = homeOf()): Session | undefined {
  try {
    const s = JSON.parse(readFileSync(fileOf(pid, home), "utf8")) as Session;
    return s.pid === pid ? s : undefined;
  } catch {
    return undefined;
  }
}

/** Sets a session's own map (or `off`), or takes it back (`undefined`); false when there is no such session. */
export function setSessionMap(pid: number, map: string | undefined, home = homeOf()): boolean {
  const s = sessionOf(pid, home);
  if (!s) return false;
  if (map === undefined) delete s.map;
  else s.map = map;
  record(s, home);
  return true;
}

/** The repositories a relay has run in, each with when it last started there: `<home>/seen.json`. */
export const seenFile = (home = homeOf()) => join(home, "seen.json");
export function seen(home = homeOf()): Record<string, string> {
  try {
    const j = JSON.parse(readFileSync(seenFile(home), "utf8")) as Record<string, unknown>;
    return Object.fromEntries(Object.entries(j).filter((e): e is [string, string] => typeof e[1] === "string"));
  } catch {
    return {};
  }
}
/** Notes a repository as seen now; the 200 seen most recently are kept. */
export function markSeen(key: string, home = homeOf(), at = new Date().toISOString()): void {
  const all = { ...seen(home), [key]: at };
  const kept = Object.fromEntries(Object.entries(all).sort((a, b) => b[1].localeCompare(a[1])).slice(0, 200));
  mkdirSync(home, { recursive: true });
  writeFileSync(`${seenFile(home)}.${process.pid}.tmp`, `${JSON.stringify(kept, null, 2)}\n`);
  renameSync(`${seenFile(home)}.${process.pid}.tmp`, seenFile(home));
}

/** Takes a session's file out. */
export function forget(pid: number, home = homeOf()): void {
  rmSync(fileOf(pid, home), { force: true });
}

/** The sessions whose process is there, oldest first; the files of the others go. */
export function sessions(home = homeOf(), isAlive: (pid: number) => boolean = alive): Session[] {
  let names: string[];
  try {
    names = readdirSync(sessionsDir(home)).filter((n) => /^\d+\.json$/.test(n));
  } catch {
    return [];
  }
  const out: Session[] = [];
  for (const n of names) {
    const pid = Number(n.slice(0, -5));
    if (!isAlive(pid)) {
      forget(pid, home);
      continue;
    }
    try {
      const s = JSON.parse(readFileSync(join(sessionsDir(home), n), "utf8")) as Session;
      if (s.pid === pid && typeof s.folder === "string") out.push(s);
    } catch {}
  }
  return out.sort((a, b) => a.started.localeCompare(b.started));
}
