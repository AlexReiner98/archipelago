# graph

The graph plugin stores items and links. The log of committed change sets
is the truth and the graph's tables are its projection (decided 27 Nov
2026): the history plugin keeps the whole log, and `graph.since` only the
last sets, for watchers. This is what every other plugin sees of it. Types: [graph.ts](graph.ts).

## Capabilities

| Key | Gives |
|---|---|
| `graph.read` | Bounded reads |
| `graph.watch` | Live watch |
| `graph.stage` | Add a stage to the write chain |
| `graph.commit` | Enter the write chain (the action plugin only) |
| `graph.all` (12) | Every item, a page at a time |
| `graph.scoped` (13) | Bounded reads of granted types only |
| `graph.reads` (13) | The record of those reads |
| `graph.forget` (15) | Forgotten values out of the sets it keeps |
| `graph.sight` (18) | Whether the caller's reads are restricted, and which of some ids it sees |

## Items and links

An item is `{ id, type, fields }`. A link is an item with `from` and `to`.
The graph knows no types: which types exist, their fields and their
statuses are the schema plugin's, enforced in the write chain.

## Reads are bounded

| Read | Bound |
|---|---|
| `get(ids)` | the ids given, at most `LIMIT_MAX` |
| `of(type, page)` | a page |
| `links(id, {type, dir}, page)` | a page |
| `since(page)` | a page of committed change sets |
| `all(page)` (`graph.all`, edition 12) | a page of items, in the order each was first made |
| `now()` | a cursor |

A page is at most `LIMIT_MAX` (500). No read returns the whole graph. A
query language, search or views are plugins built on these.

`graph.all` is for a checkpoint of the log: the whole map at one seq, for
a map whose journal doesn't reach back to its first change
([history](../plugins/history/README.md)). It is its own capability, so
`graph.read` keeps its edition 1 meaning.

## Scoped reads

Edition 13. `graph.read` bounds how much a plugin reads, not which types,
and its meaning is fixed. A plugin that can work with fewer types injects
`graph.scoped` instead:

| Read | Refused when |
|---|---|
| `get(ids)` | any item's type isn't granted: the whole read |
| `of(type, page)` | the type isn't granted |
| `links(id, {type, dir}, page)` | the link type isn't granted; `type` is required |

- **Grants** are the provider's to hold, by plugin id, in its own config,
  so they are the config tree's to change. A plugin with none is refused.
  No call here grants anything, and who is reading comes from the calling
  context (`Caller`).
- **Exact types.** A base's grant isn't its flavours'. A link is an item, so
  its type is granted like any other. It holds the ids at both ends, and
  reading the items there needs their types granted.
- **A refusal** has the code `graph.type_not_granted` and returns nothing.
  For `of` and `links` it names the type asked for. For `get` it names
  neither item nor type, though it still says that one of the ids is an
  item of a type not granted.
- The bounds are `graph.read`'s.

It limits only a plugin with no other way to read the map. `graph.read`,
`graph.watch`, `graph.all` and a write stage see every type, and leave no
record. An action the plugin calls, the exchange or another plugin's
capability can also give it what it wasn't granted. A plugin that imports
its way around capabilities is neither limited nor recorded. Grants are for
plugins, not for the person or agent using one.

## The record of reads

Edition 13. Each `graph.scoped` read leaves one record, refused or not:
when, which plugin, the actor and run where the context has them, the
method, the types, how many came back and whether it was allowed. It never
holds an item's id or contents. A `get` that was refused records no types.

`graph.reads` gives them newest first, a page at a time, by plugin or run,
and live. Its provider keeps the newest, up to a limit of its own, and says
whether they outlive a restart. Reading the record leaves none.

They aren't exchange events. Every [exchange](exchange.md) event has a run
and is added by the provider of `agent.run`, and a plugin's own reads may
have no run. Where a record has a run, a view can show it beside that run's
events.

## Forgotten values

Edition 15, proposed ([vault](vault.md)). The graph's tables are the
projection and are not sealed: their file is encrypted at rest as a
whole, as every store is ([vault](vault.md)). A forget retracts an item's content through
the write chain like any change, so the items need nothing more; the store
deletes for real (the store's old row versions are vacuumed). But the graph keeps its last
committed sets whole for `since` and `watch`, values and all.
`graph.forget` replaces the values named there, by set and fact index, and
a set's `reason` and `basis`, with the digest the journal holds for each.
It is given only to the provider of `history.forget`.

## Watch

`watch(filter, on)` calls `on` with every committed change set that
touches the filter, in commit order, once it is applied. With `after` it
catches up from that cursor first, so a watcher that drops can resume
without missing anything. Catching up reads the store, so it may end after
`watch` returns; sets committed meanwhile come after the ones caught up, in
commit order, each once. It returns the disposer that stops it. This is
what makes the harness view live. `on` runs in the watcher's own context,
not in that of the call that committed (edition 18, proposed).

## Who may read

Edition 18, proposed ([share](share.md)): on a map that names its owners,
`get`, `of`, `links` and `graph.all` give a caller only the items and links
shared with the actor the call is for, as if the rest weren't there. The
database enforces it.

`since` and `watch` give such a caller each change set with only the facts
on items it sees now, and leave out a set with none (`factsSeen`, a pure
function in graph.ts). An item the set removes can't be read any more, so
whether the caller saw it is told from the set itself: it is given when the
set also takes away its `part_of` a whole the caller sees, or its
`shared_with` someone the caller sees; a removed link, when both its ends
are given. A set given in part comes without its reason and its basis,
which may name what the caller doesn't see (`headerSeen`, a pure function
in graph.ts); who made it, when, and through which plugin and action stay.
A watch is for the actor the call that began it was for.

`graph.sight` is for a plugin that gives what it keeps of the map, as the
journal does: `restricted()` says whether the caller sees less than the
whole map, `visible(ids)` which of some ids it sees. With `factsSeen` and
`headerSeen` it gives each caller the same as `since`.

A caller keeps an item it no longer sees (a share taken away) until it
reads it again: a read then gives nothing for it, and a watch gives no set
that says it went. A page that follows the map reads again when an access
link changes (spec/share.md, "Agents").

## The write chain

```
action ──▶ stage ──▶ stage ──▶ … ──▶ store
           (in config-tree order of their plugins)
```

A change enters through the action plugin and nowhere else. Every stage is
the same shape, `(change, next) => Promise<Committed>`, and what it does
depends on which side of `next` it works:

- **Before `next`**, a stage checks and may refuse by throwing `Refused`.
  The schema plugin works here. Refusing is a rule saying no, not a person
  being asked: there are no holds.
- **After `next`**, a stage sees what was applied. History calls `next`
  and journals the committed set it gets back, so it never records a
  change that failed, wherever it sits in the chain.
- No stage rewrites facts. If a stage wants a different change, it refuses
  and says what would pass, and the caller sends that.
- Stages chain in the config-tree order of their plugins, the first
  outermost. There are no ranks: to reorder, move the entry.
- A stage is added with `stage(fn)` as the calling plugin's, and goes when
  the plugin unloads.

The store applies the set atomically: all facts or none. A retraction whose
value isn't the field's current value fails the whole set with
`graph.conflict`.

## Who may commit

`graph.commit` is a capability like the others, so who holds it is the
orchestrator's choice, not a convention: it is given to the action plugin
alone, and every other change reaches the graph through `action.invoke`.
There is no sandbox, so a plugin that reached past its context could still
write; that breaks the contract the same way ignoring its types would.
