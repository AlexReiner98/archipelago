# docs

What each running plugin is for and what it adds, read from the plugins
themselves, never typed apart from them; and the Guide, read from the
repository's own Markdown. The reference behind it holds
what each loaded plugin injects and provides (with the spec contract and
edition of each key), the actions it declared and their inputs, the kinds
of item it defines, the places its nodes speak at, the slots it declares
and fills, its config, its `about`, what it declares it does outside the
map (`effects`), and whether it is built in.

| File | Runs | What it is |
|---|---|---|
| [read.ts](read.ts) | both | `reference(runtime, sources)`: one entry per loaded plugin, from the runtime's fibers, `action.list`, `types.read`, `agent.tree`, `slot.read` and the spec's capability lists; `activityOf` a run's events per plugin |
| [index.ts](index.ts) | server | The plugin `docs`: provides `docs.read` (`plugins()`, `watch(on)`, `origins(folders)`, `guide()`, `chapter(path)`), with items per kind (`graph.read`) and the newest run (`exchange.read`) |
| [origin.ts](origin.ts) | server | `origins(root)`: where each plugin came from, at what commit or version, and when it last changed, read from its folder (git, `package.json`, its files' times), kept 30 s per folder |
| [files.ts](files.ts) | server | The guide's chapters from the files: `guide(root)` in order, `read(root, path)` one of them |
| [markdown.ts](markdown.ts) | both | Markdown into blocks (`parse`, `inline`, `chapter`), and where a link points (`resolve`, `slug`) |
| [tool.ts](tool.ts) | server | The plugin `docs-tool`: the MCP tool `plugins` (`mcp.host`), so agents read the same reference. No input: a line per plugin, naming its irreversible actions, then the plugins given to the map (`plugins.list`, read as the agent) with the version that runs and a newer one at the source; `plugin`: its whole entry, its effects included |
| [view.ts](view.ts) | page | The plugin `docs`: the read-only Plugins view (`#docs`) |
| [page.ts](page.ts) | page | A plugin's own page: its sections, fills of `docs.page` |
| [cards.ts](cards.ts) | page | What the view shows: one card per folder, its counts, the lists, what uses what, a state in words, an action's input in words |
| [guide.ts](guide.ts) | page | The plugin `guide`: the Guide view (`#guide`), drawn by the document reader, and a section on each plugin's page in Plugins that opens its README |
| [prose.ts](prose.ts) | page | Markdown blocks drawn as Preact, never set as markup |

## The Plugins view

Shaped like other apps' plugin lists (VS Code, Chrome, Obsidian, Home
Assistant, WordPress), and drawn with the shared parts
([guide/ui.md](../../guide/ui.md)): a card is a row of one list, its status
in a word first (`statusOf`: Failed, Waiting, Restart tinted, then On or
Off as its switch reads it), its name and the line it declares, its switch
at the end. The list is what needs the person first, then the plugins
added to this map (a plugin folder the page mounts at `/ext/<name>/` is
added, `fromRoot`), each named in words; the intro says to ask the agent to
add another. The parts Archipelago is built from fold under one link at
the foot, with a filter of all, on and off and a search, as plumbing
(guide/ui.md, "Useful first"). Opening a row shows what
it does outside the map, the counts of what it adds, where it came from and
a link to its page; one row is open at a time.

- **One card per plugin as a person sees it:** the plugins in one folder (a
  server half and a page half, a plugin and its tool) are one card, named
  for the folder (`byFolder`). What uses what is read in each runtime
  before the halves join, so the page's bridge is no tie on the server.
  A card keeps the ids of its plugins (`ids`), for what is known by plugin,
  such as scoped reads ([graph-scope](../graph-scope/README.md)).
- **What it is for** is the plugin's own `about` (`Plugin` in
  [runtime/core.ts](../../runtime/core.ts)), one plain sentence for a
  person. A test holds every plugin in this repository to it.
- **What it does outside the map** is the plugin's own `effects`
  ([spec/effect.md](../../spec/effect.md)), read from its module, so a card
  shows them while the plugin is off too: each with what starts it, the
  actions that do, and whether undo takes it back. An action is marked
  irreversible when an effect its own plugin declares for it can't be
  undone; a plugin never marks another's. The list on the plugin's page
  names them when it is off, since its actions aren't registered then.
  With none, a card says "It says it does nothing outside the map", which
  isn't "none": nothing checks it. A plugin whose module failed to import
  says what it does outside the map is unknown.
- **Counts that open, live where they can be:** views (each opens its
  tab), parts of views, items of its kinds on the map (each kind opens the
  Map on it, through `find.query`), kinds of link, actions, nodes for
  agents (opens the context interface), what it did in the newest run (opens the
  run in the context interface, through `here.run`), and how many plugins use it.
- **Only what a person can turn on or off** (`listed`): a plugin with a
  switch that the view, its switch and undo don't stand on (`needed`, from
  `ROOTS`). The rest (the graph, the bridge, the frame, the history…) is
  left out while it runs; one that fails or waits is listed, since that
  needs the person. Its page still opens from the links in other rows.
- **Lists by category:** needs attention (waiting, failed, off until a
  restart) first, only when there are any; then one list per category, in
  `CATEGORIES` order, each by name. Each plugin declares its category
  (`category` on the plugin, beside `about`; a theme made with `theme()` is
  "look"), and a test holds every plugin in this repository to one of them:

  | Category | What is in it |
  |---|---|
  | `views` | Ways to look at the map |
  | `kinds` | What the map can hold, and the links between items |
  | `agents` | How agents reach the map, and what it says to them |
  | `data` | Making, checking, keeping and syncing items |
  | `apps` | Work built on the map for one job |
  | `look` | Colours, type and themes |
  | `system` | What the page and the map stand on |

  A plugin that declares none, or one not listed, shows under "Other". A
  plugin added from outside this repository (the fiber's `source` isn't
  under its root) is tagged.
- **Where it came from**, in one quiet line in an opened row: "This
  repository at 3f2a1c9, changed 2 days ago", or "Outside: my-plugins
  v1.2.0, changed today", and "edited …, not committed" when its folder has
  edits. Nothing is declared for it: the server reads it from the plugin's
  folder (origin.ts): the last commit that changed the folder and its date,
  the version of the nearest `package.json`, else the newest file's time.
  The page's own plugins are in this repository's folders, so the server
  reads theirs too (`docs.read.origins(folders)`).
- **What went wrong**, on a failed plugin's card instead of only "failed":
  its error, when it was seen failing, and where to look: the file and line
  it threw at (the stack's first frame in its own folder), else its module,
  and the log (the server's `server.log` when this process writes it, else
  its output; the browser's console for the page). Its page adds the
  stack, folded. A plugin whose module failed to import has no fiber: its
  card is read from the config tree (`loader.tree`'s status and tree),
  named for its folder.
- **A change that failed** (the loader's swap,
  [spec/loader.md](../../spec/loader.md), or a hot reload whose new version
  doesn't start): the card says "Its last change
  failed, so the one before still runs", when and why, until a change works. A plugin that didn't unload
  cleanly says "Off until a restart" instead of "Failed", and is in Needs
  attention. Both are read from the runtime (`runtime.swaps`), shown on the
  plugin's page, and said by the `plugins` tool. They are in memory, so a
  restart clears them.
- **When**, without a time in the spec: the loader's status
  ([spec/loader.md](../../spec/loader.md)) carries the error, not when, so
  whoever reads it notes the time it first sees each failure (`Seen`),
  on every tree change and every second. A failure that goes is
  forgotten, so failing again is a new time; a docs plugin that reloads
  sees its failures anew.
- **A plugin's page** opens from its name (`docs.plugin`, a `here` key): what
  it adds with counts, its actions and what each takes in words (folded:
  they are written for agents), where its nodes speak, the newest run, the
  plugins it stands on and that use it,
  and its wiring last, folded.
- **Composable.** A row's end (beside its fold) is the slot `docs.card.head`,
  what it shows opened `docs.card`, a plugin's page `docs.page`, all `many`; each fill gets
  `{ plugin, all }`. This plugin fills the body and the page. The on/off switch
  is the [switch plugin](../switch/README.md)'s fill in the head. After the
  cards, `docs.list` (`many`, each fill gets `{ all }`) holds what belongs
  to no card: the switch's list of kinds whose plugin is gone. Before the
  cards, `docs.top` (`many`, each fill gets `{ all }`) holds what adds to
  the list: the [plugins plugin](../plugins/README.md)'s line to give the
  map a plugin, and the plugins given.
- **Entries.** Each card holds its entries in each runtime's config tree
  (`entries`: id, side, off), read from `loader.tree`'s status by position,
  so a switch knows what to turn.

## The Guide

What a new person reads, from the files as the running server holds them,
so it can't drift from them (`docs.read.guide()`, `docs.read.chapter(path)`).
The Guide is a document, drawn by [reader.ts](reader.ts): chapters down
the side, the way on at the foot.

- **In order:** the path that [guide/README.md](../../guide/README.md)
  lists (what Archipelago is, first run, concepts, writing a plugin,
  trust, the spec), then the spec's contract docs in
  the order [spec/README.md](../../spec/README.md) links them, then every
  plugin folder's README by name. Only those files can be read.
- **No walls of text:** a chapter's lead is open; each `##` section is
  folded to its first lines (one short paragraph starts open), and a click
  opens it. Contents are one line each; at 640 px or less they are one
  picker.
- **Links stay in the Guide:** a link to another chapter opens it at its
  heading (`guide.open`, a `here` key: `path#anchor`); one out of the
  repository opens a tab; another file of the repository is named, not
  opened.
- **Linked with Plugins:** a plugin's README opens its page in Plugins
  (`docs.plugin`); a plugin's page there has a section, a fill of `docs.page`,
  that opens its README here.
- **Tested:** [test/guide.test.ts](../../test/guide.test.ts) holds the
  order, the Markdown read, and that every link in every chapter resolves,
  its heading included.

## How it reads

- **It only looks.** It reads the runtime it runs in (its fibers: a plugin's
  `about`, `inject`, what it `provided()`, its state, config, `source`
  and child plugins, and `loader.tree`'s status and tree), and its
  plugins' folders and their git history, and invokes no action. A fiber's state has no event,
  so `watch` also looks for a change every second (`config.every`); a
  change on the map or the exchange is told at most that often.
- **Reads are bounded:** one page of at most 100 items per kind (past it,
  `100+`), the newest run only, one page of its events.
- **Config is shown as it is** to agents, except functions (`ƒ`) and
  fields whose name says secret (`token`, `password`, `auth`, ...: `•••`).
- `docs.read` is the plugin's own key, like `verdict.read`; the bridge serves
  it.
