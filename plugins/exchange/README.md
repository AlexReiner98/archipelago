# exchange

Provides `exchange.append`, `exchange.read`, `exchange.watch` and
`exchange.person` (edition 17) ([spec](../../spec/exchange.md)).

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
  `runs` (per run: its begins merged, when it started, ended and was last
  heard from, its last seq, its person, and `n` of its latest event, which
  orders `runs`), and `forgotten`, the runs forgotten. **Memory holds nothing of the record**: every page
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
  `fromFile(path, key, sql, vault)` ([move.ts](move.ts)). A line sealed per
  run (`$s`, from a journal of edition 17) is kept as it is; its begins
  open with the map's vault keys, which the migration gives as `vault`.
- Watchers hear events appended through this server. A second server
  serving the same map has its own: hearing each other's needs a
  notification from the database (LISTEN and NOTIFY), which the store
  module will carry.
- **Runs are kept for 90 days** after their last event (`config.keepDays`,
  `KEEP_DAYS`), then dropped whole, in one transaction: on load and every
  hour. A run heard from again before its turn is kept. `keepDays: 0`
  keeps every run for good. What a run said is someone's prompts and their
  agent's tool output; the record of it shouldn't outlive its use.
- **Sealed per run** (edition 17). From the `at-rest.ts` entry, with the
  vault, each event's content (`text`, `act`, `detail`) is sealed with its
  run's own key (`vault.seal`, id `run:<run>`, field `exchange.event`)
  before its row is written, and opened as a page is read; so are the
  run's begins merged (its title, task and checkout). What routes and
  orders stays clear: the run, seq, time, place, direction, kind, node,
  plugin, the run's item and its person.
- **`exchange.forget { run }`**, an action, on a person's word only
  (`exchange.authority` otherwise); on a run with the fact `person`, only
  that person (`exchange.not_yours`). It destroys the run's key
  (`vault.forget`), so a backup of the database no longer opens what the
  run said, then drops its rows and marks it forgotten. Anything more the
  run sends is not kept, after a restart too. On a map in memory, or one
  kept in clear, there is no key: its rows go, and the database is
  scrubbed (`sql.scrub`) so no file keeps a copy. Activity's run row
  offers it ("Forget this run…", said twice).
- `exchange.person` (edition 17) is the record as one person sees it on a
  shared map: a run is theirs by its fact `person`, kept in its row, so
  `runs`, `events`, `said` and `watch` skip every other run, and a run with
  no person. `said` pages over the person's own events. The bridge serves
  it in place of `exchange.read` and `exchange.watch` when the map is
  shared.
- `exchange.append` should be given only to the agent plugin and, edition 22
  (proposed), the claude-code adapter, which records runs the relay read from
  transcripts ([exchange](../../spec/exchange.md)). Nothing here
  enforces it; narrowing it is the config tree's job.
