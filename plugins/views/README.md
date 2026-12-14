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
| [view.ts](view.ts) | page | The side list, Home and the page's name; declares `views.first` and `views.card`. Injects `slot.declare`, `slot.fill`, `slot.read`, `slot.arrange`, `here.*`, `find.index`, `loader.tree` (read only, for where each view came from) |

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
item tagged `home`, else the home kind: `views`, the plugins' views.

## The side list and Home

- **The side list** (10 Dec 2026, guide/ui.md "Useful first"), as most
  apps lay theirs out: **Home** first, then the views plugins added,
  grouped by plugin (headings only when two or more plugins added views),
  the one shown marked; at the foot **Settings** and **Help**. Settings
  opens the first built-in view that runs the map (Plugins, Roles and
  rules, Your agents, History); while one shows, the list is those, with
  **Back** above them, as a settings screen does. Help is the Guide
  (pick.ts `place`, `HELP`). It folds away like any side.
- **Home** (`views/home`, the kind `views`): the plugins' views, one card
  each, as a phone's home screen. A card is worth more than the side
  list's line: it shows where the view stands, from the slot `views.card`
  (a fill named as the view's center fill, by the same plugin, pick.ts
  `cardFor`: what needs you, a figure or two, no buttons), else what its
  plugin is for (its `about`); a box's card has none, since its fill is
  the frame plugin's. The whole card opens the view. Home has no
  main button of its own (10 Dec 2026: "Continue in" the view used last
  named one view and read as singling it out). A new map's first step
  leads above the cards, in the slot `views.first` (the connect plugin's
  prompt). With no views, it says what a plugin is and how to get one.
  Last comes the slot `views.add`: where the map takes plugins, the
  plugins plugin's **Add a plugin** tile, which opens Settings, Plugins,
  ready to paste a repository's address (11 Dec 2026: a member couldn't
  find where to add theirs).
  The top bar holds the page's name, and no picker or search: the side
  list is the way between views.
- **Where each view came from** (8 Dec 2026). A plugin's group is named
  in words (`job-search` is "Job search"); the tooltip says "Added by the
  plugin job-search, from acme/job-search" when the host gives the
  repository.
  Where a view came from is read from the page's config tree
  (`loader.tree`, read only; pick.ts `sources`): a fill whose plugin was
  loaded from a plugin folder (`/ext/<name>/`, an app on a hosted map, a
  folder of one's own) is that folder's; a box's fill is its box host's,
  as the plugin in `config.plugin`, with `config.repo` when given. Every
  other fill is built in. A saved view is its center fill's. A box that
  declares `wasm` ([spec/box.md](../../spec/box.md) "WebAssembly") says
  "It runs WebAssembly" after its plugin, on its line and its group's; one
  that declares `download` ("Saving a file") says "It can save files to
  your computer"; one that declares `links` ("Opening a link") says "It
  can open web pages in a new tab".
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
- **A picked view shows at once**, as the apps people know switch: the
  side list and the top bar stay still, and a view that is still reading
  says so itself (10 Dec 2026: a fade of the whole page, half a second
  long, read as a reload; guide/ui.md, rule 11).
