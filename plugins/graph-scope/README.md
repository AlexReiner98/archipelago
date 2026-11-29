# graph-scope

Lets a plugin read only the types granted to it, and records each of those
reads. Provides `graph.scoped` and `graph.reads`
([spec/graph.md](../../spec/graph.md), proposed edition 13).

```
plugin ─▶ graph.scoped ─▶ granted? ─▶ graph.read ─▶ its items
                             └▶ refused: graph.type_not_granted
                     each one ─▶ graph.reads ─▶ Plugins view, harness view
```

| File | Runs | What it is |
|---|---|---|
| [index.ts](index.ts) | server | The plugin `graph-scope`: `graph.scoped`, `graph.reads` and its own key `graph-scope.state` (what is granted, how many records are kept and since when). Injects `graph.read` |
| [log.ts](log.ts) | server | The record: the newest `keep`, in memory, a page at a time and live |
| [serve.ts](serve.ts) | server | `graph-scope-serve`: hands `graph.reads` and `graph-scope.state` to the page. Injects both, and `bridge.serve` |
| [access.ts](access.ts) | both | How a plugin reads the map, and a record, in words |
| [view.ts](view.ts) | page | Fills `docs.page` and `harness.run`. Injects `graph.reads`, `graph-scope.state`, `bridge.link`, `here.set`, `slot.fill` |

## What it doesn't do

It limits only a plugin that has no other way to read the map, and it
stops no one who means harm:

- `graph.read`, `graph.watch`, `graph.all` and a write stage still see every
  type, and leave no record. The plugins in this repository that read the
  map use those. Nothing here uses `graph.scoped` yet.
- Actions, the exchange and other plugins' capabilities can show a plugin
  types it wasn't granted.
- There is no sandbox. A plugin can import its way around capabilities, and
  it names its own id, so one that takes a granted id gets that grant.

## Grants

They are this plugin's config, in the config tree, by plugin id:

```ts
{ id: "graph-scope", plugin: "plugins/graph-scope/index.ts", config: { grants: { summary: ["work", "part_of"] } } }
```

| Key | Default | |
|---|---|---|
| `grants` | none | The types each plugin may read, by its id. A plugin that isn't there is refused |
| `keep` | 10000 | How many records to keep, the newest |

- [app/tree.ts](../../app/tree.ts) grants nothing. There is no action or
  control that grants a type: change that entry, or a host's own tree.
- Types match exactly. `work` doesn't grant the types made from it, and a
  link's type (`part_of`) needs its own grant.
- A grant is the plugin's own. A child plugin has its own id, and needs its
  own.
- A grant that isn't a list of types stops this plugin from loading, so a
  mistake is never read as another grant.
- A link read has to name its type: `graph.read` takes none to mean every
  type, so that is refused here and never passed on.
- **The page can't use `graph.scoped`.** Every call from the page is made by
  the bridge, so a grant to it would be one to every plugin on the page.

## The record

- Who read is taken from the calling context as the read begins: the plugin,
  and the actor and run when the context has them. A plugin reading
  through the context it loaded with has neither. To record them, it reads
  through a context intercepted with them.
- A read leaves its one record before it is answered, so one that takes long
  is recorded when it ends. One refused before it reads anything is recorded
  too.
- `ok` says whether it was allowed. An allowed read that failed is `ok`,
  with nothing returned, and its error goes to the plugin as it is.
- A type name is cut at 200 characters, so a plugin asking for anything
  can't fill the memory. It is still whatever the plugin asked for: one
  that asked for an id as a type has put it in its own record.
- **It is in memory.** It starts again when the server restarts or this
  plugin reloads, which a change of grants does. A cursor from before that
  finds nothing, never newer records.
- A watcher that throws is reported, and never fails the read.

## Where it shows

- **On each plugin's page in the Plugins view:** whether it can read every
  type (`graph.read`, `graph.watch`, `graph.all`, `graph.stage`), or only
  asks for scoped reads, or neither. What is granted to it, and its newest
  scoped reads, live: those made for a run, and those made in the
  background. A record names a plugin, so a card of several shows the
  reads of each (`ids` in [docs](../docs/README.md)).
  Where a plugin doesn't ask for scoped reads, has no grant and has no
  records, only how it reads the map shows.
- **On graph-scope's own page:** every grant, and every plugin's reads.
- **On a run in the harness view:** how many scoped reads are kept for it
  and how many were refused; a click lists them. It fills `harness.run`,
  a slot the harness view declares. That view comes from a plugin folder,
  and while it isn't loaded the fill shows nowhere.

When the server can't be reached, each of these says the record can't be
read, rather than that there are no reads.
