/**
 * The app, server side: `npm run serve` (or `npm run dev`, which writes no
 * file outside its data). One process runs
 * - the dev server for the page (runtime/serve.ts, port 5180), and
 * - a Node runtime with the server's plugins, hot-reloaded: graph, action,
 *   types and the bases (work, question, record, actor, links, items) with
 *   the trial flavour branch, interchange (a moved map's change sets),
 *   exchange, agent, git (a run's repository as facts), claim (the
 *   shared plan), the Claude Code adapter (5181), the
 *   map's agent tools on its MCP server (mcp), the reference read from the
 *   running plugins (docs, and its `plugins` tool, docs-tool), and
 *   the bridge (5182) the page reaches them through.
 *   The learning loop (words, hub, scripted, verdict, profile, the Context
 *   interface and the rest)
 *   is a plugin folder of its own, archipelago-loop, loaded with --plugins.
 *
 * On fixed ports (the default, or --port), a port already taken is refused
 * in one line, naming it and `npm run map -- serve`, before anything is
 * written (scripts/maps.ts `takenOf`).
 *
 * --port moves all three (page, page + 1, page + 2); --no-watch turns hot
 * reload off, for the page and the plugins, so nothing is watched. Without
 * it, the server and the page each watch every loaded plugin folder too. ARCHIPELAGO_PORT and
 * ARCHIPELAGO_WATCH=0 set the same, so scripts/live.ts can start any commit:
 * an older one ignores them and runs on the default ports.
 *
 * --no-write (ARCHIPELAGO_WRITE=0) leaves every writer off: a plugin
 * folder's entries that say `"writes": true`
 * (the learning loop's skill, memory and settings writers). The dev server (`npm run dev`, `dev:start`) runs so
 * beside a live one: those files are what real sessions load, and only live
 * writes them. `npm run serve`, a person's own copy, writes them.
 *
 * --checkout dir (ARCHIPELAGO_CHECKOUT) names the checkout people work in,
 * when the server runs from another: where the page's line that connects
 * the AI tools here is run (plugins/connect). scripts/live.ts sets it to the
 * checkout live was set up from, since live runs from a worktree of its own.
 *
 * The page serves <data>/files at /files/, images only: a note's
 * `![alt](/files/shot.png)` draws from there (plugins/item/README.md).
 *
 * --map name (ARCHIPELAGO_MAP) serves a map by name (scripts/maps.ts): its
 * data is <home>/maps/<name>, outside any checkout; it takes any free port
 * unless --port names one; it records itself in <home>/servers/<name>.json
 * while it runs, and a second server for the same map is refused, naming
 * the one that runs. --from copies a map in when this one has none yet: a
 * map's name copies that map; a data folder (an older server's) is moved
 * in with its ledgers, so the folders it had connected report to this map. Folders connected to it report by its name,
 * so they follow it to whatever port it takes (plugins/connect).
 *
 * The page's header says which map, commit and checkout this is (plugins/serving).
 *
 * --plugins dir (ARCHIPELAGO_PLUGINS, folders split by the path delimiter)
 * loads a plugin folder kept outside this repository beside the plugins
 * here: its archipelago.json names its server and page entries
 * (runtime/folders.ts). Give it once for each folder. With neither, the
 * server loads the folders its map remembers (<data>/plugins.json, set with
 * `npm run map -- plugins add <dir>`). A folder that won't load is left out
 * in one line; the rest start. Which folders loaded, and from where, are in
 * the map's registry entry and `serving.about` (live:status, the Plugins view).
 *
 * Ctrl+C or SIGTERM unloads every plugin, then exits. On Windows, where
 * stopping another process is always hard, it also looks for a request to
 * stop in its data folder, and does the same (scripts/stop.ts).
 *
 * Point Claude Code at the adapter (plugins/claude-code/README.md) and open
 * http://127.0.0.1:5180/app/.
 *
 *   node app/server.ts [--map name [--from map|dir]] [--data dir] [--port 5180] [--no-watch] [--no-write] [--checkout dir] [--plugins dir]… [--shared] [--seed state]
 *
 * --shared loads the plugin folders as a team's map takes a member's: their
 * `box` views only, and the bridge open to plugins at a distance, so their
 * server side runs outside this process (sdk/shared.ts, `plugins try --shared`).
 */
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { existsSync } from "node:fs";
import { parseArgs } from "node:util";
import { NodeHost } from "../runtime/node.ts";
import { serve, type DevServer } from "../runtime/serve.ts";
import type { Hot } from "../plugins/serving/index.ts";
import { boxEntries, boxFolders, chooseFolders, downloadBoxes, linkBoxes, wasmBoxes, FROM_WORDS, holds, loadFolders, missingLine, mounts, pageEntries, serverEntries, type Folder } from "../runtime/folders.ts";
import { pageAccess, pageTree, serverTree } from "./tree.ts";
import { temporaryPlace } from "../scripts/place.ts";
import { actor, seedOf, SEED_NAME } from "../sdk/seed.ts";
import type { ActionInvoke } from "../spec/action.ts";
import { claim, commitOf, freePort, hasMap, homeOf, letPortGo, MAP_NAME, mapDir, release, snapshot, sourceOf, takenLine, takenOf, update } from "../scripts/maps.ts";
import { onAsked } from "../scripts/stop.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const { values } = parseArgs({
  allowNegative: true,
  options: {
    map: { type: "string", default: process.env.ARCHIPELAGO_MAP || undefined },
    from: { type: "string" },
    data: { type: "string" },
    port: { type: "string", default: process.env.ARCHIPELAGO_PORT || undefined },
    watch: { type: "boolean", default: process.env.ARCHIPELAGO_WATCH !== "0" },
    write: { type: "boolean", default: process.env.ARCHIPELAGO_WRITE !== "0" },
    checkout: { type: "string", default: process.env.ARCHIPELAGO_CHECKOUT || undefined },
    plugins: { type: "string", multiple: true },
    shared: { type: "boolean", default: false },
    seed: { type: "string" },
  },
});
const map = values.map;
const commit = commitOf(root);
if (map !== undefined && !MAP_NAME.test(map)) {
  console.error(`refused: "${map}" is not a map name (letters, digits, ".", "_" and "-")`);
  process.exit(1);
}
const data = values.data ?? (map ? mapDir(map) : join(root, "app", ".data"));
if (map) {
  // One server per map: the registry says who serves it, and the MCP proxy finds it there.
  const home = homeOf();
  const claimed = claim({ map, pid: process.pid, checkout: root, data, started: new Date().toISOString(), ...(commit ? { commit } : {}) }, home);
  if (!claimed.ok) {
    const r = claimed.running;
    console.error(`refused: map ${map} is already served by pid ${r.pid}${r.port ? ` on http://127.0.0.1:${r.port}/app/` : ""}, from ${r.checkout}${r.commit ? ` at ${r.commit}` : ""}. Stop it first (npm run map -- down ${map}).`);
    process.exit(1);
  }
  process.on("exit", () => release(map, process.pid, home));
  if (values.from && !hasMap(data)) {
    const from = sourceOf(values.from, home);
    snapshot(from.dir, data, { takeover: from.takeover });
    console.log(`map ${map}: ${from.takeover ? "moved in" : "copied"} from ${from.dir}${from.takeover ? ", with the folders it had connected" : ""}`);
  }
}
// The plugin folders: --plugins, else ARCHIPELAGO_PLUGINS, else what the map remembers; one line for each that won't load.
let chosen: ReturnType<typeof chooseFolders>;
try {
  chosen = chooseFolders({ flag: values.plugins, env: process.env.ARCHIPELAGO_PLUGINS, data });
} catch (e) {
  console.error(`plugin folders: ${(e as Error).message}; none loaded`);
  chosen = { dirs: [] };
}
const { folders, missing } = loadFolders(chosen.dirs);
for (const m of missing) console.error(missingLine(m, chosen.from));
const pluginFolders = {
  ...(chosen.from ? { from: chosen.from } : {}),
  loaded: folders.map((f: Folder) => ({ name: f.name, dir: f.dir })),
  missing,
};
const PAGE = values.port ? Number(values.port) : map ? await freePort() : 5180;
// A port given, or the fixed one: refused in one line while it is taken, before anything is written.
if (values.port || !map) {
  const taken = await takenOf(PAGE);
  if (taken.length) {
    console.error(takenLine(PAGE, taken));
    process.exit(1);
  }
}
if (map) {
  update(map, process.pid, { port: PAGE, plugins: pluginFolders });
  process.on("exit", () => letPortGo(PAGE));
}
// A map kept somewhere that goes away goes with it: said once, at start (scripts/place.ts).
const away = temporaryPlace(data);
if (away) console.log(`note: this map's data (${data}) won't last: ${away}. To keep a map, run it from a checkout in a folder you keep (README, "Set it up to keep").`);

// What hot reload does with each folder, as it is when asked (plugins/serving). The page server starts last.
let page: DevServer | undefined;
const holders = folders.map((f) => ({ ...f, holds: holds(f) }));
const hot = (): Hot => ({
  on: values.watch,
  folders: Object.fromEntries(
    holders.map((f) => [f.name, {
      server: { unwatched: host.unwatched(f.dir), ...host.reloads.state(f.holds) },
      page: { unwatched: page ? page.unwatched(f.dir) : "the page server is starting" },
    }]),
  ),
});
/** What is wrong in the folders, each said once. */
let problems: string[] = [];
/** Says in a line that a folder isn't watched, and has open pages ask again. */
const unwatched = (side: string) => (dir: string, why: string) => {
  const f = folders.find((x) => x.dir === dir);
  console.error(`${f ? `plugin folder ${f.name}` : dir}: the ${side} isn't watching it (${why}); restart to watch it again`);
  page?.tell();
};

// Folders' boxes: views the map doesn't trust, from an origin of their own three ports above the page (spec/box.md).
const BOX = `http://127.0.0.1:${PAGE + 3}/`;
const boxed = boxFolders(folders);
const boxServer = Object.keys(boxed).length
  ? [{ id: "box-server", plugin: "plugins/box/server.ts", config: { port: PAGE + 3, folders: boxed, wasm: wasmBoxes(folders), download: downloadBoxes(folders), links: linkBoxes(folders), ancestors: pageAccess({ port: PAGE }).origins, onListen: (p: number) => console.log(`boxes on http://127.0.0.1:${p}`) } }]
  : [];

const tree = [...serverTree({
  data,
  port: PAGE,
  write: values.write,
  serving: { root, ...(map ? { map } : {}), ...(commit ? { commit } : {}), folders: pluginFolders, hot },
  ...(values.checkout ? { checkout: values.checkout } : {}),
  ...(values.shared ? { atDistance: true } : {}),
}), ...(values.shared ? [] : serverEntries(folders, { write: values.write, data })), ...boxServer];

const host = new NodeHost({
  tree,
  base: pathToFileURL(root + "/").href,
  watch: values.watch ? [join(root, "plugins"), ...folders.map((f) => f.dir)] : undefined,
  onUnwatched: unwatched("server"),
  onReload: (r) => {
    if (r.reloaded.length) console.log(`reloaded ${r.reloaded.join(", ")}`);
    const now = holders.flatMap((f) => host.reloads.state(f.holds).problems.map((p) => `plugin folder ${f.name}: ${p}`));
    for (const line of now) if (!problems.includes(line)) console.error(line);
    problems = now;
    page?.tell();
  },
});
host.runtime.onError = (fiber, error) => console.error(`[${fiber.plugin.id}]`, error);
await host.start();
await host.runtime.settle();
for (const s of host.loader.status()) {
  if (s.state !== "active") console.log(`${s.id}: ${s.state}${s.missing ? ` (waiting for ${s.missing.join(", ")})` : ""}${s.error ? ` ${s.error}` : ""}`);
}
// --seed <state>: a try map just made gets the plugin folder's made-up data for that state (sdk/seed.ts), through its actions.
if (values.seed) {
  const folder = folders.find((f) => existsSync(join(f.dir, "try.ts")));
  try {
    if (!SEED_NAME.test(values.seed)) throw new Error(`"${values.seed}" is not a state's name (a-z, 0-9 and "-")`);
    if (!folder) throw new Error("no plugin folder has a try.ts");
    const seed = seedOf((await import(pathToFileURL(join(folder.dir, "try.ts")).href)) as Record<string, unknown>, values.seed);
    const run = actor(host.runtime.root.get<ActionInvoke>("action.invoke"), values.seed);
    await seed(run.act);
    console.log(`seeded the ${values.seed} state: ${run.ran()} action${run.ran() === 1 ? "" : "s"} run`);
  } catch (e) {
    console.error(`seed ${values.seed}: ${(e as Error).message}`);
  }
}
// A note's pictures: <data>/files, at /files/ on the page's own origin.
// The page's own entries at /app/tree.json (app/tree.ts `pageTree`).
// Plugin folders' page files at /ext/<name>/, and their page entries at /app/plugins.json (runtime/folders.ts).
const served = (page = await serve({
  port: PAGE,
  root,
  watch: values.watch,
  files: join(data, "files"),
  bridge: PAGE + 2,
  mounts: mounts(folders),
  plugins: [...(values.shared ? [] : pageEntries(folders)), ...boxEntries(folders, BOX, values.shared)],
  tree: pageTree(),
  log: (line) => console.log(line),
  onUnwatched: unwatched("page"),
  ...pageAccess({ port: PAGE }),
}));
console.log(`${map ? `map ${map}: ` : ""}map on ${served.url}app/${values.watch ? "" : " (hot reload off)"}`);
for (const f of folders) console.log(`plugin folder ${f.name}: ${f.server.length} server, ${f.page.length} page entries, from ${f.dir}${chosen.from ? ` (${FROM_WORDS[chosen.from]})` : ""}${host.unwatched(f.dir) || served.unwatched(f.dir) ? "" : ", reloads as you edit"}`);

const stop = async () => {
  await served.close();
  await host.stop();
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
if (process.platform === "win32") {
  onAsked(data, () => {
    console.log("asked to stop: unloading the plugins");
    void stop();
  });
}
