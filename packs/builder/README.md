# builder

The profile every new map starts with: the **Profile builder**. Its
nodes walk a person through their first sessions, help them make a
profile of their own, bring in proven skills and hooks with their sources,
and improve it two ways: feedback from runs, and benchmarks of two
versions. Everything it says is worded on the map, so `words.set`
rewords it.

```
first run ─▶ seed: Profile builder (on, fallback) + voices + correction node + sources
session 1 ─▶ what the map does      session 2 ─▶ what a profile is
session 3 ─▶ make your own (builder.make: used by the repo, part of the builder)
then      ─▶ research (builder.adopt, sources and evidence, a trial)
          ─▶ benchmark (builder.version, builder.bench, builder.side × 2 subagents)
any prompt ─▶ a correction (builder.correct, a trial)
misses, refusals ─▶ grow's trials        trials ─▶ keep's record: kept or retired
```

| File | Runs | What it is |
|---|---|---|
| [model.ts](model.ts) | both | The rules, pure: the seed's words and sources, the tour step, what a researched node must carry, where a node came from, how two runs compare |
| [seed.ts](seed.ts) | server | The seed as one change set |
| [store.ts](store.ts) | server | Bounded reads of the map and the exchange |
| [index.ts](index.ts) | server | Seeding, the voices, `builder.make`, `adopt`, `correct`, `state` |
| [bench.ts](bench.ts) | server | The bases `bench` and `source`, and the benchmark's actions and fact source |
| [state.ts](state.ts) | server | `builder.state`: what the view shows |
| [view.ts](view.ts) | page | The Profile builder view and the progress in `top` |

## The seed

At the first run's `begin` on a map with no profile (a fact source, so it
lands before that run's first prompt), one change set makes:

- the profile **Profile builder**: `on`, `fallback`, `starter: builder`;
- a node item per voice, in it (`in_profile`), the code-made nodes' wording
  (`tour-check`'s at `reply_end`, the rest at `prompt`);
- the node "When the person corrects you", in it, said at every prompt;
- a `source` item per starting source, `about` it (below).

Before that run, nothing is seeded: Field keeps its empty state and the
[connect](../connect/README.md) card. A map that has a profile is left as
it is; `builder.seed` seeds it by hand, once. `history.undo` takes the seed
back. Config `seed: false` turns it off.

## The voices

Code-made nodes (`builder/<name>`) whose words are their node items in the
builder, so only runs in the builder (or a profile part of it) hear them.
Each speaks at a session's first prompt, beside the person's words: said
at `session_start`, the agent set them aside. A subagent is no new session
and hears none. The words are drafts, for the owner to reword.

| Voice | Says when |
|---|---|
| `tour-1`, `tour-2`, `tour-3` | One step per session, in order (`tourStep`): what the map does, what a profile is, an offer to make one. Over once the person has a profile |
| `research` | Their profile has no researched node: how to look, from the starting sources (`{sources}`), and `builder.adopt` |
| `bench` | It has a researched node and trials, and no bench yet: how to run one |
| `tour-check` | At `reply_end`, once per run: a tour step was said and the reply names no profile. It refuses with the code `ask` (as grow asks, so the verdict counts no miss), naming the step, and the agent adds it. The check reads only the turn's last message (all a hook is given), so the tour asks for each step at the end of the turn, where it can be seen. Without it, the agent often answered the person and set the step aside |

## Actions

| Action | Input | Does |
|---|---|---|
| `builder.seed` | | The seed, when the map has no builder |
| `builder.make` | `title?`, `about?` | A profile for the calling run's repository (`uses` from its repo item, else `match: cwd:`), `on`, `made_by` the run, `part_of` the builder |
| `builder.adopt` | `title`, `kind` (skill, hook, rule, instruction), `at`, `words`, `prevents`, `sources [{url, title}]`, `evidence [{claim, url}]`, `profile?` | Refused without a source and a claim of evidence, each with a web address, or a place outside the spec. A trial node (`from: research`, `misses` = `prevents`) in the run's own profile |
| `builder.correct` | `said`, `place` (exact), `words` | A trial node (`from: correction`, `misses` = the person's words) in the run's own profile |
| `builder.version` | `profile`, `title?` | Version B: the same nodes and parts, `version_of`, nothing uses it |
| `builder.bench` | `task`, `check?`, `a`, `b` | A `bench` item, `about` both |
| `builder.side` | `bench`, `side` | The next subagent the calling run starts runs that side |
| `builder.ran` | `bench`, `side`, `run` | Records the run placed (the fact source calls it) |
| `builder.result` | `bench` | Each run measured, and compared; written once both ended |
| `builder.state` | | What the view shows. Writes nothing |

A trial from research or a correction is judged as a miss's is: the
[keep](../keep/README.md) pack keeps or retires it by its record, its
`misses` saying which failures it is about. No one approves it.

## Benchmarks ([bench.ts](bench.ts))

The same task under two versions, each in a subagent of the person's
session (decided 22 Nov 2026), one at a time. `builder.side` queues a side
on the calling run; the fact source `bench` places the next run whose
`parent` it is: `profiles` the side, `profiles_drop` every profile but the
side and what it is part of. When both runs have ended, `builder.result`
measures each from its events (`measure`): the check command's last call
(passed, failed, not run), failed calls, refusals, tool calls, seconds,
nodes said and held back. `compare` decides on the check first, then fewer
failed calls, refusals and calls, then time, which counts as even within
`even_seconds` (config, 0.2) of the longer. Nodes said and held back only
describe.

## Where research starts

`source` items (decided 22 Nov 2026: general coding only), each read on 22
Nov 2026: Claude Code's hooks guide and reference, skills and best
practices; Anthropic's Agent Skills repository and its engineering post on
skills; TypeScript's `strict` and typescript-eslint; Ruff, mypy and pytest.
They are map items: edit them, supersede them, add more.

## The view ([view.ts](view.ts))

**Profile builder** (`builder/view`, center): one `builder.state` read,
again on a change to the map or a run (at most once a second), handed to
each fill of the slot `builder.section` (`{ state, open }`), so any pack
can add a section. Its own five:

| Section | Shows |
|---|---|
| First moments | Seven steps, ✓ or ○: connected, told what the map does, told what a profile is, a profile of your own, a proven skill or hook, improved from a run, benchmarked |
| Your profiles | Each of the person's profiles and versions, each node with its mark (○ trial, ● kept, ⊘ retired), where it came from, its places, and for a researched one what it prevents, its sources and evidence, linked |
| Improving | Every trial and every node decided by its record, newest first: from a miss, a refusal, a correction or research, its places, and under it its standing (the keep pack's: held, failed, quiet, and how far from kept or retired) and what the person said or what it prevents |
| Benchmarks | Each bench: its task and check, A and B side by side, the better value marked, each run a click into the Sensory interface |
| Where research starts | The sources, by domain |

A node opens in the Sensory interface (`here.node`), a run likewise
(`here.run`). In `top`, "profile 3/7" shows how far the first moments are,
until all are done; a click opens the view.

Injects `graph.read`, `graph.watch`, `types.define`, `agent.node`,
`agent.facts`, `exchange.read`, `exchange.watch`, `action.register`,
`action.invoke`, `profile.read` (server); `action.invoke`, `graph.watch`,
`exchange.watch`, `here.set`, `slot.declare`, `slot.fill`, `slot.read`
(page). Tested in `test/builder.test.ts`.
