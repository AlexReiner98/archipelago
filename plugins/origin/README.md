# origin

Where an item came from: the change that first made it, who made it, and,
when an agent remembered it (`remember`, or `tell` on an older map), the
run and the call. It says where a claim
was made, **not what it's based on or whether it's true**.

It keeps nothing and writes nothing: each answer is read again from the
journal and the exchange. Turning the plugin off loses nothing.

| File | Side | What it is |
|---|---|---|
| [index.ts](index.ts) | server | The action `origin.of` |
| [view.ts](view.ts) | page | "Origin" on the item page, in its slot `item.more` |
| [find.ts](find.ts) | | Finds the change and the call. Pure |
| [words.ts](words.ts) | page | What the page says of each answer. Pure |

The server side injects `action.register`, `exchange.read` and
`graph.read`, and calls the action `history.list`. The page side injects
`find.index`, `here.read`, `here.set`, `slot.fill` and `action.invoke`.

## `origin.of` `{ item }`

| `state` | Means |
|---|---|
| `call` | Told in a run (`run`), and its call was found (`call`: its seq among all the events of the run, its place and its time) |
| `run` | Told in a run, but its call wasn't found. `read` says how many of the run's events were read, and whether that was all of them |
| `copied` | It came from another map or a file (`sync.apply`, `interchange.import`). The copy's change set doesn't name the first run, so none is given, even if its words mention one |
| `other` | Made another way: `made.action` says how, and `run` the run, if any |
| `unknown` | `why`: `journal_limit` (too many changes have touched it), `journal_missing` (the journal doesn't hold what made it), `no_journal` (nothing provides `history.list`) |

- **`made`** is the change that first made the item: its id, time, action
  and actor. A new type isn't a making, and neither is an undo that put the
  item back.
- **`edited`** says its title, note or value is now other than it was made
  with: the call told the first wording, not this one. A new status isn't
  an edit, and an edit that was undone doesn't count.

## How the call is found

1. **The journal names the run.** A run is never found by its calls: a
   replay's run holds copies of them, and a copy isn't another telling.
2. **The call's result must name both the item and the change.** A
   change's id is only a map's own, so neither is enough alone. It must be
   a `remember` that worked, or, from before #129, a `tell` or `mcp.tell`
   through `act`. The result is read as
   an adapter keeps it, text or blocks of text, up to the first blank line.

## Limits

- **Bounded:** it reads at most 1000 of the change sets that touch the item
  (`JOURNAL_MAX`, or `config.journalMax`) and the first 10,000 events of
  the run (`EVENTS_MAX`, or `config.eventsMax`), a page at a time, and says
  when it stops early.
- **No words:** it answers with ids, times, places and who, never a reason,
  a basis, or the words of a prompt, a reply or a call. An actor's id is
  given as the journal has it. The search runs on the server, so events
  never go to the page for it.
- **Copies:** sync doesn't carry a change's run or who made it, so a synced
  item's origin stops at the copy.

## On the page

Origin starts folded for each item, and is read only when opened. "show
run" puts the run in focus (`here.run`) and opens the Landscape, where
[trail](../trail/README.md) draws it. A trail holds a run's latest 400
events, so an earlier call may not be drawn.

Tests: [test/origin.test.ts](../../test/origin.test.ts).
