# claim

Agents working on one repository at once, in one folder or in worktrees of
it, agree on a shared plan, and the map keeps it and holds them to it: who
works on what, which files each holds for it, who waited for whom and what
each built on. Without it, two agents that both change one file find out
at merge time, or never; with it, the second is turned away at its first
write, told who holds the file and why, and waits for it, then builds on the
first agent's work.

```
agent A ─ claim.take {files, intent} ─▶ intent "rename greet" (doing) ─part_of─▶ plan "Shared plan: owner/repo"
agent B ─ Edit src/greet.js ─▶ file: ── held by A? ─▶ refused, naming A, its intent and its branch
agent B ─ claim.take {…, wait_s} ─ waits ─ A ends ─▶ intent "add farewell" ─depends_on─▶ "rename greet"
                                                     └▶ "run git merge rename first"
```

| File | Runs | What it is |
|---|---|---|
| [plan.ts](plan.ts) | both | The plan as plain data: holds, intents, plans, rounds, paths, the words an agent hears |
| [store.ts](store.ts) | server | What is not on the map, in the schema `claim` of the map's database: runs heard, holds on first write, files written, runs told, writes turned away, runs waiting |
| [index.ts](index.ts) | server | The flavours `plan` and `intent`, two nodes, three actions, `claim.read`. Injects `agent.node`, `action.register`, `action.invoke`, `exchange.watch`, `graph.read`, `graph.watch`, `types.define` |
| [view.ts](view.ts) | page | The page key `claim.plan` and the view **Shared plan** (below). Injects `claim.read`, `here.*`, `slot.fill` |

## On the map

| Type | Is | Fields |
|---|---|---|
| `plan` | a flavour of `work`, one per repository (or folder) | `scope`: `repo:host/owner/name`, or the folder |
| `intent` | a flavour of `work`, one per claim, `part_of` its plan | `run`, `agent`, `files`, `scope`, `branch`, `folder`, `since`, `ended`, `asked` (when it waited first) |

An intent is `doing` while its run holds its files, `done` when the run's
turn ended (or the run, or it let go after writing there), and `dropped`
when it let go without writing. An intent that waited for another `depends_on` it: it was built on
that one. Both flavours ship kept (`trial: false`).

The map is the truth. The holds the nodes check are the open intents,
followed through `graph.watch`, so an intent closed on the map by anyone
(a person's `items.set`, an undo) lets its files go at once. A hold taken on
a file's first write is not a claim: it stays off the map and goes with its
run.

What is not on the map is in the map's database, not in the server's
memory (`config.store`: `{ dir }` or `{ url }`, the schema `claim`,
[store.ts](store.ts); none, in memory): the runs heard and when, holds on
first write, the files each run wrote, the runs told how to claim, the
writes turned away (the latest 50, and how many in all) and the runs
waiting in `claim.take`. So two servers serving one map hold agents to one
plan: a run heard on one is live on the other, a file held on first write
there is refused here, and a quiet run lets go once, from whichever server
expires it first. Each row has `item`, the item its run took on (its
`task`), for row-level security. A restart no longer forgets the runs it
heard: a run is live until it is quiet for `quiet_min`, whichever server
heard it. `claim.read.plan()` answers a promise.

Kept in the server: the open intents and plans as last read from the map
(followed by `graph.watch`), each run's git branch (read once from its
folder), and the wake-ups of runs waiting in `claim.take` (a wait also
looks again every 5 s, so it sees a hold let go on another server).

## Nodes

| Node | At | Does |
|---|---|---|
| `claim/plan` | `session_start`, `prompt` | When another agent is live on the same repository: how to claim (once), and what the others hold, with their branches. Alone, it says nothing |
| `claim/turn` | `reply_end` | Says nothing: as a run's reply ends, it lets go of what it holds, its intents done |
| `claim/kept` | `compact` | As the run's context is about to be compacted: its open intents with their files, and the files it wrote this turn, for the summary to keep (`keptWords`). Holding nothing, it says nothing |
| `claim/held` | `file:**` | A write (`Edit`, `Write`, `MultiEdit`, `NotebookEdit`) to a file another live run holds is refused (`claim.held`), naming the holder and its intent, and its branch to merge when it works in another checkout. A read of one is told. A write to a file nobody holds holds it for the writer. A run that started first hears how to claim here, once, when a second agent starts beside it |

A refusal is a miss like any other on the exchange: the sensory interface
shows it on the run that was turned away.

## Actions

| Action | Input | Does |
|---|---|---|
| `claim.take` | `files` (≤ 50; a folder ends in `/`), `intent`, `wait_s?` (≤ 25) | Puts an intent on the plan (the run's open intent with the same words grows instead). When another run holds any of the files: with `wait_s`, waits that long for them, queued, then claims and `depends_on` what it waited for, answering `merge: [branch]` when that was in another checkout; else, or still held, refused, writing nothing |
| `claim.drop` | `files?` | Lets go of those, or of all; an intent left with no files is done or dropped. A run the server has not heard from since it restarted still drops its own |
| `claim.release` | `run` | Marks a run's open intents done. The plugin calls it when a run's reply ends, or the run ends, goes quiet or stays unheard; a run may call it for itself, and for another run only when that one is not live (unheard or quiet), else `claim.not_yours` |

They are declared actions; only a call from a run can claim. An agent
calls them through the MCP `do` tool, as it called them through `act`
until that went (#129): `do` runs in the run, so a claim is the run's, and
`recall` with "claim files" finds them. The words a claim says point at
`do claim.take`.

Waiting matters. A refusal with no way to wait turns a collision into lost
work: in the first live trial the turned-away agent reverted its half-done
rename and stopped. The refusal says how to wait, and one call waits at most
25 seconds, under a harness's tool call timeout; the agent calls again while
the file is still held.

## Worktrees

Two agents in two worktrees of one repository, each on its own branch,
never see each other's edits: they collide at merge, as a text conflict or
as code that merges cleanly and breaks. Holds are kept per repository (the
`remote` fact), so the second agent is still turned away at its first
write. Each run's branch is its `branch` fact, when its run's start gives one
(else the plugin reads the folder, where it can; since the hooks went,
#129, nothing sends it from another machine). When the holder works in another checkout the refusal and `claim.take` say to merge
its branch once it lets go, so the second agent builds on the first one's
work instead of beside it. An agent in a worktree should commit when it is
done, or there is nothing to merge.

Measured on 27 Nov 2026 with two Sonnet agents, one renaming `greet` to
`hello` and one adding a `farewell` that calls the greeting, each in its own
worktree, both branches then merged. Without the plugin, 0 of 3 trials
merged (a conflict in the app file each time, and each farewell still
called the old name). With it, 3 of 3 landed: one agent waited, merged the
other's branch and built on it. It cost more: about 80 s instead of 40 s,
and $0.39 instead of $0.29 for the pair. In one folder there was no gain:
both landed in 3 of 3 either way, since Claude Code already refuses an
edit to a file changed since it was read.

## The view: Shared plan

A fill in center, so a view of its own in the list. One plan at a time (a
tab per repository when there are more), and one round of it: a stretch
when agents worked on it together, its intents overlapping or less than two
minutes apart (a tab per round, the latest first).

- **Lanes on a time line**, one per agent, in its run colour, named by its
  branch (its words under it); a filled dot while it is live. A click opens the run in the
  Sensory interface.
- **An intent is a bar** from its claim to its end: solid while held, faint
  once done, dashed and struck through when dropped. Its files are under
  its words; a click opens its item.
- **A wait** pulses in its lane until it is let in, and stays as a dotted
  lead-in to the intent it became.
- **Built on**: a dashed curve from the end of the intent a wait was for to
  the start of the one built on it.
- **✕** where a write was turned away, with who held the file.
- A **legend** under the time line says what each mark means.
- Times are on the reader's own clock. Files held and agents waiting are
  counted in the latest round only: a past round holds nothing now.
- **What happened**: the round in words, in order: who claimed what and
  why, which write was turned away and who held it, who waited for whom,
  who finished, and who got the files and built on whose work (told to
  `git merge` its branch first). A new line flashes as it comes in.
- Under it, **Held now**, file by file (● claimed, ○ held on its first
  write, ◌ waiting, ◍ claimed by a run not heard since the map restarted).

The page key `claim.plan` holds the same data for any other look or query.

A replay ([replay](https://github.com/AlexReiner98/archipelago-loop/blob/main/replay/README.md)) plays a past run again to judge a
trial node: it is not an agent working now, so the nodes leave it alone.

## How long a hold lasts

A turn: it goes when the run's reply ends (`reply_end`), when the run ends
or has been quiet for `quiet_min` minutes (15, as a session counts as live),
or when the run drops it. The intent stays on the map, done or dropped, as
the plan's record, and a next turn claims again.

### After a restart

The runs a server hears live in its memory; the intents are on the map. A
server that restarts finds intents still `doing` from runs it has not heard
yet. A run that is still working is heard again at its next step (a
prompt, a tool call on a file, a reply's end) and keeps its holds. One that
is not heard within `unheard_s` (120 s, from the later of its claim and the
server's start) lets go on its own, its intents done. Until then its holds
are marked `unheard`: the plan an agent hears and a refusal say so and name
`claim.release {"run": …}`, which any run may call for a run that is not
live, and **Held now** shows them as ◍. A run that was not heard still drops
its own claims with `claim.drop`. A release that fails (the map did not
answer) is tried again at the next expiry instead of leaving the hold for
good.

A turn, not a session: a session in the desktop app stays open for hours,
and a hold for its life would turn every other agent on the repository away
from each file it ever wrote, and leave a waiting agent waiting for a
session to close. A turn is when an agent is changing files. Across
worktrees one gap stays: a holder that has not committed by the end of its
turn leaves nothing for the waiting agent to merge, no worse than without
claims.

## Config

| Key | Default | |
|---|---|---|
| `by` | `repo` | What two runs share: their repository (the `remote` fact), so worktrees and clones of one repository share one plan; a run with no remote shares its folder. `folder`: only the folder |
| `quiet_min` | 15 | Minutes quiet before a run's holds go |
| `unheard_s` | 120 | Seconds a run this server has not heard from (since a restart) keeps its holds |

## Files outside the repository

A run may claim a file outside its own folder, in another repository. It is
held in the run's own plan by its absolute path, and a run working in that
other repository names it by a relative one in a plan of its own. The two
meet by the file's absolute path (from each hold's path and its run's
folder; a drive path compared in lower case, as Windows does): a write to it
from either side is turned away, and the other side hears the hold in its
plan.

## What it does not catch

A file written by a shell command (`Bash`) reaches no `file:` place, so it
is neither held nor turned away. Two agents that change the meaning of
something both use, in different files, are not stopped; the plan they both
hear is what helps there.

Tests: [test/claim.test.ts](../../test/claim.test.ts): the same two agents
played with the plugin and without it, the plan on the map, two real
worktrees, and the holds following the map.
