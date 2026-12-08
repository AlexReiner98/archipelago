# switch

An on/off switch on each card of the Plugins view ([plugins/docs](../docs/README.md)),
for the page's plugins and the server's alike. Each flip is one change set,
shown in activity like any other: flipping it back undoes it.

```
switch ─▶ switch.set ─▶ page item (as page.set writes it) ─▶ page follows   (plugins/page)
                     └▶ server item                       ─▶ switch follows (loader.tree)
```

| File | Runs | What it is |
|---|---|---|
| [server.ts](server.ts) | server | `switch.set`, the flavour `server`, and following it. Injects `types.define`, `graph.read`, `graph.watch`, `action.register`, `loader.tree`, `loader.entries` |
| [view.ts](view.ts) | page | The switch: a fill of `docs.card.head`; the kinds without a plugin: a fill of `docs.list`. Injects `action.invoke`, `slot.fill` |
| [ties.ts](ties.ts) | both | What stops when a card goes off, what a card leaves without a type, and which untyped kinds are no card's (`orphans`); what stands on what and what is needed come from the docs plugin's cards.ts, which lists only what can be turned off |

- **`switch.set`** takes `{ page?, server?, on }`: entry ids of each
  runtime's config tree, and `on` (`null`: as the template has it). The
  page's go into the item `page.set` writes; the server's into an item of
  the flavour `server`, which this plugin lays over the server's template:
  the tree it started with, and what a swap added since
  ([spec/loader.md](../../spec/loader.md)). So switching one plugin doesn't
  take an added one out. One change set either way: `history.undo` takes it all
  back, and both runtimes follow.
- **A card is one switch.** It turns every entry of the card (`entries`,
  read by the docs plugin from each runtime's `loader.tree`) on or off.
- **What else stops** shows on the switch before you flip it: every running
  card that stands on it, however far down. A card stands on the plugins it
  uses and on the plugin whose slot it fills.
- **What it leaves** shows too. An on card's tip says how many items its
  kinds hold (the counts on its card): turned off, they stay on the graph
  unchanged, but no view shows them until it is back on. An off card says
  how many items it hides ("12 items hidden"), beside its switch, from
  `schema.untyped` ([plugins/schema](../schema/README.md)): one read for
  every card, again whenever a card is turned on or off. Without the schema
  plugin nothing is shown.
- **Items whose plugin is gone** is a list after the cards, for the untyped kinds no
  card answers for whose plugin, the one that last defined them, is not
  loaded at all (deleted outright, as `branch` was). No switch brings those
  back, so each kind is a row of its own, with its count and the plugin that
  last defined it; opened, it lists its items, 20 at a time
  (`schema.untyped` with `type`, bounded by `LIMIT_MAX`). The same read of
  `schema.untyped` serves the cards and this list.
- **Items of an unknown kind** follows it, the same kind of rows, for untyped kinds
  no plugin was ever seen defining. They are not plugin-less: a loaded plugin
  may keep its own records as items without a type (archipelago-loop's words
  plugin's `node`, the loaded plugin's `loaded`), or the items are older than the
  schema's memory of who defined what (on a map whose plugin was deleted
  before that memory began, `branch` lands here). Nothing on the map tells
  those apart, so the list says both and lets the items show which.
- **Needed** shows instead of a switch on what the Plugins view, the switch,
  the page following its item, undo and the frame stand on: turning one
  off here would stop the way back. An agent can still call `switch.set`.
- **Restart** shows instead of a switch on a plugin that didn't unload
  cleanly when it was changed. It is off until a restart, whatever its
  switch says.
- **Page only**, for a host that keeps its server as it is (a hosted map):
  `config: { pageOnly: true }` on both entries. `switch.set` refuses any
  server entry, the server's item is never followed, and a card with
  server entries shows "kept by the host" instead of a switch. The page's
  plugins (a theme, a view) still turn on and off.
- **Undo is flipping it back.** Each flip is its own change set in
  activity, where `history.undo` takes any of them back too.

## The way back is locked

The switch never turns off the server plugins that turning things back on
needs: `graph`, `action`, `types`, `page`, `switch`, `history`, `bridge`,
`docs`, `docs-tool` and `mcp` (`LOCKED` in server.ts). `switch.set` refuses
the whole call if it asks for one, and at start an item that says one is
off is not followed. A host adds its own in the switch's config,
`locked: [...]` (its sign-in and gateway), since the off state is kept on
the graph and would come back at every start.
