# graph

The graph: items and links in one SQLite database (`config.db`, opened
through [runtime/sqlite.ts](../../runtime/sqlite.ts)), or in memory without
one. Its `at-rest.ts` entry, which the server loads, keeps the database
encrypted with the key `vault.store` gives it ([vault](../vault/README.md));
the tables inside stay plaintext, as the spec has them. Provides
`graph.read`, `graph.all`, `graph.watch`, `graph.stage`, `graph.commit` and
`graph.forget`
([spec](../../spec/graph.md)).

- `store.ts` keeps each item's fields as one JSON object, with its type and
  link ends indexed. Pages run in the order items were made, and no read
  returns more than `LIMIT_MAX`.
- Commits go one at a time down the stages, in config-tree order, to the
  store. The store applies a set whole, in one transaction, or refuses it
  with `graph.conflict` (a `+` on a field holding another value, or a `-` of
  a value it doesn't hold).
- The last `config.keep` (1000) committed sets are kept in the database, so
  `since` and watchers resuming `after` a cursor work across restarts, and
  change set ids go on from where they were. Journalling them is history's.
- `graph.forget` (edition 15), given to `history` alone: a forget's
  values in those kept sets become the digests the journal names, by set
  and fact index, and a set's `reason` and `authority.basis`; the store
  overwrites for real and truncates its write-ahead log
  ([vault](../../spec/vault.md), Forget).
- `interchange.ts` writes a store out as change sets (JSON Lines of `+`
  facts) and reads them back in: the way a graph moves between stores.
  `node scripts/graph.ts` runs it by hand (export, import, from-json for the
  old JSON file, counts). An export is in clear by design, and says so: a
  store encrypted at rest opens with its map's key (`--keys`, else the
  keys folder), and the copy written is outside the map, out of any
  forget's reach ([vault](../../spec/vault.md), "Sync and export").
- No schema and no history here: those are their own plugins, joining the
  chain as stages ([history](../history/README.md)).
- `renamed.ts` reads what was written before spec edition 11, when a
  plugin was called a pack: a logged or exported change set's header
  `pack`, an exchange event's `pack`, an actor `pack:<id>` and an item's
  `packs` field all read as `plugin`, `plugin:<id>` and `plugins`. Nothing
  on disk is rewritten; the history journal and the exchange read through
  it too.
