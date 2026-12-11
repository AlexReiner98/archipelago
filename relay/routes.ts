/**
 * Which map a folder's sessions reach: one file for the whole computer,
 * `<home>/connections.json`, read again at every call (issue #129).
 *
 *   { "repos": { "github.com/owner/repo": "<map>" | "off" } }
 *
 * A folder is known by its repository: the address of its git remote, so a
 * clone, a worktree and an app's workspace of one repository are one entry.
 * A repository with no remote is known by its folder (the common git folder,
 * so its worktrees count as it). A folder outside git has no entry.
 *
 * The route, in order: the session's own choice (sessions.ts), else the
 * repository's own entry (a map, or `off`), else the default map, which is the switch (`<home>/current`, `npm run map --
 * use <name>`), else none.
 *
 * A session may also name another map for one call (relay.ts, a tool's
 * `map` argument); `reachable` lists the maps it can name.
 *
 * Plain Node, no imports from the repository but the registry.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, posix, win32 } from "node:path";
import { accounts, currentOf, homeOf, MAP_NAME, remoteOf, servedOf } from "../plugins/claude-code/registry.ts";

export const OFF = "off";

export interface Connections {
  /** A repository's key to the map its sessions reach, or `off`. */
  repos: Record<string, string>;
}

export const connectionsFile = (home = homeOf()) => join(home, "connections.json");

/** The file as it is now; an empty one when there is none or it can't be read. */
export function readConnections(home = homeOf()): Connections {
  try {
    const j = JSON.parse(readFileSync(connectionsFile(home), "utf8")) as Partial<Connections>;
    const repos: Record<string, string> = {};
    for (const [k, v] of Object.entries(j.repos ?? {})) if (typeof v === "string" && (v === OFF || MAP_NAME.test(v))) repos[k] = v;
    return { repos };
  } catch {
    return { repos: {} };
  }
}

/** Sets a repository's map (or `off`), or takes its entry out (`undefined`): written whole, then renamed into place. */
export function setRepo(key: string, map: string | undefined, home = homeOf()): Connections {
  const c = readConnections(home);
  if (map === undefined) delete c.repos[key];
  else c.repos[key] = map;
  const file = connectionsFile(home);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(`${file}.tmp`, `${JSON.stringify(c, null, 2)}\n`);
  renameSync(`${file}.tmp`, file);
  return c;
}

/**
 * A remote's address as a key: no scheme, user or `.git`, `host/path` in
 * lower case. `git@github.com:Owner/Repo.git` and
 * `https://github.com/owner/repo` are both `github.com/owner/repo`.
 */
export function remoteKey(url: string): string {
  let u = url.trim();
  const scp = /^([^@/\s]+@)?([^:/\s]+):(?!\/)(.+)$/.exec(u);
  if (scp && !/^[a-z][a-z0-9+.-]*:\/\//i.test(u)) u = `${scp[2]}/${scp[3]}`;
  else u = u.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").replace(/^[^@/]+@/, "");
  return u.replace(/\/+$/, "").replace(/\.git$/i, "").replace(/:\d+(?=\/)/, "").toLowerCase();
}

/** A folder's own key: `dir:` and its path, forward slashes, lower case on Windows. */
export function folderKey(path: string, platform = process.platform): string {
  // The given platform's rules, not this machine's: a Windows path is absolute only to Windows.
  const rules = platform === "win32" ? win32 : posix;
  const p = (rules.isAbsolute(path) ? path : rules.resolve(path)).replace(/\\/g, "/");
  return `dir:${platform === "win32" ? p.toLowerCase() : p}`;
}

export interface Repo {
  /** The key routes go by. */
  key: string;
  /** The folder git calls the top of this checkout. */
  root: string;
}

type Git = (folder: string, args: string[]) => string | undefined;
const git: Git = (folder, args) => {
  const r = spawnSync("git", ["-C", folder, ...args], { encoding: "utf8", windowsHide: true, timeout: 5000 });
  return r.status === 0 ? r.stdout.trim() : undefined;
};

/** The repository a folder is in, or nothing outside git. */
export function repoOf(folder: string, run: Git = git): Repo | undefined {
  const root = run(folder, ["rev-parse", "--show-toplevel"]);
  if (!root) return undefined;
  const remotes = (run(folder, ["remote"]) ?? "").split(/\s+/).filter(Boolean);
  const name = remotes.includes("origin") ? "origin" : remotes[0];
  const url = name ? run(folder, ["remote", "get-url", name]) : undefined;
  if (url) return { key: remoteKey(url), root };
  const common = run(folder, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  return { key: folderKey(common ? dirname(common) : root), root };
}

export type Why = "session" | "repo" | "off" | "default" | "none";

export interface Route {
  /** The map reached; absent when none is. */
  map?: string;
  why: Why;
}

/**
 * Where a repository's sessions go now (`repo` absent: a folder outside git).
 * `session`: one session's own choice (a map, or `off`), set on the
 * Connections page; it comes before the repository's.
 */
export function routeOf(repo: string | undefined, home = homeOf(), session?: string): Route {
  if (session === OFF) return { why: "off" };
  if (session && MAP_NAME.test(session)) return { map: session, why: "session" };
  const own = repo ? readConnections(home).repos[repo] : undefined;
  if (own === OFF) return { why: "off" };
  if (own) return { map: own, why: "repo" };
  const d = currentOf(home);
  return d ? { map: d, why: "default" } : { why: "none" };
}

/** The route in words, for a person or an agent. */
export function routeWords(r: Route, repo: string | undefined): string {
  const what = repo ? (repo.startsWith("dir:") ? `the folder ${repo.slice(4)}` : repo) : "this folder";
  switch (r.why) {
    case "session":
      return `this session reaches map ${r.map}, chosen for it alone`;
    case "repo":
      return `${what} reaches map ${r.map}`;
    case "default":
      return `${what} reaches map ${r.map}, the default`;
    case "off":
      return `${what} is off: its sessions reach no map (archipelago use default --here turns it on)`;
    case "none":
      return `${what} reaches no map: no default is set (archipelago use <map> sets one; --here for this repository only)`;
  }
}

/** A map a session can name for one call: where it is, and, kept here, whether it runs now. */
export interface Reachable {
  name: string;
  where: "here" | "remote" | "account";
  running?: boolean;
  title?: string;
}

const names = (dir: string, json: boolean) => {
  try {
    return readdirSync(dir)
      .map((n) => (json ? (n.endsWith(".json") ? n.slice(0, -5) : "") : n))
      .filter((n) => MAP_NAME.test(n));
  } catch {
    return [];
  }
};

/**
 * The maps this computer can reach, by name: those kept here (running or
 * not), the remote ones named by hand, and the linked accounts'. Running
 * first, then by name. Bounded by the folders and files it reads.
 */
export function reachable(home = homeOf()): Reachable[] {
  const rows = new Map<string, Reachable>();
  for (const name of names(join(home, "maps"), false)) rows.set(name, { name, where: "here", running: !!servedOf(name, home) });
  // A map served here from a data folder elsewhere still has its registry entry.
  for (const name of names(join(home, "servers"), true)) if (!rows.has(name) && servedOf(name, home)) rows.set(name, { name, where: "here", running: true });
  for (const name of names(join(home, "remotes"), true)) if (remoteOf(name, home)) rows.set(name, { name, where: "remote" });
  for (const a of accounts(home)) for (const m of a.maps) if (MAP_NAME.test(m.name) && !rows.has(m.name)) rows.set(m.name, { name: m.name, where: "account", ...(m.title ? { title: m.title } : {}) });
  const now = (r: Reachable) => (r.where === "here" && !r.running ? 1 : 0);
  return [...rows.values()].sort((a, b) => now(a) - now(b) || a.name.localeCompare(b.name));
}
