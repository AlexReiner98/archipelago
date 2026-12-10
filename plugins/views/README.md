# views

A view is one item holding a whole arrangement of the page. Pick one and
the page changes to it; nothing is written, so picking is looking.

```
view item ─▶ center (here.view) + settings (here keys) + arrange (slot.arrange) ─▶ the page
```

| File | Runs | What it is |
|---|---|---|
| [pick.ts](pick.ts) | both | The flavour `view`, and the list: home, tabs, sections, search |
| [apply.ts](apply.ts) | page | Shows a view, taking the last one back |
| [index.ts](index.ts) | server | Defines the flavour. Injects `types.define` |
| [view.ts](view.ts) | page | The picker, the list of views at the side, and the views in the command line. Injects `slot.fill`, `slot.read`, `slot.arrange`, `here.*`, `find.index`, `find.offer`, `loader.tree` (read only, for where each view came from) |

## A view item

The flavour `view` (base record). An agent makes one with `items.create`
and takes it back with `history.undo`.

| Field | Holds |
|---|---|
| `center` | The fill in center, `plugin/name` (`map/map`, `home/view`) |
| `here` | Settings: `here` keys set while it shows (`{ "find.query": "in:i_…" }`) |
| `arrange` | Fill to a region, a slot or `"off"`, laid over the page's while it shows |
| `tags` | Words: `home`, `pinned` |

A view whose center fill isn't loaded is left out. Leaving a view clears
the settings it set that the next one doesn't.

## Seeded: one view per kind

Every fill in center is a view with no item, titled by the fill, with the
id `map` (its plugin), or `plugin/name` when a plugin has two. Config names the
home kind (`home`, default `field`) and the kinds listed next (`pinned`).

## Home

The one view tagged `home` opens first and tops the list: the newest view
item tagged `home`, else the home kind. The page has no home page of its
own.

## The picker

- **One picker** at the start of `top`, after the name and a rule, and no
  tabs: the title of the view shown, with its fold mark, drawn as a menu
  button. The bar stays the same however many views there are (21 Nov
  2026).
- **A list of the views down the left side** (9 Dec 2026), as most apps
  list their sections: every view, grouped as the command line groups them
  (headings only when a plugin added views), the one shown marked. It
  folds away like any side (the frame's fold). The picker stays, for
  Ctrl+K and search.
- **The picker and Ctrl+K are one list**, the command line's (the command
  plugin): the picker sets `command.open`, as the key does (5 Dec 2026).
  The views are offered there through find's `find.offer`: with nothing
  typed, every view in order (home, then views tagged `pinned`, then the
  kinds, then a section for each item views are `part_of`), the one shown
  marked `shown`; typed words find views by title and section, beside the
  items. The picker needs the command plugin, which the page loads.
- **Where each view came from** (8 Dec 2026). With nothing typed, the list
  is in groups under quiet headings: **Built in** (the views that come with
  Archipelago), then one group for each plugin that added views, named in
  words (`job-search` is "Job search"), its heading saying "Added", or
  "Added from acme/job-search" when the host gives the repository. The
  tooltip says it in full. Home's group leads. With words typed, an added
  view names its plugin at the right, and its plugin's name and repository
  find it. Only one group (nothing added): no headings.
  Where a view came from is read from the page's config tree
  (`loader.tree`, read only; pick.ts `sources`): a fill whose plugin was
  loaded from a plugin folder (`/ext/<name>/`, an app on a hosted map, a
  folder of one's own) is that folder's; a box's fill is its box host's,
  as the plugin in `config.plugin`, with `config.repo` when given. Every
  other fill is built in. A saved view is its center fill's. A box that
  declares `wasm` ([spec/box.md](../../spec/box.md) "WebAssembly") says
  "It runs WebAssembly" after its plugin, on its line and its group's; one
  that declares `download` ("Saving a file") says "It can save files to
  your computer".
- **The hash** names the view shown (`#map`, `#i_…`), so a link opens it.
  An older `#map/map` link opens that kind.
  Each view picked is a history entry of its own, so the browser's Back
  and Forward step through the views; Back to a bare URL opens home.
- **A view whose plugin reloads** (a hot update, a plugin switched off and on)
  is gone for a moment: it stays picked with its hash, and shows again as
  soon as its fill does. Only if it is still gone after 2 s does home stand
  in, the hash kept, so a reload opens it. Picking another view drops it.
- **Opening on a view not loaded yet** (`firstView`): the page waits up to
  3 s for the hash's view, as its plugin may load after home's. If it is
  still not there, home stands in and the hash's view is held the same
  way: the hash is kept, and the view shows as soon as its plugin loads. The
  hash is never dropped for home.
- **`here.view`** set by something else (an agent, a panel) shows the
  view of that kind; not while the shown view's own fill is gone, when the
  frame is only standing another fill in for it. `views.view` (page) says which view shows.
- **A picked view fades in** ([fade.ts](fade.ts)) through the page's own
  ground: a cover of the background colour fades in over half of
  `switch_ms` (450), the view changes under it and lays itself out for
  `switch_wait_ms` (100), and the cover fades away over the other half. The
  old view and the new are never drawn over each other, and the new one's
  first unsettled frames are never seen. Both are the plugin's config;
  `switch_ms: 0` or reduced motion changes it at once.
