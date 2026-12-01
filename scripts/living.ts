/**
 * Edits a living plugin (plugins/living) in an ordinary folder, and saves it
 * to the map in one go. For a server started with --living.
 *
 *   node scripts/living.ts get <plugin> <folder> --port <page port>
 *   node scripts/living.ts new <plugin> <folder> --port <page port>
 *   node scripts/living.ts save <folder> --why "…" [--as agent:name]
 *   node scripts/living.ts state --port <page port>
 *
 * `get` copies the map's files into an empty folder; `new` starts from the
 * files already in one. `save` sends every file, waits for the server and
 * the open pages to switch, and says how that went. It ends with 0 when the
 * new version runs, 1 when it doesn't, and 2 when nothing was saved.
 *
 * When someone else's edits overlap, nothing is saved: they are marked in
 * the folder's files, as git does, and the next save is made over theirs.
 *
 * The folder's `.living/base.json` has the version its files came from.
 * Other names that start with "." and node_modules aren't saved.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { badPath, lines, type Files } from "../plugins/living/code.ts";
import { mergeFiles } from "../plugins/living/merge.ts";

export interface Base {
  plugin: string;
  /** The server's bridge. */
  url: string;
  /** Null: not on the map yet. */
  version: string | null;
  files: Files;
}

interface Refusal {
  code: string;
  message: string;
  detail?: any;
}
type Out = { ok: true; output: any; change?: string } | { ok: false; refused: Refusal };

const baseFile = (dir: string) => join(dir, ".living", "base.json");
const MARK = /^(<<<<<<< yours|>>>>>>> the map's)$/m;

export function readBase(dir: string): Base {
  if (!existsSync(baseFile(dir))) throw new Error(`${dir} isn't a living plugin's folder: start with get or new`);
  return JSON.parse(readFileSync(baseFile(dir), "utf8")) as Base;
}

function writeBase(dir: string, base: Base): void {
  mkdirSync(dirname(baseFile(dir)), { recursive: true });
  writeFileSync(baseFile(dir), JSON.stringify(base));
}

/** The folder's files, as they would be saved. */
export function readFolder(dir: string): Files {
  const files: Files = {};
  const walk = (at: string, path: string) => {
    for (const e of readdirSync(at, { withFileTypes: true })) {
      if (e.name.startsWith(".") || e.name === "node_modules") continue;
      if (e.isDirectory()) walk(join(at, e.name), `${path}${e.name}/`);
      else if (e.isFile()) files[path + e.name] = lines(readFileSync(join(at, e.name), "utf8"));
      else throw new Error(`${path}${e.name} is a link or something else that can't be saved`);
    }
  };
  walk(dir, "");
  return files;
}

/** Makes the folder's files `next`, given what they are now. */
function writeFolder(dir: string, now: Files, next: Files): void {
  for (const path of [...Object.keys(now), ...Object.keys(next)]) {
    const bad = badPath(path);
    if (bad) throw new Error(bad);
  }
  for (const path of Object.keys(now)) if (!Object.hasOwn(next, path)) rmSync(join(dir, ...path.split("/")), { force: true });
  for (const [path, text] of Object.entries(next)) {
    if (now[path] === text) continue;
    const file = join(dir, ...path.split("/"));
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
}

export async function invoke(url: string, action: string, input: unknown, reason: string, as = "agent:living"): Promise<Out> {
  const res = await fetch(`${url}call`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ key: "action.invoke", method: "invoke", args: [{ action, input, reason, authority: { of: "agent", basis: "scripts/living.ts" } }], actor: { id: as, kind: "agent" } }),
  });
  const out = (await res.json()) as { value?: Out; error?: string };
  if (out.error || !out.value) throw new Error(out.error ?? "the server gave no answer");
  return out.value;
}

export async function get(plugin: string, dir: string, url: string): Promise<string> {
  if (existsSync(dir) && readdirSync(dir).length) throw new Error(`${dir} isn't empty`);
  const out = await invoke(url, "living.read", { plugin }, `Copy ${plugin} to a folder`);
  if (!out.ok) throw new Error(out.refused.message);
  mkdirSync(dir, { recursive: true });
  writeFolder(dir, {}, out.output.files);
  writeBase(dir, { plugin, url, version: out.output.version, files: out.output.files });
  return `${plugin} ${out.output.version.slice(0, 8)} is in ${dir}`;
}

export function start(plugin: string, dir: string, url: string): string {
  if (existsSync(baseFile(dir))) throw new Error(`${dir} is a living plugin's folder already`);
  if (!existsSync(dir)) throw new Error(`${dir} isn't there`);
  writeBase(dir, { plugin, url, version: null, files: {} });
  return `${dir} will save as ${plugin}`;
}

export interface Saved {
  /** 0: the new version runs. 1: it was saved and doesn't. 2: nothing was saved. */
  code: 0 | 1 | 2;
  text: string;
  version?: string;
}

/** Takes the map's newer files into the folder: the edits in it are kept, marked where they overlap. */
async function catchUp(dir: string, base: Base, as?: string): Promise<{ conflicts: string[]; merged: string[] }> {
  const out = await invoke(base.url, "living.read", { plugin: base.plugin }, `Merge others' edits to ${base.plugin}`, as);
  if (!out.ok) throw new Error(out.refused.message);
  // Read here, not before: an edit made meanwhile is merged too.
  const mine = readFolder(dir);
  const m = mergeFiles(base.files, mine, out.output.files);
  writeFolder(dir, mine, m.files);
  writeBase(dir, { ...base, version: out.output.version, files: out.output.files });
  return m;
}

export async function save(dir: string, why: string, as?: string): Promise<Saved> {
  // Again when another save lands between reading and saving: the graph then refuses this one whole.
  for (let tries = 0; ; tries++) {
    const base = readBase(dir);
    const mine = readFolder(dir);
    const marked = Object.keys(mine).filter((p) => MARK.test(mine[p]!));
    if (marked.length) return { code: 2, text: `Nothing was saved: settle the marked lines in ${marked.join(", ")} first.` };
    const files: Record<string, string | null> = {};
    for (const [p, t] of Object.entries(mine)) if (base.files[p] !== t) files[p] = t;
    for (const p of Object.keys(base.files)) if (!Object.hasOwn(mine, p)) files[p] = null;
    const out = await invoke(base.url, "living.save", { plugin: base.plugin, base: base.version, files }, why, as);
    if (!out.ok) {
      if (out.refused.code === "graph.conflict" && tries < 5) continue;
      if (out.refused.code === "living.conflict") {
        const { conflicts } = await catchUp(dir, base, as);
        return { code: 2, text: conflicts.length ? `Nothing was saved: someone else's edits overlap yours in ${conflicts.join(", ")}. Both are marked there: settle them and save again.` : "Nothing was saved: others' edits are now in the folder. Save again." };
      }
      return { code: 2, text: out.refused.message };
    }
    const { version, merged } = out.output as { version: string; merged: string[] };
    const went = await invoke(base.url, "living.wait", { plugin: base.plugin, version, seconds: 20 }, `See how ${base.plugin} switched`, as);
    // Others' edits that were merged come into the folder. Its base moves only with them: a base whose files
    // aren't its version would have the next save take them back out.
    const read = await invoke(base.url, "living.read", { plugin: base.plugin }, `See what ${base.plugin} is now`, as);
    let clash: string[] = [];
    if (read.ok) {
      const now = readFolder(dir);
      // From what was sent: anything edited while this ran is kept.
      const m = mergeFiles(mine, now, read.output.files);
      clash = m.conflicts;
      writeFolder(dir, now, m.files);
      writeBase(dir, { ...base, version: read.output.version, files: read.output.files });
    }
    const also = `${merged.length ? ` Merged with others' edits in ${merged.join(", ")}.` : ""}${clash.length ? ` Lines edited meanwhile overlap in ${clash.join(", ")}: they are marked.` : ""}`;
    const saved = `Saved ${version.slice(0, 8)}${out.change ? ` (${out.change})` : ""}.${also}`;
    const how = went.ok ? went.output : { ok: false, error: went.refused.message };
    if (how.ok) return { code: 0, version, text: `${saved} It runs${how.last ? `: ${how.last.ms} ms, ${how.last.pages ? `${how.last.pages - how.last.late} of ${how.last.pages} open pages` : "no page open"}` : ""}.` };
    return { code: 1, version, text: `${saved} It doesn't run: ${how.error}${how.running ? ` Still running ${how.running.slice(0, 8)}.` : ""}` };
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { port: { type: "string" }, why: { type: "string" }, as: { type: "string" } } });
  const [what, a, b] = positionals;
  const url = () => {
    const port = Number(values.port);
    if (!Number.isInteger(port) || port < 1 || port > 65533) throw new Error("--port is the page's port, the one in its address");
    return `http://127.0.0.1:${port + 2}/`;
  };
  try {
    if (what === "get" && a && b) console.log(await get(a, resolve(b), url()));
    else if (what === "new" && a && b) console.log(start(a, resolve(b), url()));
    else if (what === "save" && a && values.why) {
      const out = await save(resolve(a), values.why, values.as);
      console.log(out.text);
      process.exitCode = out.code;
    } else if (what === "state") {
      const out = await invoke(url(), "living.state", {}, "See the living plugins");
      console.log(JSON.stringify(out, null, 2));
    } else {
      console.error('living: get <plugin> <folder> --port <n> | new <plugin> <folder> --port <n> | save <folder> --why "…" [--as agent:name] | state --port <n>');
      process.exitCode = 2;
    }
  } catch (err) {
    console.error(`living: ${(err as Error).message}`);
    process.exitCode = 2;
  }
}
