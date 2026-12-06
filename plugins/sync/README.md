# sync

Two maps synced, both ways: each gets what the other changed since they
last synced. For one person's maps on two machines, or a local map and a
hosted one: context iterated on one reaches the other.

```
npm run map -- sync <map|url> [--map name] [--dry] [--keep theirs] [--token t]
```

Syncs map `live` (or `--map`) with another map served here by name, or a
server's bridge by url (a map that names itself nothing is called by that
url), its token in `--token` or `ARCHIPELAGO_SYNC_TOKEN`
(`Authorization: Bearer`). `--dry` says what would go and writes nothing.

The command sends the requests, and the server's sync plugin sends none. So
the command says what it sends, when no map is named, and no plugin
declares it ([spec/effect.md](../../spec/effect.md)). Undo takes back the
changes a sync made on a map, but not what the other server has read, or
sync's own cursors and pairs.

## The log is what syncs

The log is the truth (decided 27 Nov 2026, [history](../history/README.md)),
so a map sends its log: the change sets in its journal after the cursor the
other map last had (`history.since`), never the graph's last thousand. A
log with a hole (folded, or lost) is refused. A first sync reads a log
from the map's first change, or, where its journal began late, from the
checkpoint history keeps of the whole map (`history.state`) and the sets
after it; a log with neither is refused, and `history.verify` says which.

```
sync.status on both ──▶ each map's log since the other last had it
  first run ──▶ join: both logs replayed to items and made one
  after     ──▶ plugins' new items paired or copied; everyone else's sets
                with ids swapped through the pairs ──▶ plan (merge.ts)
──▶ writes applied on the other map (sync.apply) ──▶ sync.mark: cursors, pairs, report
```

([run.ts](run.ts)) Each copy is a change set of its own on the map that
took it: its actor is `agent:sync/<the other map's id>`, its authority the
first set's, its reason `From <map>: <the first reason>`. So the journal
keeps it, the Activity view shows it, and `history.undo` takes it back. An
undo is a change like any other, so it syncs too. Those copies are left out
when the map sends its log back. Where the other map's schema refuses a set
(`schema.quarantined`), the held set is dropped, the rest is sent again as
one set without the items the refusal named, and each of those alone, so
only what doesn't fit is held there; the report names each.

### Sealed maps, and forgets

A map at rest gives its log opened, and the other seals what it takes with
its own keys as its journal records it: keys never travel
([vault](../../spec/vault.md), "Sync and export"). A value whose key was
forgotten comes as its digest and writes nothing; a reason forgotten goes
as "(its reason is forgotten)". A `history.forget` set isn't sent as
facts: after the run's writes, the other map runs `history.forget` for
the item it pairs with, on the first set's authority, as
`agent:sync/<map>` (the report's `forgotten`). The forgotten item takes
none of the run's changes from either side, whatever their time, and an
item forgotten on the map a write goes to takes none either. The first
run copies nothing of a forgotten item, and forgets the one the other map
holds by the same id.

## The first run: a join

Two maps that grew apart hold the same things under different ids (a
context filter made on each, a tool's words). The first run replays both
logs to items and makes them one ([merge.ts](merge.ts) `join`):

- An item with the same id on both is one item.
- Else items are paired by type and title, and a link by its type and its
  ends once they are paired, where one item on each map has that name. A
  name more than one item has on a map is left unpaired (`ambiguous`), and
  each is copied.
- Where a pair differs, the kept map's fields go to the other: the map it
  is run from, unless `--keep theirs`.
- What one map alone has is copied to the other, its id kept.

Pairs are kept on both maps, per peer (`sync.pairs`). Every later run swaps
ids through them, in a set's items and in its values (a link's ends).

## A map's plugins do their own work

A set made by a map's own plugin (`plugin:<id>`: a seed, a tool's words, a
voice, a plugin's upkeep) isn't copied: the other map runs its own plugins.
What such a set makes is paired with the other map's item of the same type
and title, or copied where it has none. A person's or an agent's change to
that item later syncs like any other, onto the other map's own.

## When both changed it

After the join, the later change wins, **field by field**, by commit time:

- Two fields of one item changed on different maps: both stay.
- One field changed on both: the later value is written on both. The
  earlier is in the journal of the map that had it, so an undo brings it
  back. The run names each one: the item, the field, both values and which
  stayed.
- An item taken away on one map and changed on the other: if the change
  is later, the item comes back whole, as the map that kept it has it; if
  the removal is later, it goes on both.
- A copy retracts what the map holds now, not what the sender saw, so it
  never fails with `graph.conflict`. A field already so writes nothing,
  and a set left with nothing to write is skipped.

There are no holds: every change applies, and any change to a map can be
undone. What a sync does besides that can't be (above).

## Two items merged into one

A merge (`items.merge`, plugins/items) takes `drop` away and re-points
its links to `keep`. Without more, a peer's later edit to drop would
bring it back whole (above). So each map keeps, beside its pairs, the
items merged away on it and where each went (`sync.merged`):

- A run finds the merges in a map's log (sets made by `items.merge`:
  drop is the item taken away, keep the item whose type the set says
  again) and adds them to what that map's store holds.
- A set of one map that changes an item the other merged away is
  written onto keep: its facts and the ids in its values (a link's ends)
  swapped, the way pairs swap. A peer taking drop away too is left out:
  keep stays. The set goes back to its own map too, onto that map's keep,
  so both hold the change. The report says how many (`merged.sets`).
- At the end each map keeps every merge either knew, in its own ids, so a
  third map that got the merge as a copy (not an `items.merge` set) is
  still redirected the next time.
- An undo of the merge brings drop back: a set that gives a merged item
  its type again ends that merge on both maps, and a drop that is on its
  map again is never redirected.

The pairs that name drop are kept as they are: the merge itself, and its
undo, still travel through them.

A merge on one map before the first sync is that map's alone: the join
pairs and copies what each map holds then.
Commit times come from each map's own clock.

## Actions

| Action | Does |
|---|---|
| `sync.status` `{}` | This map's sync id and name, and each peer: its cursor, when they last synced, and that run's report. Writes nothing |
| `sync.apply` `{ writes }` | Makes `{ id, field, value? }`, `{ id, whole: fields }` and `{ id, remove: true }` true here, as one change set |
| `sync.pairs` `{ peer, after?, limit? }` | Ids paired with a peer's, `[this map's, the peer's]`, a page at a time. Writes nothing |
| `sync.merged` `{ after?, limit? }` | Items merged away on this map, `[drop, keep]`, a page at a time. Writes nothing |
| `sync.mark` `{ peer, name, cursor?, report?, pairs?, merged?, unmerged?, only? }` | Keeps how far a peer has had this map's log, the run's report, new pairs and merges, and merges undone (at most 500 a call; `only`: those alone). Writes nothing to the map |

The map's id, the cursors, the pairs and the merges are in the schema
`sync` of the map's Postgres database (`config.store`: `{ dir }` or
`{ url }`, [runtime/store.ts](../../runtime/store.ts); none, in memory), not
in the graph: they are about syncing, not the map's content, and would sync
themselves otherwise. The old `config.db` (a SQLite file) is refused with
words; a map moves with `npm run vault -- migrate`. Each row that is about
an item (a pair, a merge) has it in `item`, for row-level security; a peer's
`item` is null. Two servers opening one map at once keep one id: the first
written. Encryption at rest is the database's.
An old `sync.sqlite` moves in with `fromSqlite(old, sql)` ([move.ts](move.ts)),
which `npm run vault -- migrate` runs: the map keeps its sync id.

## On the page

[view.ts](view.ts): a fact at the end of the top bar, "Synced with hosted ·
4 min ago", ticked, or with its conflicts counted and marked bad, for the map
last synced with; opened, every peer with its last
run's sets in and out and each field both maps changed, with the value
kept. Nothing on a map that never synced.

Injects `graph.read` and `action.register` (server), `action.invoke` and
`slot.fill` (page). Tested in `test/sync.test.ts`, and between maps at rest in `test/sync-sealed.test.ts`.
