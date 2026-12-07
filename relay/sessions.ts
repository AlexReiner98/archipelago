/**
 * The sessions connected now: each relay process writes one file while its
 * client runs, `<home>/sessions/<pid>.json`, and takes it out when the
 * client goes. A file whose process is gone (a hard stop) is taken out by
 * whoever reads the list next.
 *
 * Plain Node, no imports from the repository but the registry.
 */
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
  started: string;
}

export const sessionsDir = (home = homeOf()) => join(home, "sessions");
const fileOf = (pid: number, home: string) => join(sessionsDir(home), `${pid}.json`);

/** Writes (or rewrites) a session's file. */
export function record(s: Session, home = homeOf()): void {
  mkdirSync(sessionsDir(home), { recursive: true });
  writeFileSync(fileOf(s.pid, home), `${JSON.stringify(s)}\n`);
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
