# exchange

Provides `exchange.append`, `exchange.read` and `exchange.watch`
([spec](../../spec/exchange.md)).

- Events are numbered per run as they are appended, and streamed at once
  to every watcher whose filter matches.
- Runs come from their `begin` event, with `ended` from an `end` that
  came after the last `begin` (a run that begins again is open again).
- `runs` is newest first by the run's last event, so a long run that is
  acting now comes before a short one that began later and stopped.
- The record is in the schema `exchange` of the map's Postgres database
  (`config.store`: `{ dir }` or `{ url }`,
  [runtime/store.ts](../../runtime/store.ts); none, in memory), so it
  outlives a restart. Two tables, by numbered migrations: `events` (one
  row per event, its body as JSON, numbered `n` in the order kept) and
  `runs` (per run: its summary, its last seq, and `n` of its latest event,
  which orders `runs`). **Memory holds nothing of the record**: every page
  is read from the database.
- An append is one transaction: it holds its run's row, so appends to one
  run from two servers serving one map are numbered in turn, with no gaps.
- Each row has `item`, the item the run took on (its `task`), for
  row-level security to key on; null for a run with no task.
- Cursors: `runs` and `said` page by the number of the event they end on,
  `events` by the last seq given (as before: the seq is the index).
- The old journal (`config.journal`, JSON lines) is refused with words.
  `importJournal(file, store, codec?)` ([journal.ts](journal.ts)) moves one
  into an empty record, streamed, 500 events a transaction; sealed lines
  open with `recordCodec` and the key the map's vault kept for
  `exchange.jsonl`. `npm run vault -- migrate` runs it through
  `fromFile(path, key, sql)` ([move.ts](move.ts)).
- Watchers hear events appended through this server. A second server
  serving the same map has its own: hearing each other's needs a
  notification from the database (LISTEN and NOTIFY), which the store
  module will carry.
- `exchange.append` should be given only to the agent plugin. Nothing here
  enforces it; narrowing it is the config tree's job.
