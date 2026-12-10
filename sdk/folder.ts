/**
 * A plugin folder on this computer: made from the template, told where the
 * core is, and given an empty map to try it on. Node only.
 *
 * Where the core is differs on each computer, so it is written to
 * `.archipelago/tsconfig.json` in the folder, which Git ignores. The
 * folder's own tsconfig.json extends it.
 */
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { capabilities } from "../spec/index.ts";

/** What a new plugin may be called: its id, its folder's name in the page's URLs, and the start of its actions' names. */
export const PLUGIN_NAME = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
/** What `extends` says in the tsconfig.json of a folder made here. */
export const EXTENDS = "./.archipelago/tsconfig.json";
/** The file that marks a map as one `plugins try` made, and for which folder. */
const TRIED = "plugins-try.json";

const list = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir) : []);
const isLink = (path: string) => lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() ?? false;
const fold = (path: string) => (process.platform === "win32" ? path.toLowerCase() : path);
const same = (a: string, b: string) => fold(resolve(a)) === fold(resolve(b));

/** Whether a path is a folder, or somewhere in it. */
function within(path: string, dir: string): boolean {
  const r = relative(fold(resolve(dir)), fold(resolve(path)));
  return r === "" || (!r.startsWith("..") && !isAbsolute(r));
}

/** The ids of the core's own entries, on the server and the page. A second entry with one of them stops a map from loading. */
export function coreEntries(core: string): Set<string> {
  const ids = new Set<string>();
  for (const file of ["tree.ts", "page-tree.ts"])
    for (const [, id] of readFileSync(join(core, "app", file), "utf8").matchAll(/\bid: "([^"]+)"/g)) ids.add(id!);
  return ids;
}

/** Writes where the core is, for the folder's type check. Refused (throws) when `.archipelago` is a link: it would write elsewhere. */
export function writeLocal(dir: string, core: string): void {
  const at = join(dir, ".archipelago");
  const file = join(at, "tsconfig.json");
  if (isLink(at) || isLink(file)) throw new Error(`${isLink(at) ? at : file} is a link: remove it, and it is made again here`);
  const path = (...parts: string[]) => join(core, ...parts).replaceAll("\\", "/");
  // `paths` takes a package's own types file, not its folder.
  const local = {
    extends: path("tsconfig.json"),
    compilerOptions: {
      typeRoots: [path("node_modules", "@types")],
      paths: {
        "archipelago/*": [path("*")],
        preact: [path("node_modules", "preact", "src", "index.d.ts")],
        "preact/hooks": [path("node_modules", "preact", "hooks", "src", "index.d.ts")],
        htm: [path("node_modules", "htm", "dist", "htm.d.ts")],
      },
    },
  };
  mkdirSync(at, { recursive: true });
  writeFileSync(file, `${JSON.stringify(local, null, 2)}\n`);
}

/** Where a new plugin folder keeps the core's skills (sdk/skills): Claude Code's project skills. */
export const SKILLS = join(".claude", "skills");

/** The command the template's package.json scripts run (`npm run try`), from a clone with `npm link`. */
export const RUN = "archipelago plugins";

/**
 * Makes a plugin from the template, named after its folder: with `shared`,
 * the one written to run at a distance, as a team's map runs a member's
 * plugin (sdk/template-shared). `run` is the command its package.json
 * scripts run instead of `RUN`: the SDK package pins its own version there
 * (sdk/package). Refused (throws) when the folder has anything in it:
 * nothing is ever overwritten.
 */
export function newFolder(dir: string, core: string, { shared = false, run }: { shared?: boolean; run?: string } = {}): { name: string; dir: string; files: string[] } {
  const at = resolve(dir);
  const name = basename(at);
  if (!PLUGIN_NAME.test(name) || name.length > 40) throw new Error(`"${name}" can't be a plugin's name: lowercase letters, digits and single "-" between them, from a letter, 40 at most`);
  const spaces = new Set(capabilities.map((c) => c.key.split(".")[0]!));
  if (coreEntries(core).has(name) || spaces.has(name) || list(join(core, "plugins")).includes(name)) throw new Error(`${name} is a name of the map's own: pick another`);
  if (within(at, core)) throw new Error(`${at} is inside the core's own checkout: keep a plugin in a folder of its own, beside it for example`);
  if (isLink(at)) throw new Error(`${at} is a link: name the folder itself`);
  if (existsSync(at) && (!lstatSync(at).isDirectory() || list(at).length)) throw new Error(`${at} is there already, and isn't an empty folder`);

  const template = join(core, "sdk", shared ? "template-shared" : "template");
  const files = (readdirSync(template, { recursive: true }) as string[]).filter((f) => lstatSync(join(template, f)).isFile()).sort();
  for (const file of files) {
    const to = join(at, file);
    mkdirSync(dirname(to), { recursive: true });
    let text = readFileSync(join(template, file), "utf8").replaceAll("my-plugin", name).replaceAll("my_plugin", name.replaceAll("-", "_"));
    if (run && file === "package.json") text = text.replaceAll(RUN, run);
    writeFileSync(to, text, { flag: "wx" });
  }
  // The UI skill (sdk/skills), where Claude Code finds a project's skills: a copy, as the template is.
  const skills = join(core, "sdk", "skills");
  const skillFiles = (readdirSync(skills, { recursive: true }) as string[]).filter((f) => lstatSync(join(skills, f)).isFile()).sort();
  for (const file of skillFiles) {
    const to = join(at, SKILLS, file);
    mkdirSync(dirname(to), { recursive: true });
    writeFileSync(to, readFileSync(join(skills, file)), { flag: "wx" });
  }
  writeLocal(at, core);
  return { name, dir: at, files: [...files, ...skillFiles.map((f) => join(SKILLS, f))].map((f) => f.replaceAll("\\", "/")) };
}

/** A folder's test files: `*.test.ts` in `test/` or `tests/`. */
export const testsOf = (dir: string): string[] =>
  ["test", "tests"].flatMap((t) => list(join(dir, t)).filter((f) => f.endsWith(".test.ts")).sort().map((f) => join(dir, t, f)));

/**
 * Whether a new map may start empty there, or why not. A map with data is
 * never opened as an empty one; the plugin folders it was told to load
 * (plugins.json) and its server.log aren't data.
 */
export function notEmpty(map: string, data: string, from?: string): string | undefined {
  if (map.toLowerCase() === "live") return "live is the map you keep: --empty is for a new one";
  if (from !== undefined) return "--from copies a map and --empty starts one with nothing: give one of them";
  if (list(data).some((f) => f !== "plugins.json" && f !== "server.log")) return `map ${map} has data already (${data}): --empty is only for a new map`;
  return undefined;
}

/**
 * Makes the data folder of the map a plugin folder is tried on, marked as
 * made here. Once made, only the same plugin folder opens it again, so a
 * map that was copied, or is kept, is never taken for one. Refused (throws)
 * otherwise.
 */
/** Makes a try map's data folder, or checks one is this folder's: true when it was just made. */
export function tryData(data: string, dir: string): boolean {
  const mark = join(data, TRIED);
  mkdirSync(dirname(data), { recursive: true });
  if (isLink(data)) throw new Error(`${data} is a link: plugins try only opens maps it made`);
  try {
    mkdirSync(data);
    writeFileSync(mark, `${JSON.stringify({ folder: resolve(dir) })}\n`, { flag: "wx" });
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
  }
  let made: unknown;
  try {
    made = (JSON.parse(readFileSync(mark, "utf8")) as { folder?: unknown }).folder;
  } catch {}
  if (typeof made !== "string") throw new Error(`there is a map in ${data} that plugins try didn't make, so it isn't opened`);
  if (!same(made, dir)) throw new Error(`the map in ${data} was made to try ${made}: remove that map first, or rename this plugin folder ("name" in archipelago.json)`);
  return false;
}
