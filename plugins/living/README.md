# living

A trial of plugins whose code is on the map. A save is one change set, and
the server and the open pages switch to it together, or neither does: no
git, restart or reload. Undo brings the earlier code back the same way.

**It is off unless the server is started with `--living`.** Use it on a
scratch map, not on one you keep.

**It is not a sandbox.** Living code has the server's and the page's full
rights. Anything that can call an action on this server can save code that
runs at once. That is meant for code written on this computer.

| File | Runs | What it is |
|---|---|---|
| [index.ts](index.ts) | server | The actions, and following the map. Injects `action.register`, `graph.read`, `graph.watch`, `types.define`, `loader.entries` and `bridge.serve` |
| [view.ts](view.ts) | page | Loads the page halves, and the view **Living code**. Injects `living.pages`, `bridge.link`, `loader.entries`, `renderer.draws`, `here.hold`, `action.invoke` and `slot.fill` |
| [code.ts](code.ts) | server | What may be saved, and the version some files make |
| [copies.ts](copies.ts) | server | What is kept on this computer: copies, and what may run |
| [merge.ts](merge.ts) | both | Merging two edits of the same files |
| [state.ts](state.ts) | both | What the two halves say to each other |

## Trying it

```
node app/server.ts --data <scratch folder> --port 5840 --living --no-write --no-watch
cp -r sdk/living-sample <folder>
node scripts/living.ts new tally <folder> --port 5840
node scripts/living.ts save <folder> --why "The first version"
```

Open the page, and the views Tally and Living code. Edit the folder's files
and `save` again. [scripts/living.ts](../../scripts/living.ts) says the rest
(`get` copies a plugin from the map into a folder).

## On the map

A plugin is a `living_plugin` (a record), and each file a `living_file`,
`part_of` it, with its whole text. The plugin's `version` is the hash of all
its files.

- Every save changes `version`, so of two saves made at once from one
  version, the graph refuses one (`graph.conflict`). Undoing an older save
  is refused until the later ones are undone. So the files are always a
  version that someone saved.
- Files that don't make the version they say never run. `living.save` and
  `living.allow` refuse them, and the view says so.

A plugin has an `archipelago.json`, like a plugin folder. Its name is the
plugin's, and its entry ids are that name or start with it and `-`. An id
that the server or the page already uses is refused. At most 50 files, 256
KB each and 1 MB in all. A module may import its own files by relative path,
the core as `archipelago/…`, and packages. A module that doesn't parse, or
that imports a file that isn't there, isn't saved. The import check reads
the text, so it can't see an import whose path is worked out as it runs.

| Action | Does |
|---|---|
| `living.read` | Every file, and their version |
| `living.save` | Saves changed files, from a `base` version. Merges edits saved since; where they overlap or touch, refuses with both, marked (`living.conflict`) |
| `living.wait` | How the switch to a version went, once it is done |
| `living.state` | What runs of each plugin |
| `living.allow` | Lets a version from elsewhere run on this computer |
| `living.retry` | Tries the map's version again, if it failed |

## A switch

The steps, each waiting for the open pages. A page that doesn't answer in
time (2 s, or 4 s to start) is left behind.

1. **checking**: the version's copy is made, and pages fetch its modules.
   Fetching runs a module's top level, but doesn't start the plugin.
2. **away**: pages unload the old one. From here no page's code for this
   plugin may call the server.
3. The server swaps its half (`loader.entries`). Before that is final:
4. **trying**: pages start the new one and draw its views once, out of
   sight. When one can't, the server puts the old one back from memory, and
   then the pages do.
5. **steady**: the new version is kept as the one that runs. Its **trial**
   starts: for 10 s after a page has started it, a view that can't draw
   still sends both sides back.

- **One version.** A page's calls say which copy its code is in, and the
  bridge refuses any other than the one the server runs, and the plugin's
  updates to it. So a page that was frozen through a switch can't use the
  new server with old code. What it already shows stays until it catches up.
- **No page open.** The trial starts once a page has started the new
  version. If the first page to open can't, or its views can't draw, both
  go back.
- **A call still running** when its plugin changes saves nothing
  (`action.changed`, [action](../action/README.md)). What it did outside the
  map stays done.
- **A version that failed** stays on the map, so that it can be fixed from
  there. The last one that worked keeps running, and the failed one isn't
  tried again by itself. Undoing back to it doesn't run it either.
- **A view that can't draw** ([renderer](../renderer/README.md)) says why in
  its own place, and the rest of the page goes on. After the trial nothing
  goes back by itself: Living code says it, and Undo is there.
- **A save can be reported as running, then go back** in its trial. Ask
  `living.wait` about that version again to hear why.
- **Drawn out of sight, a view's effects run too,** for about 60 ms, beside
  the one on the page. A view has to clean up after itself: one that sets a
  global leaves it set to the copy that is gone. A view whose slot hands it
  props isn't drawn this way, though one that fails on the page is caught.
- **Your place is kept.** What the plugin's declared page keys held is there
  for the new version, and for the old one if it goes back: not what the
  failed one changed. What only a component holds, such as words typed into
  a form and not saved, is lost in every switch. Keep what should stay in a
  page key.
- **What isn't checked:** that the code does the right thing, or an error in
  a click, a timer or a request. Only that each half imports and starts, and
  its views draw.
- **An old version that doesn't unload cleanly** is off until a restart.

## On this computer

`<data>/living/`, never on the map, so it doesn't sync:

- `copies/<plugin>/<version>/`: each version's files. Node and the page
  server (at `/ext/@living/`) load the same copy. A copy is checked against
  its version before it is used. It can be made again while the map has that
  version. **None is removed yet**, and Node keeps each version it has
  loaded in memory until a restart.
- `<data>/living/state.json`: the version that runs, the one being tried, those allowed
  and those that failed. It is replaced in one step. When it can't be read,
  no living code runs.

**A version runs only if it was saved or allowed on this computer.** Code
that comes by sync or import waits, with **Allow here** in the view. Nothing
can be saved over it or merged with it before that, as that would allow it
too. `living.allow` asks for a person's authority. Like any authority, that
is what the caller says: it stops mistakes, not an agent set on it. A copy
of a map allows nothing until it is allowed again.

**A start** runs the version that ran, and if that fails, the one before it
if it is still kept. Then it follows the map. A version that was being tried
when the server stopped counts as failed, so one that crashes or hangs the
server as it starts isn't tried again. Code that hangs later can still stop
the server: end it, and start it without `--living`.

## When a page hangs

Open it with `?living=off` (`/app/?living=off#living`): it loads no living
code, switches don't wait for it, and the view can still undo.

## What undo covers

Undoing a save brings the earlier code back on both sides. It doesn't undo
what the code did: not its changes to the map (each is a change set of its
own), nor anything outside it.

**Data in a field the earlier code doesn't have stays, and isn't reported.**
A save gave a plugin's type a new field, the field was set on an item, and
the save was undone. The value stayed on the item, and the item still
worked, but the field couldn't be changed, and `schema.untyped` and
`schema.quarantined` didn't name it. Bringing the code back brings the
field back. Set it to nothing first to leave nothing behind.

## Tried with a real plugin

The shop plugin from archipelago-apps ran as it is, with only a manifest
added: five modules, its own types and link, page keys, panels and a planner
both halves use. What it showed is fixed here: page keys lost their values
in each switch, and the 12 actions it registers had the page read its
lists dozens of times, which held up its answer to the server.

## Not yet

Plugins that write files or run programs, the core and its packages, more
than one plugin in one switch, removing old copies, exporting to git, and a
hosted map. Tests are in [living.test.ts](../../test/living.test.ts) and
[living-calls.test.ts](../../test/living-calls.test.ts).
