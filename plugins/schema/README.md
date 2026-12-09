# schema

A check stage on the graph's write chain ([spec](../../spec/graph.md)).
Before calling `next`, it checks each change set against the types defined
now (`types.read`, [spec](../../spec/types.md)). A set that doesn't fit is
refused whole and **quarantined**: kept with what was wrong, in the
schema `schema` of the map's Postgres database (`config.store`: `{ dir }` or
`{ url }`, [runtime/store.ts](../../runtime/store.ts)), or in memory
without one. It is neither dropped nor applied on its own.

**An undo always applies** (#177). A set made by `history.undo` alone
(its header's `action` is `history.undo` and `undoes` is set) is the
inverse of one that applied: it puts back what the map held, even what the
types defined now no longer allow, such as a field a flavour has dropped
since its old values were cleared. Anything applied can be undone. An undo
inside another action's change is checked whole, as any change is, since
that action may write facts of its own. The old
`config.db` (a SQLite file) is refused with words: the map moves with
`npm run vault -- migrate`. Encryption at rest is the database's.

Its tables (`quarantine.ts`, numbered migrations): `quarantine` (a row per
held set, with `item`, the first item it touches, and `items`, all of
them, for row-level security to key on), `record` and `known` (per type;
their `item` is null). Releasing or dropping a set settles it in one
transaction, only while it is held, so two servers acting on one set at
once can't both win.

An old `schema.sqlite` moves in with `fromSqlite(old, sql)`
([move.ts](move.ts)), which `npm run vault -- migrate` runs: held sets keep
their numbers.

| Action | Does |
|---|---|
| `schema.quarantined` `{ state?, limit?, after? }` | Held sets newest first, with header, facts and problems; writes nothing |
| `schema.release` `{ quarantine }` | Sends a held set again as the releaser's change; marked released once applied |
| `schema.drop` `{ quarantine }` | Stops holding it, with the call's reason; the record stays |
| `schema.check` `{ facts }` | Would these facts fit? Writes and holds nothing |
| `schema.record` `{ type? }` | Each type's record: items made of it, held sets it caused, when last, and whether it is a trial flavour; writes nothing |
| `schema.untyped` `{ type?, limit?, after? }` | Types items on the graph have that no plugin defines now, with the plugin that last defined each and how many items hold it; with `type`, a page of its items; writes nothing |

The record is what the learning loop keeps a trial flavour by, or makes it
dormant by (decision "How do types grow without creeping?"). A type counts
as made when an item is new or given that type. A held set counts once
against each type it had a misfitting item of. Refusals made inside an
action before it writes (such as `items.*` checks) never reach the chain,
so they aren't counted. The plugin names no type: statuses and fields come
from the base, through `types.read`.

What it checks (check.ts):

- An item made, or given a new type, is checked whole. On an item already
  there, only the fields the set asserts are, so what was written before a
  type was defined isn't refused for being touched.
- A field the type doesn't have: `schema.field_unknown`. A value not of the
  field's kind: `schema.field_kind`. A `status` not among its base's:
  `schema.status`. A field never names an item (types edition 28): a
  link's end naming nothing is `schema.link_end`.
  Any type has `forgotten` (edition 15), `true` or absent: what
  `history.forget` marks ([vault](../../spec/vault.md)).
- A link needs `from` and `to` naming items that exist, of the bases the
  kind of link allows: `schema.link_end`. A link given a new type is checked
  with the ends it already had, read from the graph like any other. An item that isn't a link has
  neither: `schema.not_a_link`. Fields but no type: `schema.type_missing`.
- A link of a kind held acyclic (`types.acyclic`, edition 11) that would
  close a loop with the graph's links of that kind and the set's own:
  `schema.cycle`, naming the loop (cycle.ts). The walk follows only what
  the set's links lead to; past 10,000 items it stops and the set is
  refused as `schema.cycle_unchecked` rather than let through.
- A type nobody defines passes unchecked, unless `config.strict`
  (`schema.type_unknown`). The harness plugins write such types today.

The refusal is `schema.quarantined`, with the held id and every problem. A
release that still doesn't fit is refused with `schema.misfit` and stays
held; nothing new is held for it. Order in the tree: after the plugins that
define types and before history, so history journals only what applied.
Without a `types.read` provider the plugin is inactive and nothing is checked.

Injects `graph.stage`, `graph.read`, `types.read`, `types.acyclic` and `action.register`.
Node only.

## Left without a type

Turning a plugin off takes back its types, never the items made of them:
they stay on the graph as they were, and come back into every view when a
plugin defines the type again. While it is gone, views drawn from the
types (`find.index` and what reads it) leave them out, so the plugin says
what is left. It remembers each type it sees defined and by whom (the
`known` table, beside the record), and `schema.untyped` lists the names it
knows or has seen items made of that no plugin defines now, each counted
by `graph.of` up to 5000 (past that, `more`). One a plugin took back names
that plugin and its base (`link` for a kind of link); one never defined,
such as a harness's own, names none. The Plugins view's switch shows it
([plugins/switch](../switch/README.md)). A type defined while the plugin
was not running (a fresh in-memory store) is only known once it is seen.
