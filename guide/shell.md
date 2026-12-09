# The map from a shell

An agent with one tool, bash, can still use the map: five commands, each
one call to the map's own tools. Nothing else in its harness changes, and
no hook or MCP server is needed. [scripts/ask.ts](../scripts/ask.ts) is the
whole of it.

## The commands

```
archipelago q [words] [is:open type:<t> in:<id> near:<id>] [--limit n] [--walk in|out|both --steps n]
archipelago get <id> [id ...]
archipelago tell "<what you concluded>" [--about id,id] [--replaces id]
archipelago act <action> ['{json input}'] [--reason "why"]
archipelago since
```

- `q` is the map's find line, bounded (30 items, at most 200), one line an item.
- `get` gives items whole: their fields, note and links.
- `tell` keeps a conclusion: a record about the items it names.
- `act` runs any declared action. Without input it says what the action
  takes. A write is one change set, and `archipelago act history.undo
  '{"change":"<id>"}'` takes it back.
- `since` is what others changed since you last asked, one line a change
  set. The first time, the latest twenty.

Writes go through actions, never to the map's files: the journal is the
truth, and a write made past it could not be undone.

## Which map, and whose run

- The map is `--map <name>`, else `ARCHIPELAGO_MAP`, else the current one
  (`npm run map -- use <name>`).
- Each command is part of one run: the MCP session the map opens for a
  client without hooks, kept in `<home>/cli/<map>.<key>.json`. The key is
  `ARCHIPELAGO_SESSION`, so two agents with different keys are two runs,
  and each one's `since` leaves out its own changes.
- The actor is `ARCHIPELAGO_AGENT` (default `shell`). The Activity view
  shows its change sets, under that name.
- What the map's nodes say comes after each answer, as it would to any
  agent. `ARCHIPELAGO_QUIET=1` leaves it out: the agent then only pulls.

## A trial: does the map help?

[scripts/trial.ts](../scripts/trial.ts) asks the question the map has open,
"Do the map's words help a frontier model, or only cost it?", the cheap
way. It replays a repository's commits as tasks to a Freehand-like Claude
Code: headless, Bash its only tool, a short prompt of its own, and no hooks,
MCP or skills of the person's. It runs on the subscription, so a trial costs
no API money. Each commit's own tests, hidden from the agent, grade it.

```
npm run map -- up --map trial-b1 --empty
node scripts/trial.ts trial.json --arm a
node scripts/trial.ts trial.json --arm b --map trial-b1
```

- Arm `a` is the agent alone. Arm `b` adds one paragraph: its long-term
  memory is the map, reached with `archipelago`. The map starts empty and
  the agent fills it as the commits go by, in order. It runs quiet, so the
  map pushes nothing: whether its words help is a separate test.
- Each task appends a line to a JSONL file: pass, cost, turns, time, tokens,
  bash calls and how many reached the map.
- Tasks can be written for the trial instead of replayed: a `base` commit,
  and `tasks`, each a prompt and the hidden test files that grade it. A
  pair where the second task needs what the first one found out is the
  quickest test of memory: compare the second task across the two arms.
- The trial's file names the repository, its commits (oldest first), a regex for
  test files, and the test command. Its header comment has every field.
- Never `live`: arm `b` refuses it. Arm `a` is given an empty home, so it
  reaches no map even with `archipelago` on its PATH.
