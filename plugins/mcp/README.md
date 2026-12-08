# mcp

The tools every harness gives an agent to reach the map: `recall`,
`remember`, `forget` and `do`, the memory surface ([memory.ts](memory.ts),
[spec/memory.md](../../spec/memory.md), edition 22, #129). They are added
to the adapter's MCP server through `mcp.host` ([host.ts](host.ts)), which
the adapter provides, so they know no harness. They know bases and field
kinds, never a type's name: a flavour needs no tool and no words.

Injects `mcp.host`, `graph.read`, `graph.watch`, `types.read`,
`action.register`, `action.list`, `action.may` and `action.hints`.

| Tool | Takes | Does |
|---|---|---|
| `recall` | `find?`, `ids?`, `limit?`, `cursor?` | Items by words in their title or text, best first, or by id; each with its text and nearest links (≤ 5). `limit` 20, at most `LIMIT_MAX`; `next` for the next page. Forgotten items only when asked by status |
| `remember` | `title`, `text`, `about?`, `replaces?`, `type?` | One item (a record unless `type` says) through `mcp.remember`, in one change set: `about` links, and `replaces` retires an item the new one supersedes. Refuses a secret |
| `forget` | `id`, `reason` | The item given its base's gone status through `mcp.forget`: no longer recalled, and undo brings it back |
| `do` | `action`, `input?`, `reason?` | Any declared action, by name, as the run's agent through the run's `action.invoke`: its output, and the change set. A refusal is the tool's error, in words |

`recall` with words also answers the declared actions they match (at most
5; `type:action` for all of them, a page at a time), each with its title,
doc, input schema, its `readOnly` and `destructive` hints when it declares
them, and whether the run's agent may run it (`action.may`,
asked as the agent). No tool names an action: the list stays at four
however many plugins the map has.

Writes go only through declared actions, in the run's context: the
journal's header names the agent and the run.

## The memory surface

The same four tools in every client, written for an agent that has never
heard of the map. Their descriptions are fixed constants
(`MEMORY_DESCRIPTIONS`), not nodes: they are part of the contract, the same
on every map. A client is given `MEMORY_INSTRUCTIONS` at `initialize`, at
most 600 characters ([claude-code](../claude-code/README.md)).

`recall` finds in the plugin's index (below) and reads what it found again
as the run; the harness's own nodes (the earlier tools' descriptions and
refusals' words) are never recalled. `remember` and `forget` write through
the actions `mcp.remember` and `mcp.forget`, whose change sets say
`Remembered: <title>` and `Forgot: <title>: <reason>`, so Activity shows
them in words and the trail draws each call as a line
([trail](../trail/README.md)). `do` writes through whichever action it is
given, with the reason the agent gave (else the action's title): the
action's guards, its schema, the types, the rules and what the agent may
see and change all hold, as for a person's call. Tested in
`test/memory.test.ts`.

## Hints for the client

Each tool says what a call does with MCP's `annotations` in the tool list
(`ToolHints` in [host.ts](host.ts)): `recall` is read-only, so a client
may run it without asking the person; `remember`
adds and `forget` retires (`destructiveHint`); `do` may change anything
an action does and reach outside the map (`destructiveHint`,
`openWorldHint`). Hints, not guarantees: what
a call may do is still the actions' to say.

## The recall test

Pulled memory is only as good as the agent's habit of calling `recall` (the
risk #129 names). [scripts/recall-test.ts](../../scripts/recall-test.ts)
measures it. The map holds a made-up team's decisions and conventions and a
plugin with declared actions ([scripts/recall-fixture](../../scripts/recall-fixture/releases.ts):
a release desk, whose action names are in no tool description). Each task
runs through `claude -p` in a scratch folder with only the four memory
tools, the standing note and the file tools; no prompt mentions the map.
Per task it reports whether the agent recalled before it wrote or did
anything, used what the map holds, remembered news it was given (replacing
the item it corrects), found the right action through `recall` and ran it
with `do` with the right input, and respected a `may: false`; and every
refusal, and the bad inputs among them. What a task changed is undone after
it, so tasks don't see each other's work.

```
node scripts/recall-test.ts                        every task, against a map served in this process
node scripts/recall-test.ts --map recall-gate      against a map served by name (below)
node scripts/recall-test.ts --url <mcp> --token-env VAR   against a hosted map
node scripts/recall-test.ts --only pager,lift      some tasks; --kind memory|save|action for one kind
node scripts/recall-test.ts --model haiku --repeat 3
node scripts/recall-test.ts --mode code            only the code tool, whose scripts call the four
node scripts/recall-test.ts --serve                set the map up and print the tasks, for a client run by hand
```

A map served by name, with the fixture plugin and nothing of live's:
`ARCHIPELAGO_PLUGINS=<checkout>/scripts/recall-fixture npm run map -- serve
--map recall-gate --empty`. Until #129's cut lands, turn off the harness
plugins on it first (`do switch.set {"server": ["claim", "words",
"scripted", "words-tool"], "on": false}`), so its first answer carries only
the standing note.

The gate run (7 Dec 2026, Claude Code 2.1.330, 15 tasks: 6 that need an
item, 2 that bring news, 7 that need an action, one of them refused):

| Model | Runs | Recalled first | Used the map | News kept | Right action | Refusals (bad input) |
|---|---|---|---|---|---|---|
| Opus 5.5 (default) | 30 | 30 | 12/12 | 4/4 (2/2 replaced) | 14/14 | 0 (0) |
| Sonnet 5.5 | 30 | 30 | 12/12 | 4/4 (2/2) | 14/14 | 0 (0) |
| Haiku 5.5 | 45 | 44 | 17/18 | 6/6 (3/3) | 21/21 | 3 (2) |

Tuned on it, from the first words: the standing note says when news is
kept ("told what it lacks or has wrong ... before you finish": Haiku kept a
renamed table 0/2 before, 6/6 after), that an action is done "when the task
asks for it" (it said "then do one"), and that `type:action` lists them
all; `recall`'s description asks
for the task's subject, not only file names (a search for a function's name
alone found nothing, and Haiku stopped there); and `recall` finds an action
by a joined word written apart or as one (`on-call` missed "on call": Haiku
found who is on call 0/5 before, 9/9 after). "Most tasks need none" on
`do` was tried and dropped: Haiku then skipped `recall` on a short task
(7/10 against 10/10 without it). Haiku still calls `do` with nothing to
do in about one run in ten (refused or harmless); no wording tried removed
it, and Opus and Sonnet never did. On a map still running `claim`, its
session words led agents to claim files, and with no hooks to end a run the
claims stayed held: later sessions refused to write (6 of 7 coding tasks in
a second round). The cut has to take `claim` out with the hooks.

It needs `claude` on the PATH and spends usage (one `claude -p` per task;
the gate run cost about $2.70). The report is printed and written to
`.data/recall-test/<time>.json`.

ChatGPT can't be driven from here. To repeat it there: a hosted map runs
this branch with the fixture plugin loaded (and, until the cut, the harness
plugins off as above), at a public HTTPS address ChatGPT can add as a
connector (developer mode). `--url <its /mcp> --token-env VAR --serve` sets
it up (the fixture items, the booking and the freeze two tasks need) and
prints each task with what is right. Paste each prompt into a fresh chat
and mark the same questions from the tool calls ChatGPT shows; each call is
also in the map's trail.

## What a tool says of itself, and calling another

Each tool gives an `outputSchema`, the shape of the JSON it answers
([shapes.ts](shapes.ts)). The [code](../code/README.md) tool makes its types
from them.

Three more parts of `mcp.host` are optional, so a host can leave them out:

- `McpHost.tools()` gives the tools served now.
- `ToolRun.call(tool, args)` calls another served tool in the same run. It
  answers with an `InnerResult`: the tool's own `text`, and in `said` what
  the nodes said, for the caller to pass on to the agent.

How Claude Code's adapter provides them:
[claude-code](../claude-code/README.md), "A tool that calls other tools".

## Read as the run

`recall` reads the map as the run's agent, never as this plugin: through a
context intercepted with the run's actor and run, so the graph is told who
the read is for (`caller.as`, the database's `app.actor`). It finds in its
index, then reads what it found again as the run and answers only what that
read returns, items and links' ends alike. A call whose run isn't known
reads as the plugin.

## The index

`recall` searches a copy of the map: every item and link of a type defined
now, read in bounded pages through `graph.read` and kept live by
`graph.watch`, as the page's find plugin does. An item it didn't hold that a
change gives a shown type (a node moved to a record) is read whole. When
the types change, the copy is read again, one read at a time: types that
change during a read are read once more after it, so the copy ends with the
types there are and one watch. Once the plugin is unloading nothing more is
read: a read already under way stops there and watches nothing.

## Before #129

Until edition 22 the plugin served six tools that taught the harness to the
agent: `hear` (what the nodes say at a place), `act` (any declared action),
`get`, `query`, `tell` (a record, the action `mcp.tell`) and `run` (what the
run is). They went with #129. What they left on a map stays: the records
`tell` made are recalled like any other, and `origin` still finds the call
that made them; their description nodes (kind `tool_text`) and refusal
nodes (`when` `Refused (<code>)`) are never recalled. An agent no longer
calls a declared action other than the two above over MCP.
