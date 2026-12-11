# The runtime

The kernel: a small Cordis runtime ([arXiv 2608.25512](https://arxiv.org/abs/2608.25512))
and its loader. No dependencies. The same TypeScript runs on Node 22.18+ (type
stripping) and in the browser (the dev server strips types).

| File | What it is | Paper |
|---|---|---|
| [core.ts](core.ts) | Effects, coeffects, fibers, the Caller | §3.1–3.3, §5.1 |
| [loader.ts](loader.ts) | The config tree: load, unload, disable, order | §5.2.1 |
| [hmr.ts](hmr.ts) | The module graph HMR walks, and what each host's reloads did (`Reloads`) | §5.2.2 |
| [watch.ts](watch.ts) | Watches directories for both hosts' HMR | |
| [node.ts](node.ts) | Node host: resolve hook, HMR of the directories it is given | |
| [serve.ts](serve.ts) | Dev server for the browser: types stripped, HMR pushed; with `files`, that folder's raster images at `/files/`; with `mounts`, plugin folders at `/ext/<name>/`, watched too | |
| [folders.ts](folders.ts) | Plugin folders kept outside this repository: their `<folder>/archipelago.json`, read into server and page entries, and boxes (spec/box.md) | |
| [sqlite.ts](sqlite.ts) | Kept for the vault's keys (`vault.sqlite`) and for reading a map's SQLite files while it moves to Postgres. Every SQLite store opens here (`better-sqlite3-multiple-ciphers`): encrypted at rest with its store key (spec/vault.md, `storePragmas`), or plain without one; a store in clear refused with a key, an encrypted one without; copies by `VACUUM INTO` | |
| [guard.ts](guard.ts) | What every local server checks first: its own Host, and no foreign Origin | |
| [browser.ts](browser.ts) | Browser host | |

## A plugin

```ts
export default {
  id: "verdict",
  about: "Judges whether each node worked.",        // one plain sentence: what a person reads about it
  effects: [],                                      // what it does outside the map, declared (spec/effect.md)
  inject: ["exchange.watch", "action.register"],   // stays inactive until each is provided
  apply(ctx, config) {
    const watch = ctx.get("exchange.watch");       // only keys it injected
    watch.on(/* … */);                              // returns a Dispose: this plugin's effect
    ctx.effect(() => { /* change */ return () => { /* undo */ }; });
  },
};
```

Everything a plugin registers goes when it unloads. A key nothing provides
leaves the plugin waiting; when the provider comes back, so does the plugin.
A provider can be removed at any time: its consumers tear down first, then
it does. A teardown that hangs past `runtime.teardownLimit` (5 s) is
reported and skipped, never waited on forever.

## A provider

```ts
ctx.provide("action.register", (caller, from) => ({
  register: (def) => from.effect(() => { add(def, caller); return () => remove(def); }),
}));
```

`serve(caller, from)` runs once per calling context. `caller` is who calls
(`Caller` in spec/common.ts): the plugin, the actor and run that interception
set (`from.intercept({ actor, run })`), and the plugin's position in the config
tree, all read live. Making a registration `from.effect(...)` makes it the
caller's, so it goes when the caller unloads. Brokers order contributions with
`byPosition(a.caller, b.caller)`. When several active plugins provide a key, the
first in the config tree is bound.

## The config tree

```ts
await loader.apply([
  { id: "graph", plugin: "./plugins/graph/index.ts" },
  { id: "page", intercept: { actor }, children: [
    { id: "panel", plugin: "./plugins/panel/index.ts", config: { … } },
  ] },
]);
```

A new url rebuilds an entry, a new config reloads it, `disabled` unloads it,
`intercept` changes in place, and a move only changes order.
`loader.swap({ put, remove }, keep)` changes a group of entries or none of
them. It imports first, and starts what ran before again when the new ones
don't start. An entry that doesn't unload cleanly is off until the host
restarts, since something of it may still be running (`Fiber.left`, kept by
the kernel). An entry a swap loads again hands over: its old fiber's
`handover` settles when the swap ends, so the renderer keeps that fiber's
views drawn until then and the new load's take their places, never a blank
in between. Plugins use it as `loader.entries`
([spec/loader.md](../spec/loader.md)). `runtime.swaps` has why each entry's
last swap failed, for the Plugins view.
`loader.status()` gives each entry's state: `off` (disabled), `waiting`
(with the capabilities it is `missing`), `active`, `failed` and so on.

## Plugin folders

Plugins can be kept outside this repository, in a folder of their own
(another repository), and loaded beside the ones here:
`npm run map -- plugins add <dir>` once, and the map loads it on every
start from then on. The list is kept with the map's data, in
`<map>/plugins.json` (`{ "folders": [<dir>, …] }`), so `npm run map --
serve`, `live:start`, `archipelago` and `promote` bring the folders back
with no variable set; a copy of a map (`--from`, a branch map copied from
live) loads the same ones. `plugins ls` lists them, `plugins rm <dir|name>`
takes one out; each takes effect at the next start. `--map live` for live.

For one start only, `node app/server.ts --plugins <dir>` (once for each
folder), or `ARCHIPELAGO_PLUGINS` with the folders split by the path
delimiter, which `npm run map -- serve` and live pass on: either wins over
the map's list. A folder named but not loadable (gone, no manifest, a
second of one name) is left out in one line, naming it and where the list
came from; the rest start. Which folders loaded, and from where, are in
`live:status`, `npm run map -- ls` and the page's Plugins view ("Plugin
folders", [plugins/serving](../plugins/serving/README.md)). The folder's `<folder>/archipelago.json`
names it and lists its entries, paths relative to it:

```json
{ "name": "design",
  "server": [{ "id": "solver", "plugin": "solver/map.ts" }],
  "page": [{ "id": "solver", "plugin": "solver/index.ts" }] }
```

- The server's entries come after this repository's; the page's are
  served at `/ext/<name>/`, listed at `/app/plugins.json` (as `ext/<name>/…`,
  relative to the page's base), and added after the page's own. Those the server chooses: `pageTree()` in
  [app/tree.ts](../app/tree.ts), listed at `/app/tree.json` (`serve`'s
  `tree`), which [app/boot.ts](../app/boot.ts) starts with. A host leaves a
  page plugin out of that list by id; a server that lists none gets the
  page's whole own list.
- An open page reads `/app/plugins.json` again when the page server's
  `/@hmr` says something changed or reconnects, when the page is shown
  again, and every 5 seconds while it is shown
  ([app/folders.ts](../app/folders.ts)). What changed is one
  `loader.entries` swap: an entry that changed reloads, one that went
  unloads, and the rest aren't touched, so a host that changes the list
  (a box plugin updated) needs no page reload. A list that can't be read
  changes nothing. A box's view stays as it shows while its entry
  reloads, and a new `version` of it loads behind it
  ([plugins/box](../plugins/box/README.md)).
- `box` lists views the map doesn't trust, each in a sandboxed frame from
  an origin of its own (three ports above the page), reaching the map
  only as the plugin ([spec/box.md](../spec/box.md),
  [plugins/box](../plugins/box/README.md)). A folder with boxes and no
  `page` entries isn't served at `/ext/<name>/`: its files are on the box
  server only.
- Its code imports this repository by package name:
  `from "archipelago/spec/graph.ts"`. The Node host resolves it to the
  checkout that serves ([node.ts](node.ts)), and the page server rewrites
  it to that file relative to the module (`../../spec/graph.ts`): either way the same module this repository's
  plugins import, never a second copy. The folder's own `node_modules`
  (`npm install <this checkout>`, which links it) is only for its type
  check and its tests.
- A server entry that says `"writes": true` (it writes files outside the
  map's data, such as skills or settings) is off on a server that doesn't
  write (`--no-write`, `npm run dev`). Each server entry whose config is an
  object, or absent, is given the map's data folder as `config.data`.
- `npm run map -- plugins new <dir>` makes one with nothing to install,
  and `plugins check`, `test` and `try` work on it
  ([sdk](../sdk/README.md)).
- Its files are watched while hot reload is on
  ([below](#editing-a-plugin-folder)).
- No sandbox: a folder's plugins are trusted as this repository's are
  ([Trust](../guide/trust.md)).

### Editing a plugin folder

While hot reload is on, the server watches this repository's `plugins/` and
every loaded folder. The page server watches this repository and every
loaded folder. A change reloads the entries whose module it reaches,
helper files included, and the plugins that use what they provide. A file
that both sides use reloads on both, and one that only the page uses never
reloads the server's plugin. The page itself isn't reloaded.

- **The two sides reload separately.** They can differ for a moment, or for
  longer when one side fails. Nothing makes them match.
- **A version that doesn't import** leaves the old one running on that
  side. The failed change is kept: the next change that reaches any of its
  modules reloads all of its entries, so a fix in one file doesn't leave
  another entry on the old version.
- **A version that imports but doesn't start** is tried again once the
  others have, as it may have started before one it needs. If it still
  doesn't, and it ran before, all that reloaded with it goes back to what ran
  before, and the change is kept as above. What it did outside its undo
  stays. If something of either version didn't undo, that entry stays off
  until a restart, so two never run at once. One that waits for something
  nothing provides goes on waiting, and one that wasn't changed but fails
  stays failed: neither is put back. If it needed another file that wasn't
  saved yet, save it again after that one.
- **Still needs a restart:** adding or removing a folder, changing its
  `archipelago.json`, and a change to this repository's `runtime/` or, on
  the server, anything else outside `plugins/` and the folders. After a
  restart, reload the open pages: the page server only knows the modules
  it has served since it started.
- **Only read:** a file that was read but not written reloads nothing. Windows
  reports a read too, so a report counts only when the file's write time, size
  or number changed. In a folder whose name starts with a dot, a file's first
  report always counts.
- **Not watched:** anything under `node_modules` or `.git`. A file no
  loaded module imports, such as one in `.archipelago`, reloads nothing.
- **A folder inside another watched directory** has no watcher of its own,
  so one edit is one reload. A folder that can't be watched, or is moved
  or removed, is said in one line by each side, and the rest go on. It
  isn't watched again until a restart.
- **`--no-watch`** (`ARCHIPELAGO_WATCH=0`) watches nothing and sends pages
  nothing. A page you reload still gets its files from disk as they are
  then, so it can run newer code than the server until a restart.

The Plugins view says which folders are watched on each side, when each
side last reloaded, and what is wrong ([serving](../plugins/serving/README.md)).
The server's log says what reloaded, what was sent to pages, and why
something couldn't. Why one page kept its old version is shown in that page.

## Running it

- `npm test` runs the tests, `npm run check` typechecks.
- `npm run dev` serves the repository on port 5280 (dev); open
  `/test/browser/` for the fixture page, and edit `test/browser/plugins/word.ts`
  to see a hot reload.
- A change to `runtime/` itself is declined by HMR: restart.

## Under a prefix

Everything the page loads is relative to the page: its plugins to the
page's base, each module's imports to the module (the page server rewrites
them so, `./word.ts?v=2`, never `/plugins/word.ts`), and the bridge beside
the page's folder ([app/boot.ts](../app/boot.ts)). So a host can serve a
map's page under a prefix of its own, `/m/<map>/app/`, and every request
the page makes stays under it: one person can have several maps open, one
per tab, on one origin.
