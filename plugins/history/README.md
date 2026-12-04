# history

The journal. A record stage on the graph's write chain
([spec](../../spec/graph.md)): it calls `next`, then writes the committed
change set in full (actor, authority, plugin, action, reason, run, and its
facts as `[op, id, field, value]`) with its inverse, so it never records a
change that failed. Kept in SQLite (`config.db`), or in memory without one.

## Sealed (edition 15)

The server loads [at-rest.ts](at-rest.ts): the same plugin, injecting
`vault.store`, `vault.seal`, `vault.forget`, `vault.forgotten`,
`types.read` and `graph.forget` too
([vault](../vault/README.md), [spec](../../spec/vault.md)). Its journal is
then encrypted at rest as a whole, and its content sealed per item
([seal.ts](seal.ts)), layout 2; a journal of one layout never opens as the
other.

- **Sealed after `next`.** An assertion of a sealable field (`sealable`:
  `title`, `note`, every field of kind text, number, date or json, and
  every field not declared, by the item's type in `types.read` now) is
  sealed fresh with its item's key. `type`, `from`, `to` and fields of
  kind id, choice or boolean stay clear. A header's `reason` and
  `authority.basis` are sealed with the set's own key (its id).
- **A retraction carries its assertion's bytes.** The journal keeps each
  sealed field's sealed form now (the table `sealed`, a projection of the
  log, rebuilt by replay when missing), and a retraction is written with it,
  never sealed again. `inverse()` stays a function of the facts, and replay
  pairs them by equal form (or a digest), with no key.
- **Checkpoints** keep the form the log holds for each field, and seal fresh
  only a field it holds none for (a log begun late); one is ended only once
  the journal holds the seq it was read at.
- **Reads open.** `history.list`, `since`, `get`, `at`, `diff`, `state` and
  `snapshots` give values opened for the reader: a forgotten one (or one
  that won't open) reads as its digest, `{ "$h" }`. `diff` compares the
  opened values, so a value sealed again unchanged (an undo and its redo)
  is no change.
- **`history.verify`** opens what the log makes (one unwrap per key, cached)
  and compares it with the tables: a forgotten value counts as the field
  removed; one that won't open is a difference marked `broken`, counted in
  `broken`; `sealed: true` says the journal is.
- **Undo** opens the inverse before it writes it: refused with
  `vault.forgotten` where a value's key is gone, `vault.broken` where one
  won't open.

### A journal kept in clear

A journal of layout 1 (written before edition 15) in a store the vault
encrypts, once `npm run vault -- migrate` has moved it, is sealed in place
on its first load ([upgrade.ts](upgrade.ts)): every sealable value of every
entry, snapshot and checkpoint in log order, each retraction given the form
of the value it removes, each header's reason and basis; one transaction,
committed only when the sealed log replays and opens to what the log in
clear made, else rolled back and the plugin not loaded. Then vacuumed, its
write-ahead log truncated. In a map still kept in clear, nothing is sealed.

## Forget (edition 15)

`history.forget { item, sets? }` ([forget.ts](forget.ts)) is the one change
that can't be undone, and only on a person's word (`authority.of`
`"human"`, else `vault.authority`). In order:

1. **Its set**, down the write chain: every field of the item, and of each
   link with it at either end, that the log holds sealed is retracted, and
   `forgotten: true` asserted. Ids, type, clear fields (a status, a
   link's ends) and the links stay. The sets the person chose are kept in
   the journal's `forgetting` table first.
2. **The keys**, in the record stage once the set is in the journal:
   `vault.forget` the item's, its links' and the chosen sets'.
3. **Digests**: every value sealed under those keys becomes its digest in
   place (`Journal.digest`): entries' facts and inverses, the chosen sets'
   `reason` and `authority.basis`, checkpoints, snapshots, and the
   `sealed` index; then the graph's kept copies of those sets
   (`graph.forget`, given the journal's digest of each value). The store
   overwrites for real (`secure_delete`) and truncates its write-ahead log.

On load, a forget a crash left half done is finished: a pending row whose
item is marked (else the row goes: its set never committed), a forget set
in the log whose item's key isn't tombstoned, and a tombstoned key whose
values aren't digested yet (the `digested` table says which are).

After it, before any set commits (a stage before `next`): one that
asserts a sealed field of a forgotten item or link, or touches `forgotten`
other than through a forget, is refused with `vault.forgotten`, naming
the items and fields. Undo of a set whose inverse holds a forgotten value
is refused the same way, the forget's own set included; an undo of clear
fields alone still applies. Reads give digests; replay and verify pass.

`history.forgetting { item, limit?, after? }` says first what would go and
what stays, and `mentions`: the sets whose reason or basis names the item
(its id, or its title of three characters or more, case aside), newest
first, `limit` sets read a call. Only those the person picks go with it.
The item page's Forget control ([forget-view.ts](forget-view.ts), in
`item.actions`) shows both, warns that copies outside the map are out of
reach, and asks for the title typed again.

Not covered: a set the journal has folded into a snapshot but the graph
still keeps (only when `keep` is below the graph's), whose plaintext the
journal can't digest for it; and a forget syncing to a peer (step 4, a
TODO in forget.ts where it hooks in).

| Action | Does |
|---|---|
| `history.undo` `{ change }` | Writes the inverse of a committed set as a new one, marked `undoes` |
| `history.list` `{ item?, run?, limit?, after? }` | Entries newest first; `item` narrows to the sets touching one item (its fields, or a link to or from it), else `run` to one run's. Writes nothing |
| `history.since` `{ after?, limit? }` | Entries oldest first, after a seq: the log as it was written, a page at a time, with `begins`, the first seq the journal holds. Writes nothing |
| `history.checkpoint` `{}` | Keeps the whole map at the seq it reads it at (`graph.all`, a page at a time, each page written as it is read, so memory holds one page; read again if a change lands meanwhile): from then on the log is the checkpoint and every entry after it. Writes nothing to the map |
| `history.state` `{ after?, limit? }` | The latest checkpoint's items, `{ id, fields }` by id, a page at a time, with its `seq`. Writes nothing |
| `history.verify` `{}` | Replays the log (snapshots, then entries) into items and compares each with the graph's tables, read by id: `complete` (the log begins at the first change and holds the last), `differ` and up to 20 `examples`. Writes nothing |
| `history.at` `{ at?, ids?, limit?, after? }` | The map as it was at a point: the log replayed to it, items `{ id, fields }` (by `ids`, with `missing`, else every item by id, a page at a time). Writes nothing |
| `history.diff` `{ from, to?, limit?, after? }` | The map at `from` against the map at `to` (default now), by item id, a page at a time: each item made, changed or gone, each field before and after, and the sets between that touched it (at most 10), with `sets` and `total`. Writes nothing |
| `history.get` `{ change }` | One entry; writes nothing |
| `history.snapshots` `{ limit?, after? }` | What older entries folded into; writes nothing |
| `history.forget` `{ item, sets? }` | Forgets an item's content, its links' and the chosen sets' reasons, for good; a person's word only. At rest only |
| `history.forgetting` `{ item, limit?, after? }` | What a forget would take and leave, and the sets whose reason names the item. Writes nothing. At rest only |

- `history.undo` is the action name the spec reserves. The action plugin sets
  the new set's `header.undoes`. Undo goes down the chain like any change:
  if a field it touches has moved since, the graph refuses it with
  `graph.conflict` (undo the later change first). Undoing an undo redoes,
  and the original stands again. A set already undone is refused with
  `history.undone`.
- **The log is the truth** (decided 27 Nov 2026). The journal keeps every
  change set, and the graph's tables are its projection: replayed in order
  from nothing, the log makes every item. `history.verify` checks that it
  does. A map whose journal began after its first change (`begins` above 1)
  has a log that doesn't reach back; `verify` says so, and a first sync
  refuses it ([sync](../sync/README.md)).
- Sets committed before the stage was on the chain (other plugins' first
  writes as the map starts, or while history was off) are recorded when it
  loads, from the graph's recent sets (`graph.since`, the last thousand):
  the log misses none the graph still has.
- **A log begun late gets a checkpoint.** On load, after taking in what the
  graph still has, a journal whose entries don't reach back to the first
  change (or that has a hole: the graph no longer holds what came after its
  last set) keeps a checkpoint of the whole map at the seq now. The log is
  then that checkpoint and every set after it, entries and the folds of
  them: `history.verify` replays from it, and a first sync reads it
  ([sync](../sync/README.md)). The entries before it stay, for the record
  and undo. A fold never crosses the checkpoint (the entries up to it fold
  apart from those after), since a net change can't say what a field held
  before the fold; one an older journal made across it is laid over the
  checkpoint as the map at the fold's end, the best its net change can say.
- **A point in the log** (`history.at`, `history.diff`): a seq; `c<seq>`,
  the map as that set left it; an ISO time or date, the last set committed
  at or before it (a bare date is its first instant, UTC); or `now`. The
  log can't say what came before it begins or its checkpoint
  (`history.before`), nor tell apart the sets inside a fold
  (`history.compacted`): a point there is refused. A diff runs over the
  map at both points, so a field set and set back in between is no change,
  and an undo and what it undid cancel out. These are transaction time,
  what the map held then; when something was true in the world is a field
  on the item (a record's `as_of`).
- Nothing folds unless `keep` is set. Then, once more than `keep + fold`
  entries are kept, the oldest `fold` fold into one snapshot: the seqs it
  covers, its actors, plugins and actions, and its net facts. The log still
  rebuilds the items, but a folded set can't be undone alone
  (`history.compacted`), and a map synced from a cursor inside a fold can't
  be sent what it folded.

Injects `graph.stage`, `graph.read`, `graph.all` (edition 12) and `action.register`. Node only.

## The Then view

Page side, [view.ts](view.ts): the view "Then" asks `history.diff` from a
point (a change set, a time, or a quick pick: an hour ago, today, a week
ago) to now or another point, and draws each item that differs: + made,
~ changed, − gone, each field from its value then to its value after, and
the sets between that touched it. ▸ shows the item whole at both points
(`history.at`). The point it compares from is the page key `history.from`,
so another view opens it at a change: Activity's "since" on a change set
opens it from just before that set.

**By change** shows the same stretch of the log as its change sets
(`history.since`, 100 a page), oldest first. Each has its action, reason,
time and, where it was undone, by which set. Under it are its steps in
order: made, set (from → to), gone, linked and unlinked, each item by its
title. Past 20 steps, a click shows the rest. Clicking a set's id, here or
on an item's row, shows that set alone. How the view shows is the page key
`history.by`, `item` (the default) or `change`, so another view can open
it either way.

The steps are read from a set's facts alone (`steps` in then.ts), so every
set reads this way: a batch ([items](../items/README.md)), one edit or an
undo. A step ends where the facts turn to another item, or take back a
value the step itself gave. So the steps shown can differ from a batch's
own: two sets of different fields of one item in a row read as one, an
item made with `part_of` reads as two (the item, then its link), and a
step that changed nothing isn't there. Titles are what the map held at
the later point, else what the sets say.

Its words and steps are pure in [then.ts](then.ts), tested in
`test/history.test.ts`, `test/items-batch.test.ts` and, for a journal kept in clear, `test/migrate.test.ts`. Injects
`slot.fill`, `here.*` and `action.invoke`; it only reads.

## The Today tile

Page side, [tile.ts](tile.ts), its own entry `history-tile`: a tile on the
[grid](../grid/README.md). How many change sets were made since midnight
and how many items they touched (`history.diff` from today, one row), and
the last few sets, newest first, each its actor and reason
(`history.since`, only today's). A taller tile lists more. A click opens
Then from today. It reads again a second after the map changes
(`graph.watch`). Injects `action.invoke`, `graph.watch`, `here.set` and
`slot.fill`; it only reads.
