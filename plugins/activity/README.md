# activity

What agents are doing and what they changed, newest first, with an undo
on each change set. Page side. Two fills over one store:

| Fill | Region | Shows |
|---|---|---|
| Activity (`activity/view`) | `center` | Each run with the change sets it made; changes made outside a run, grouped by who made them |
| Status | `bottom` | Only what is so and matters: the agents working while there are any, that the page lost the server while it has, and the newest change, which opens Activity (where each change is undone) |

Marks: ● a live run (begun or heard from in the last 15 minutes), ◌ open
but quiet (not ended, nothing heard: a session left open or one that
stopped without saying so), ○ ended, ◇ changes outside a run. A change
set: ● it stands, ↶ it undoes another, ⊖ undone (and by which set).
Under it, each item it touched: + made, − removed, ~ fields set, with
their new values (∅ cleared).

- Runs come from `exchange.read` (50), change sets from the journal's
  `history.list` (100 a page, "Show older changes" for the next). Both follow
  live: `exchange.watch` for runs, `graph.watch` for changes. Titles of the
  items touched are read by id through `graph.read`.
- "Changes since" on a change set opens the Then view ([history](../history/README.md))
  from just before it: what changed on the map since, item by item. It sets
  the page key `history.from` and the view; without the history view
  loaded, nothing opens.
- Undo runs `history.undo` through `action.invoke`, on the person's
  authority; on an undo the link says Redo. A refusal shows under the
  set, such as `graph.conflict` when a later change moved the same field.
- "Forget this run…" on a run's row runs `exchange.forget`
  ([exchange](../exchange/README.md)) on the person's authority, after a
  second "Forget it" under words saying what goes (what was said and done
  in the run, here and in every backup), what stays (what it changed on
  the map, with its undo), and that it can't be undone. A refusal shows
  beside the link: another person's run, or a map that can't forget runs.
  People write nothing else here.
- Built from the shared parts (`sdk/ui.ts`): a `Page`, a `Filter` of
  "Changed the map" (runs that changed something, and live ones) and "All
  runs", and each run a `Row` saying Live, Quiet or Ended in words.
- Open at first: the newest group, every live run, and the run picked
  (`openAtFirst`). Each other is its one row until a click opens it, so
  the page opens on what is happening now.
- It meets the harness through `here.run`: a run picked here is the run the
  harness shows, and "Open its run" opens it there. The harness shows what was
  said and done in a run; this shows what it changed. The harness is the
  learning loop's, a plugin folder of its own: without it, a run has no
  such button, and picking one only sets `here.run`. An item opens on the
  Map (`here.item`).
- The connection is the bridge client's own key `bridge.link`
  ([bridge](../bridge/README.md)).

The grouping and lines are pure ([model.ts](model.ts)), tested in
`test/activity.test.ts`. Injects `slot.fill`, `here.*`, `exchange.read`,
`exchange.watch`, `graph.read`, `graph.watch`, `action.invoke`,
`bridge.link`. Unloading it removes both fills and its styles.
