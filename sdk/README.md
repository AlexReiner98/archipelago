# The plugin SDK

For writing a plugin in a folder of your own, outside this repository,
with only your own code in it. A folder made with it has no copy of the
core's setup and no packages to install.

It is a thin layer over the [spec](../spec/README.md), which is still the
contract between plugins: it adds no capability and no kernel code, and
makes nothing possible that the spec doesn't allow.

## Start one

```
npm run map -- plugins new ../plants
npm run map -- plugins try ../plants
```

`archipelago plugins …` is the same from any folder, once `npm link` has
been run here. Paths are from the folder you run it in.

| Command | What it does |
|---|---|
| `plugins new <dir>` | Makes a small working plugin, named after its folder: one action, one view built from the map's parts, a test, a README, and an `AGENTS.md` and `CLAUDE.md` for an AI agent working in it ([below](#what-new-tells-an-agent)). The sample says when each plant was last watered: change it into your own |
| `plugins try <dir>` | Opens it on a map of its own, `try-<name>`, until Ctrl+C |
| `plugins try <dir> --seed <state>` | Opens it on a map of that state's own, `try-<name>-<state>`, filled once with made-up data by the folder's `try.ts` ([below](#made-up-data)) |
| `plugins check <dir>` | Checks what it imports, then its types, and notes (without failing) a colour or a typeface of its own instead of the style's tokens |
| `plugins test <dir>` | Runs its tests: each `*.test.ts` in `test/` or `tests/` |
| `plugins new <dir> --shared` | The same sample, written for a map a team shares: a server side that runs at a distance and a `box` view ([below](#for-a-shared-map)) |
| `plugins try <dir> --shared` | Opens it as a team's map runs a member's plugin: its server side in a process of its own, its views as boxes |
| `plugins try <dir> --firm <address>` | First reads a firm's shared map through its `/mcp` with your token, and says what its box will name the plugin ([below](#without-a-clone)); then as `--shared` |

- **`new`** never writes over anything: the folder is new or empty, and
  isn't a link or inside this checkout. A name the map uses itself is
  refused, since two entries with one name stop a map from loading.
- **`try`** starts with nothing on the map. It isn't a copy of live, it
  loads no other plugin folder, writes no skill, memory or settings file,
  takes free ports (or `--port`), and leaves the current map alone. The
  map is kept, so trying the folder again opens it again. Only the same
  folder can: a map that `try` didn't make is refused. After a change,
  stop it and try again. A change to the page side alone needs only a
  reload of the page.
- **`check` and `test`** need this checkout's own packages (`npm install`
  here). `check` writes `.archipelago/tsconfig.json` in the folder, which
  says where the core is on this computer. Git ignores it, and the folder's
  own tsconfig.json extends it. A folder whose tsconfig.json doesn't is left
  as it was, and its types aren't checked.

- **Its name** is `"name"` in `archipelago.json`, which `new` takes from
  the folder's name. Rename it there and in the plugin's `id` as you like
  before the map keeps data of it: its try map is named after it, so a new
  name starts a new one.
- **A new map's key**: each map is encrypted, and its key is kept under
  your sign-in, in `~/.archipelago/keys`. A try map's key stays there
  after the map is removed; it unlocks nothing else.

### Made-up data

A view is checked in every state it has (guide/ui.md, "The check"):
empty, some done, all done, too many. `try.ts` in the folder exports one
function per state, each putting made-up data on the map through the
plugin's own actions ([sdk/seed.ts](seed.ts)); `new` writes one with
`some` and `many` (500 rows). `plugins try <dir> --seed many` opens
`try-<name>-many`, seeded once when it is made: try it again and it opens
as it was left; remove it (`npm run map -- ls` says where) to seed afresh.
With no `--seed`, the map starts empty: the empty state.

To keep a plugin on a map, add its folder:
`npm run map -- plugins add <dir> --map <name>`
([runtime](../runtime/README.md), "Plugin folders").

## What `new` tells an agent

A plugin should look like the rest of the map, whoever or whatever writes
it, with no skill of its own. So the sample is built only from the map's
parts and the style's tokens: `sdk/ui.ts` on the page (`Page`, `Head`,
`Field`, `Row`, `Status`, `Button`, `Notice`, `Foot`), and in a box
the same parts as plain DOM, `/@box/ui.js` and `/@box/ui.css`
([below](#for-a-shared-map)). It writes no styles of its own.

`new` also writes `AGENTS.md` (read by most coding agents) and
`CLAUDE.md` (Claude Code's, which imports it) into the folder. They say:

- how to check a change: `check`, `test`, and a look in `try`;
- build from the map's parts and tokens, never ad hoc styles;
- before any work on the view, read [guide/ui.md](../guide/ui.md), which
  ships with the core: boring on purpose (familiar first), the rules, the
  parts, the check on a screenshot. The guide is the one place for all of
  it: the template repeats none of it;
- for design work, the `archipelago-ui` skill, which `new` copies from
  [skills/](skills/archipelago-ui/SKILL.md) into the folder's
  `.claude/skills/`. It walks an agent through the guide, and is derived
  from [impeccable](https://github.com/pbakaus/impeccable) by Paul Bakaus
  (Apache 2.0; its NOTICE.md says what changed).

`new` makes the trusted kind. A plugin meant for a map shared by a team
runs at a distance there, with `box` views and a short list of keys: make
it with `new --shared`, and see
[Plugins for a shared map](../guide/shared-maps.md) before you write it.

## Without a clone

A firm's member who has only Node makes, tries, checks and tests a plugin
for the firm's shared map with the SDK package, `archipelago-sdk`
([package/README.md](package/README.md)):

```
npx archipelago-sdk new ferns
cd ferns
npm run try                                  # plugins try . --shared
npm run check
npm test
npm run try -- --firm https://<the host>     # reads the firm's map first, with ARCHIPELAGO_TOKEN
```

It also connects a computer's AI tools to a map, for a person with no clone
(a map on app.archipelago.tools): `npx archipelago-sdk connect`, with
`disconnect`, `status` and `use`. Those are the core's own commands, run on
the same copy of the core ([relay](../relay/README.md), "connect").

- **The package** is built from this checkout by
  [scripts/sdk-package.ts](../scripts/sdk-package.ts): its bin
  ([package/bin.mjs](package/bin.mjs)) and the core's files that Git tracks
  (`app`, `bin`, `plugins`, `runtime`, `scripts`, `sdk`, `spec` and the
  lock file), no tests, guide or data. Node strips no types under
  node_modules, so the first run of a version copies the core to
  `~/.archipelago/core/<version>` and runs `npm ci --ignore-scripts`
  there ([package/core.mjs](package/core.mjs)). The bin runs this core's
  own `plugins new|try|check|test`.
- **`new`** is `plugins new --shared --run "npx -y archipelago-sdk@<version>"`:
  the folder's package.json scripts run that version, so it keeps its core.
  `try` is always `--shared`.
- **`try --firm <address>`** ([firm.ts](firm.ts)) reads the firm's map
  through `<address>/mcp` with the token in `ARCHIPELAGO_TOKEN` (or the
  variable `--token-env` names): `initialize`, `tools/list` and, on a map
  that serves `do`, `recall` of its actions (`type:action`, a page at a
  time), which writes nothing. It says the name the firm's box gives the
  plugin, from the repository the folder pushes to (`origin`), when that
  isn't the folder's, and the actions named after it the map declares
  already. A map that serves only `recall`, `remember` and `forget`
  ([memory](../spec/memory.md)) doesn't say its actions, and `try` says it
  can't check. Then it tries the
  folder as `try --shared` does. A token reaches a host's `/mcp`, not
  its bridge, so the plugin never runs on the firm's map from
  here: only from the firm's box.
- **Tried as a member tries it**: `node scripts/sdk-smoke.ts <the .tgz>`
  ([sdk-smoke.ts](../scripts/sdk-smoke.ts)) installs the tarball in an
  empty folder with a home of its own, lets its first run install the core
  for real, then runs `new`, `check`, `test` and `try`. CI does it on
  Windows, macOS and Linux, on the oldest Node and the newest
  ([sdk-package.yml](../.github/workflows/sdk-package.yml)).
- **Publishing** is the owner's step: a tag `sdk-v<version>` on a commit of
  main starts [sdk-publish.yml](../.github/workflows/sdk-publish.yml),
  which builds that version, tries it, and publishes it with provenance, in
  the GitHub environment `npm` (required reviewers there make it wait for a
  yes). npm takes it by trusted publishing, or by an NPM_TOKEN secret of
  that environment. `node scripts/sdk-package.ts <out> --version <v> --pack`
  makes the same tarball by hand. Its name is a constant there
  (`PACKAGE_NAME`).

## For a shared map

A team's map runs a member's plugin at a distance: its server side outside
the map, reaching it only through the bridge
([Plugins at a distance](../plugins/bridge/README.md#plugins-at-a-distance)),
and its views as boxes ([box](../spec/box.md)). `--shared` makes and tries
one that way here.

- **`try --shared`** starts the map with its bridge open to plugins at a
  distance and the folder's `box` views served from their own origin. Its
  `server` entries run in a process of their own ([shared.ts](shared.ts)),
  given only what a team's map gives a plugin there (`SHARED_KEYS`): a line
  says which entry runs, and one that injects anything else is named, with
  the key. Its `page` entries don't load. It starts that process again
  whenever the map's stream closes.
- **What it is given** ([remote.ts](remote.ts)): to read, watch and call,
  `graph.read`, `graph.all`, `graph.watch`, `types.read`, `action.list`,
  `action.refusals` and `action.invoke`, each call made as
  `agent:plugin/<name>`; to add to the map, `types.define`,
  `action.register` and `box.check`, through the bridge. Everything it adds
  is named `<name>.…`, and goes when its stream closes.
- **An action** writes its own facts with `call.write`: there is no
  `call.call` at a distance. What it throws is its refusal.
- **`box.check`** (`BoxCheck`) is this SDK's key, not the spec's:
  `check(name, types, fn)`, asked before a change set touching an item of
  one of `types` is saved; `fn(change)` answers `true`, or the words that
  refuse it.
- **Tests**: `testMap(plugins, { shared: true })` gives `box.check` on the
  map in memory, and refuses a plugin that injects a key outside
  `SHARED_KEYS`.
- **A box view** imports only its own files, in its box's folder,
  `/@box/frame.js` and `/@box/ui.js`; `plugins check` says so. One that
  compiles WebAssembly says `"wasm": true` in its entry, and embeds the
  module's bytes in its own JS ([box](../spec/box.md) "WebAssembly").
  One that gives the person a file it made says `"download": true`, and
  saves it with a link to a `blob:` URL ([box](../spec/box.md) "Saving a file").
  One that shows links to web pages says `"links": true`, and gives each
  `target="_blank" rel="noopener noreferrer"`: it opens in a new tab
  ([box](../spec/box.md) "Opening a link").
- **A box's look**: link `/@box/ui.css` (the parts' sheet and the map's
  typeface) and build from `/@box/ui.js` (`page`, `head`, `field`,
  `button`, `status`, `list`, `row`, `notice`, `progress`, `foot`: the
  markup of `sdk/ui.ts`, in plain DOM, from [box-ui.ts](box-ui.ts)). The
  page's tokens arrive as CSS variables, so the box follows the theme.

## What a plugin imports

| From | What for |
|---|---|
| `archipelago/sdk/plugin.ts` ([plugin.ts](plugin.ts)) | The types of a plugin: `Plugin` and `Context` |
| `archipelago/sdk/page.ts` ([page.ts](page.ts)) | The page side only |
| `archipelago/sdk/ui.ts` ([ui.ts](ui.ts)) | The page side: the parts a view is built from ([guide](../guide/ui.md)) |
| `archipelago/sdk/testing.ts` ([testing.ts](testing.ts)) | Tests only |
| `archipelago/sdk/seed.ts` ([seed.ts](seed.ts)) | `try.ts` only: the types of its made-up data (`Seed`) |
| `archipelago/sdk/remote.ts` ([remote.ts](remote.ts)) | Its types only (`BoxCheck`): a plugin for a shared map |
| `archipelago/spec/…` | The contracts |
| `preact`, `preact/hooks`, `htm` | The page side and tests: the page's one copy |
| `node:…` | The server side and tests |
| its own files | Anything inside its folder |

`plugins check` ([check.ts](check.ts)) refuses anything else, with its file
and line. That includes the core's own plugins and runtime, packages,
links, imports worked out as they run, and paths that lead out of the
folder. It follows imports from `archipelago.json`, so a file that both
sides load can use neither Node nor the page.

It finds mistakes. It isn't a sandbox: installing a plugin means trusting it
([Trust](../guide/trust.md)).

## The page side

| Export | What it does |
|---|---|
| `html`, `h` and the hooks | Preact with htm. The hooks are `useState`, `useEffect`, `useMemo`, `useRef` and `useCallback` |
| `addStyle(ctx, css)` | Adds CSS while the plugin is loaded. Use style tokens ([style](../spec/style.md)), and start each class with the plugin's id |
| `useSize(element)` | An element's width and height, followed |
| `useTheme()` | Redraws when the theme changes, for a canvas |
| `person(ctx)` | `act(action, input, why)` runs an action as the person at the page, and `undo(change, why)` takes a change back. A refusal is an answer, never thrown |

The plugin injects each capability itself: `person` needs `action.invoke`.
Use `person` only for something the person did, such as a click, because it
is recorded as their decision. `why` is `{ reason, basis }`: `basis` is what
they did. Who they are comes from the page's connection, never from the
plugin.

## Tests

```ts
const map = await testMap([server, view]);
const out = await map.person.act("plants.water", { name: "Fern" });
await map.person.undo(out.ok ? out.change : undefined);
assert.deepEqual(await map.unload(), []);   // nothing it registered stays
assert.deepEqual(map.errors, []);
await map.close();
```

`testMap` starts a map in memory with the graph, actions, history, schema,
items, links and the base types. Your plugins load last, and it throws,
saying why, if one doesn't. Give a stand-in for anything else they inject
in `{ extra: [...] }`. `{ shared: true }` holds them as a team's map does
([above](#for-a-shared-map)).

- `map.person`, `map.agent` and `map.as(actor, run)` act and undo, as
  each. `map.graph` reads the map.
- `map.registered()` lists every action, type, kind of link, page fill
  and capability. `map.unload()` unloads your plugins and returns what
  they left there. What they saved stays on the map, for undo.
- Page fills are kept (`map.fills()`), not drawn.
- It can't see a timer or a listener added without `ctx.effect`: add each
  with it, so that it goes when the plugin does.

## What isn't here

- **A client for a service on the same computer.** "This computer" is the
  one the map's server runs on, which isn't always the person's. That
  needs its own review.
- **A way to serve a plugin's own data to the page.** Use `graph.read`.
- **Packages of a plugin's own**, and drawing a page in a test.

## Changes

The SDK isn't part of the spec's editions, and may change until a second
real plugin uses it. Each change to what a plugin imports is listed here.

- **28 Nov 2026:** the first version.
- **8 Dec 2026:** the SDK package also runs `connect`, `disconnect`,
  `status` and `use`, so a hosted map's user connects with no clone.
- **7 Dec 2026:** the SDK package (`archipelago-sdk`), for a member with no
  clone; `try --firm`; `new --run`, and a shared plugin's package.json
  scripts (`npm run try`, `npm run check`, `npm test`).
- **6 Dec 2026:** a plugin for a shared map: `new` and `try` take
  `--shared`, `archipelago/sdk/remote.ts` gives its types (`BoxCheck`),
  `testMap` takes `{ shared: true }`, and a box view's scripts are checked.
