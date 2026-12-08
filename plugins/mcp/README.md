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
measures it: it serves a small fixture map (a made-up team's decisions and
conventions) with only the memory tools and the standing note, runs a
handful of tasks that need what it holds through `claude -p` in a scratch
folder, and reports per task whether the agent recalled unprompted, used
what it found, and remembered what it should.

```
node scripts/recall-test.ts                  every task, one run each
node scripts/recall-test.ts --only deploy    one task
node scripts/recall-test.ts --model sonnet   another model
node scripts/recall-test.ts --mode code      only the code tool, whose scripts call the three
```

The first run (7 Dec 2026, Claude Code 2.1, its default model, about
$0.38 in all): 6 of 6 tasks recalled before writing anything, 5 of 6 wrote
what the map holds, and the one task that brought news remembered it,
replacing the old item; none remembered without news. The miss (python) was
read by a check that also failed `uv pip install`; the check is fixed, and
the report now keeps what each task wrote.

In code mode, the same day (`--mode code`, about $0.44): 6 of 6 recalled
before writing, inside the first script, 6 of 6 wrote what the map holds,
and the news was remembered once, by a script, replacing the old item. On
the way the agent tried a direct `remember`, which that mode doesn't offer
and the client refused; such a call isn't counted now. One run each, on one
model: the two modes did as well as each other on these tasks.

It needs `claude` on the PATH and spends usage (one `claude -p` per task).
The report is printed and written to `.data/recall-test/<time>.json`.

ChatGPT can't be driven from here. To repeat it there: serve the fixture
map where ChatGPT can reach it (the script with `--serve` keeps
it up and prints its MCP address; a hosted map needs it behind a public
HTTPS address, as a connector), add that address as a connector in a new
chat with developer mode on, paste each task's prompt as printed by
`--serve` into a fresh chat, and mark the same three questions by reading
the tool calls ChatGPT shows. Each call is also in the map's trail.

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
