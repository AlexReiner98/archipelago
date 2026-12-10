# activity

What agents are doing and what they changed, newest first, with an undo
on each change set. Page side. Two fills over one store:

| Fill | Region | Shows |
|---|---|---|
| History (`activity/view`), under Settings | `center` | Each run with the change sets it made; changes made outside a run, grouped by who made them |
| Status | `bottom` | Only what is so and matters: the agents working while there are any, that the page lost the server while it has, and the newest change, which opens History (where each change is undone) |

In words (guide/ui.md, "Don't show how it's built"): a change is its
reason, its time and who made it (`who`: the map's owner is "You", an
agent "An agent (…)"), never its action's name or id; fields in words
(`fieldWords`), times as dates and an ordinary `status` left out
(`valueWords`, `worthSaying`). Its one main action is **Undo the last
change**, the newest that stands (`lastToUndo`), beside what it was;
with none, "Nothing to undo". An undo's reason is "Undo: " and the
reason of what it undid.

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
- Undo runs `history.undo` through `action.invoke`, on the person's
  authority; on an undo the link says Redo. A refusal shows under the
  set, such as `graph.conflict` when a later change moved the same field.
- "Forget what it was told…" on a run's row runs `exchange.forget`
  ([exchange](../exchange/README.md)) on the person's authority, after a
  second "Forget it" under words saying what goes (what was said and done
  in the run, here and in every backup), what stays (what it changed on
  the map, with its undo), and that it can't be undone. A refusal shows
  beside the link: another person's run, or a map that can't forget runs.
  People write nothing else here.
- Built from the shared parts (`sdk/ui.ts`): a `Page`, a `Filter` of
  "Changes" (runs that changed something, and live ones) and "With agents
  that changed nothing", and each run a `Row` saying Live, Quiet or Ended
  in words.
- Open at first: the newest group, every live run, and the run picked
  (`openAtFirst`). Each other is its one row until a click opens it, so
  the page opens on what is happening now.
- It meets the harness through `here.run`: a run picked here is the run the
  harness shows, and "See what it was told" opens it there. The harness shows what was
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
