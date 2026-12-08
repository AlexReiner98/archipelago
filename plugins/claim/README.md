# claim

Agents working on one repository at once, in one folder, in worktrees of
it or on other machines, agree on a shared plan, and the map keeps it: who
works on what, which files each holds for it, who waited for whom and what
each built on. An agent claims the files it will change before it changes
them; a claim on a file another agent holds is refused in words, naming the
holder, what it is doing and its branch, and the agent can wait for it, then
build on the first agent's work.

```
agent A ─ do claim.take {files, intent, branch} ─▶ intent "rename greet" (doing) ─part_of─▶ plan "Shared plan: owner/repo"
agent B ─ do claim.take {files: [src/greet.js], …} ─▶ refused: "A holds src/greet.js (rename greet) on branch rename…"
agent B ─ do claim.take {…, wait_s} ─ waits ─ A drops ─▶ intent "add farewell" ─depends_on─▶ "rename greet"
                                                       └▶ "run git merge rename first"
agent C ─ recall "src/greet.js" ─▶ the intent: who holds it, on which branch
```

The map can't stop an agent's own edits: an AI client reaches it through
the four MCP tools alone, `recall`, `remember`, `forget` and `do` (#129),
and the map refuses only its own actions. So claiming is the agents' side
of the bargain, and the plan is what keeps them apart. Git still catches
what two agents both changed, at merge.

| File | Runs | What it is |
|---|---|---|
| [plan.ts](plan.ts) | both | The plan as plain data: holds, intents, plans, rounds, paths, the words an agent hears |
| [store.ts](store.ts) | server | What is not on the map, in the schema `claim` of the map's database: runs heard, claims turned away, runs waiting |
| [index.ts](index.ts) | server | The flavours `plan` and `intent`, three actions, `claim.read`. Injects `action.register`, `action.invoke`, `exchange.watch`, `graph.read`, `graph.watch`, `types.define` |
| [view.ts](view.ts) | page | The page key `claim.plan` and the view **Shared plan** (below). Injects `claim.read`, `here.*`, `slot.fill` |

## Actions

An agent finds them with `recall` ("claim files") and runs them with `do`,
which runs in its session: a claim is the session's, and a refusal comes
back as `do`'s error, in words.

| Action | Input | Does |
|---|---|---|
| `claim.take` | `files` (≤ 50, relative to the repository's top; a folder ends in `/`), `intent`, `repo?`, `branch?`, `wait_s?` (≤ 25) | Puts an intent on the plan (the session's open intent with the same words grows instead). When another live session holds any of the files: with `wait_s`, waits that long for them, queued, then claims and `depends_on` what it waited for, answering `merge: [branch]` when that was on another branch; else, or still held, refused (`claim.held`), writing nothing. Its answer says how long the files are held, and what others hold on the plan |
| `claim.drop` | `files?`, `gave_up?` | Lets go of those, or of all. An intent left with no files is done, or dropped with `gave_up`. A session the server has not heard from since it restarted still drops its own |
| `claim.release` | `run` | Marks a session's open intents done. The plugin calls it when a session ends, goes quiet or stays unheard; a session may call it for itself, and for another only when that one is not live (unheard or quiet), else `claim.not_yours` |

Only a call from a session can claim (`claim.no_run` otherwise).

`repo` names the repository as its remote does (`github.com/owner/name`; a
URL or `git@host:owner/name.git` is read the same): sessions in worktrees
and clones of one repository then share one plan. Without it a claim goes on
the session's own repository or folder when its start said one, else on the
map's own plan, which is one repository's when the relay routes that
repository to the map. `branch` is the branch the agent works on: the map
reads no folder, since a session's may be on another machine.

Waiting matters. A refusal with no way to wait turns a collision into lost
work: in the first live trial the turned-away agent reverted its half-done
rename and stopped. The refusal says how to wait, and one call waits at most
25 seconds, under a client's tool call timeout; the agent calls again while
the file is still held.

## On the map

| Type | Is | Fields |
|---|---|---|
| `plan` | a flavour of `work`, one per repository (or folder, or the map: `map:`) | `scope`: `repo:host/owner/name`, a folder, or `map:` |
| `intent` | a flavour of `work`, one per claim, `part_of` its plan | `run`, `agent`, `files`, `scope`, `branch`, `folder`, `since`, `ended`, `asked` (when it waited first), `note` |

An intent's `note` says who holds which files on which branch, so `recall`
finds it by a file's path, and `recall "type:intent is:open"` lists what is
held now. An intent is `doing` while its session holds its files, `done`
when it let go or the session ended, and `dropped` when it gave the work up.
An intent that waited for another `depends_on` it: it was built on that
one. Both flavours ship kept (`trial: false`).

The map is the truth. The holds are the open intents, followed through
`graph.watch`, so an intent closed on the map by anyone (a person's
`items.set`, an undo) lets its files go at once.

What is not on the map is in the map's database, not in the server's
memory (`config.store`: `{ dir }` or `{ url }`, the schema `claim`,
[store.ts](store.ts); none, in memory): the runs heard and when, the claims
turned away (the latest 50, and how many in all) and the sessions waiting
in `claim.take`. So two servers serving one map hold agents to one plan: a
session heard on one is live on the other, and a quiet one lets go once,
from whichever server expires it first. Each row has `item`, the item its
run took on (its `task`), for row-level security. `claim.read.plan()`
answers a promise.

Kept in the server: the open intents and plans as last read from the map
(followed by `graph.watch`), and the wake-ups of sessions waiting in
`claim.take` (a wait also looks again every 5 s, so it sees a hold let go
on another server).

## How long a hold lasts

Until the session drops it (`claim.drop`), the session ends, or the map
hears nothing from it for `quiet_min` minutes (60). Any call the session
makes to the map counts: an agent that keeps working keeps its claims. The
intent stays on the map, done or dropped, as the plan's record.

An agent should drop its claims once its change is committed: until then
there is nothing for a waiting agent on another branch to merge.

### After a restart

The sessions a server hears live in its database; the intents are on the
map. A server that starts finds intents still `doing` from sessions no
server has heard. A session that is still working is heard again at its
next call and keeps its holds. One that is not heard within `unheard_s`
(120 s, from the later of its claim and the server's start) lets go on its
own, its intents done. Until then its holds are marked `unheard`: a refusal
says so and names `claim.release {"run": …}`, which any session may call
for one that is not live, and **Held now** shows them as ◍. A session that
was not heard still drops its own claims with `claim.drop`. A release that
fails (the map did not answer) is tried again at the next expiry instead of
leaving the hold for good.

## What went with the hooks (#129)

Until 7 Dec 2026 Claude Code's hooks told the map about every tool call, and
claim used them to hold agents to the plan without being asked. The hooks
went: every client reaches a map through MCP alone, and the map sees only
the calls made to it. What depended on them went too:

- **The `file:` refusal** (node `claim/held`): a write (`Edit`, `Write`, …)
  to a file another run held was refused before it ran. The map no longer
  sees an agent's writes, so it can't refuse one. `claim.take` refuses in
  its place, before the agent edits, and only when the agent asks.
- **Holds on first write**: a file a run wrote was held for it without a
  claim. Nothing reports a write now, so only a claim holds a file.
- **Release at reply end** (node `claim/turn`): a hold lasted one turn. The
  map doesn't hear a reply end, so a hold lasts until `claim.drop`, the
  session's end or an hour's quiet.
- **The plan at session start and each prompt** (node `claim/plan`), and
  how to claim, said once when a second agent started: the plan is recalled
  now, and `claim.take`'s answer says what others hold.
- **What a run holds, at compaction** (node `claim/kept`): the map doesn't
  hear a compaction. The agent recalls its open intents.
- **The branch read from the run's folder**: the agent gives it, as
  `branch`, since its folder may be on another machine.
- **"Done" or "dropped" from what was written**: an intent let go after
  writing there was done, else dropped. The agent says `gave_up` now.

What stays the same: the plan on the map, waiting with `wait_s`, the
`depends_on` an agent that waited builds on, the merge it is told to make,
the view, and the store shared by two servers. The store's tables for holds
on first write, files written and runs told stay in its layout, unwritten,
so a store an older version wrote still opens.

## Worktrees

Two agents in two worktrees of one repository, each on its own branch,
never see each other's edits: they collide at merge, as a text conflict or
as code that merges cleanly and breaks. Claims are kept per repository
(`repo`), so the second agent is turned away when it claims. When the
holder is on another branch the refusal and `claim.take` say to merge its
branch once it lets go, so the second agent builds on the first one's work
instead of beside it. An agent in a worktree should commit before it drops,
or there is nothing to merge.

Measured on 27 Nov 2026, with the hooks, with two Sonnet agents, one
renaming `greet` to `hello` and one adding a `farewell` that calls the
greeting, each in its own worktree, both branches then merged. Without the
plugin, 0 of 3 trials merged (a conflict in the app file each time, and
each farewell still called the old name). With it, 3 of 3 landed: one agent
waited, merged the other's branch and built on it. It cost more: about 80 s
instead of 40 s, and $0.39 instead of $0.29 for the pair. In one folder
there was no gain: both landed in 3 of 3 either way, since Claude Code
already refuses an edit to a file changed since it was read. It has not
been measured again with claims through `do`, where an agent that doesn't
claim isn't stopped.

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
- **✕** where a claim was turned away, with who held the file.
- A **legend** under the time line says what each mark means.
- Times are on the reader's own clock. Files held and agents waiting are
  counted in the latest round only: a past round holds nothing now.
- **What happened**: the round in words, in order: who claimed what and
  why, whose claim was turned away and who held the file, who waited for
  whom, who finished, and who got the files and built on whose work (told
  to `git merge` its branch first). A new line flashes as it comes in.
- Under it, **Held now**, file by file (● claimed, ◌ waiting, ◍ claimed by
  a session not heard since the map restarted).

The page key `claim.plan` holds the same data for any other look or query.

## Config

| Key | Default | |
|---|---|---|
| `by` | `repo` | What two sessions share: their repository (`repo` in `claim.take`, else the `remote` fact), so worktrees and clones of one repository share one plan; without one, the folder, else the map. `folder`: never the repository |
| `quiet_min` | 60 | Minutes quiet before a session's holds go |
| `unheard_s` | 120 | Seconds a session this server has not heard from (since a restart) keeps its holds |

## Files outside the repository

A claim may name a file by its absolute path, in another repository. The
claims meet by the file's absolute path (from each hold's path and its
session's folder, when the map knows it; a drive path compared in lower
case, as Windows does): a claim on it from either side is turned away.

## What it does not catch

An agent that doesn't claim: nothing stops its edits, and the plan it can
recall is all that helps it. Two agents that change the meaning of
something both use, in different files, are not stopped either. Git catches
what both changed, at merge.

Tests: [test/claim.test.ts](../../test/claim.test.ts): two agents claiming
through `do` with the memory tools, a refusal in words, intents found by
`recall`, waiting and merging across branches, the plan on the map, the
holds following the map, restarts, and two servers on one map.
