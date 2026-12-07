# graph

The graph: items and links in the schema `graph` of the map's Postgres
database (`config.store`: `{ dir }`, a folder Postgres runs in, or
`{ url }`, a server), opened through
[runtime/store.ts](../../runtime/store.ts), or in memory without one.
Encryption at rest is the database's own, the vault's to key (issue #99);
the tables inside stay plaintext, as the spec has them. Provides
`graph.read`, `graph.all`, `graph.watch`, `graph.stage`, `graph.commit` and
`graph.forget`
([spec](../../spec/graph.md)).

- `store.ts` keeps each item's fields as one JSON object, with its type and
  link ends indexed. Pages run in the order items were made, and no read
  returns more than `LIMIT_MAX`.
- Commits go one at a time down the stages, in config-tree order, to the
  store. The store applies a set whole, in one transaction, numbered by
  taking the next `seq` from a row that holds until it commits, so writers
  in other processes are numbered in turn with no gaps. It refuses a set
  with `graph.conflict` (a `+` on a field holding another value, or a `-` of
  a value it doesn't hold).
- The last `config.keep` (1000) committed sets are kept in the database, so
  `since` and watchers resuming `after` a cursor work across restarts, and
  change set ids go on from where they were. Journalling them is history's.
- `graph.forget` (edition 15), given to `history` alone: a forget's
  values in those kept sets become the digests the journal names, by set
  and fact index, and a set's `reason` and `authority.basis`; the table is
  vacuumed after, so no old row version keeps what was overwritten
  ([vault](../../spec/vault.md), Forget).
- `interchange.ts` writes a store out as change sets (JSON Lines of `+`
  facts) and reads them back in: the way a graph moves between stores.
  `node scripts/graph.ts` runs it by hand (export, import, from-json for the
  old JSON file, counts), given a map's Postgres folder or url. An export
  is in clear by design, and says so: the copy written is outside the
  map, out of any forget's reach ([vault](../../spec/vault.md), "Sync and export").
- A watcher resuming `after` a cursor is caught up by reading the store,
  which ends after `watch` returns; sets committed meanwhile follow, in
  order, each once.
- **Sight** (issue #99): `graph.db`, this plugin's own key, given to
  `share` alone, hands it the graph's schema and a guard. While the guard
  is up, every read through `graph.read` and `graph.all` is for its caller:
  it runs as the guard's role with `app.actor` set to who the call is for
  (`caller.as`), so the policies share put on the items table decide what it
  sees. A change set's transaction sets `app.actor` to its actor too.
  `since` and `watch` give such a caller only the facts on what it sees
  (sight.ts, spec `factsSeen`), a set given in part without its reason (spec
  `headerSeen`); a watch filters each set in order, as the
  actor that began it. `graph.sight` (edition 18) says whether a caller is
  restricted and which ids it sees, for the journal.
- A watcher hears in its own context (`from.enter`), not in the context of
  the call that committed: what it reads then is its own, not that
  caller's.
- No schema and no history here: those are their own plugins, joining the
  chain as stages ([history](../history/README.md)).
- `renamed.ts` reads what was written before spec edition 11, when a
  plugin was called a pack: a logged or exported change set's header
  `pack`, an exchange event's `pack`, an actor `pack:<id>` and an item's
  `packs` field all read as `plugin`, `plugin:<id>` and `plugins`. Nothing
  on disk is rewritten; the history journal and the exchange read through
  it too.
