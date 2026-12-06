# exchange

Provides `exchange.append`, `exchange.read` and `exchange.watch`
([spec](../../spec/exchange.md)).

- Events are numbered per run as they are appended, and streamed at once
  to every watcher whose filter matches.
- Runs come from their `begin` event, with `ended` from an `end` that
  came after the last `begin` (a run that begins again is open again).
- `runs` is newest first by the run's last event, so a long run that is
  acting now comes before a short one that began later and stopped.
- With `config.journal` set to a file (Node only), every event is appended
  to it as a JSON line and read back on load, so the record outlives a
  restart. Without it, the record is in memory (`Log`). From the
  `at-rest.ts` entry, which the server loads, each line is a sealed record
  instead, `{ "$n", "$c" }`: the event's JSON under AES-256-GCM with the key
  `vault.store` gives for `exchange.jsonl` ([vault](../vault/README.md)). A
  line in clear in such a journal is refused (moving one is step 4).
- **With a journal, memory holds an index, never an event** (`FileLog`):
  where each event's line is and its seq, each run's and node's event
  numbers, and each run's summary (its begins merged, its end, its last
  time). A page of `events` or `said` is read back from the file, a line
  at a time; so is the file on load. A journal of 182,000 events (321 MB)
  is 6 MB of heap; holding the events, without the acts' bodies, was 64 MB,
  growing with every run.
- **Runs are kept for 90 days** after their last event (`config.keepDays`,
  `KEEP_DAYS`), then dropped whole: on load and every hour. With a journal
  the file is written again beside itself without their lines, then moved
  over it (`prune`), in the same queue as the writes and the reads, so
  nothing is read or written halfway. An event appended meanwhile is
  written after it. A run heard from again before its turn is kept.
  `keepDays: 0` keeps every run for good. What a run said is someone's
  prompts and their agent's tool output; the record of it shouldn't
  outlive its use.
- **Sealed per run** (edition 17). From the `at-rest.ts` entry, with the
  vault, each event's content (`text`, `act`, `detail`) is sealed with its
  run's own key (`vault.seal`, id `run:<run>`, field `exchange.event`)
  before the line is written, and opened as a page is read; a line from
  before is read as it is. On load the sealed begins are opened a page at
  a time to make each run's summary. An event is numbered and summarised at
  once, and sealed, written and indexed in the queue, so a read never sees
  a line that isn't written.
- **`exchange.forget { run }`**, an action, on a person's word only
  (`exchange.authority` otherwise); on a run with the fact `person`, only
  that person (`exchange.not_yours`). It destroys the run's key
  (`vault.forget`), so a backup of the journal no longer opens what the
  run said, then writes the journal again without its lines, as a prune
  does. Anything more the run sends is not kept, after a restart too (the
  vault refuses to seal under a forgotten key). On a map in memory, or one
  kept in clear, there is no key: the run's events still go. Activity's
  run row offers it ("Forget this run…", said twice).
- `exchange.person` (edition 17) is the record as one person sees it on a
  shared map: a run is theirs by its fact `person`, read from its summary
  when it is asked for, so `runs`, `events`, `said` and `watch` skip every
  other run, and a run with no person. `said` pages over the person's own
  events (each event's run is in the index). The bridge serves it in place
  of `exchange.read` and `exchange.watch` when the map is shared.
- `exchange.append` should be given only to the agent plugin. Nothing here
  enforces it; narrowing it is the config tree's job.
