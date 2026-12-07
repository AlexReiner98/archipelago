# mcp

The tools every harness gives an agent to work with the map. They are
added to the adapter's MCP server through `mcp.host` ([host.ts](host.ts)),
which the adapter provides, so they know no harness. They know bases and
field kinds, never a type's name: a flavour needs no tool and no words.

Injects `mcp.host`, `graph.read`, `graph.watch`, `types.read`,
`action.register`, `action.list`, `action.invoke` and `exchange.read`.

| Tool | Takes | Does |
|---|---|---|
| `hear` | `place` | What the nodes say at a place (`file:spec/agent.ts`, `tool:Bash`); a refusal is an error result |
| `act` | `action`, `input`, `reason`, `authority?` | Any declared action, as the agent in its run: `items.create`, `items.set`, `items.link`, `items.unlink`, `history.undo`, ... One call is one change set; its id comes back for undo. Without `input`, what the action takes |
| `get` | `ids` (≤ 50), `links?` | Items whole, with their base and their links, each with the item at its other end (≤ 50 an item) |
| `query` | `find`, `walk?`, `limit?` | The find line of the map ([query.ts](../find/query.ts)): words in titles, `is:open`, `is:closed`, `type:` (a type or a base), `status:`, `in:<id>`, `near:<id>`, `id:<id>`, `as_of:<date>` (records true then). `walk` (`over`, `dir`, `steps` ≤ 5) follows links from what is found. Items as id, type, title and status, the links among them, and how many more (`limit` 30, at most 200); found nothing, `missing` (the words no title holds) or `empty_by` (the term that left nothing) |
| `tell` | `said`, `about?`, `replaces?` | What the agent concluded: the action `mcp.tell`, a record (kind `said`) with `about` links (≤ 50), in one change set; `replaces` marks an earlier record superseded and links the new one to it with `supersedes`, not `about` (`mcp.replaces` when it isn't a record) |
| `run` | `title?`, `task?`, `parent?`, `profiles?`, `drop?`, `end?` | What the run is, on the exchange: `agent.run`'s `begin` again, which keeps when it began; `end` ends it. `profiles` and `drop` are facts (`profiles`, `profiles_drop`): profiles the run says it is in, or not. A harness without hooks begins its run this way |
| `recall` | `find?`, `ids?`, `limit?`, `cursor?` | The memory surface ([spec](../../spec/memory.md)): items by words in their title or text, best first, or by id; each with its text and nearest links (≤ 5). `limit` 20, at most `LIMIT_MAX`; `next` for the next page. Forgotten items only when asked by status |
| `remember` | `title`, `text`, `about?`, `replaces?`, `type?` | One item (a record unless `type` says) through `mcp.remember`, in one change set: `about` links, and `replaces` retires an item the new one supersedes. Refuses a secret |
| `forget` | `id`, `reason` | The item given its base's gone status through `mcp.forget`: no longer recalled, and undo brings it back |

Writes go only through actions, in the run's context: the journal's header
names the agent and the run.

## The memory surface

`recall`, `remember` and `forget` ([memory.ts](memory.ts)) are edition 22's
proposed surface ([spec/memory.md](../../spec/memory.md), #129): the same
three tools in every client, written for an agent that has never heard of
the map. They sit beside the six above until those go. Their descriptions
are fixed constants (`MEMORY_DESCRIPTIONS`), not nodes: they are part of the
contract, the same on every map. A client without hooks is given
`MEMORY_INSTRUCTIONS` at `initialize`, at most 600 characters
([claude-code](../claude-code/README.md)).

`recall` finds in the query's copy (below) and reads what it found again as
the run, as `query` does; the harness's own nodes (tool descriptions,
refusals' words) are never recalled. `remember` and `forget` write through
the actions `mcp.remember` and `mcp.forget`, whose change sets say
`Remembered: <title>` and `Forgot: <title>: <reason>`, so Activity shows
them in words and the trail draws each call as a line
([trail](../trail/README.md)). Tested in `test/memory.test.ts`.

## Hints for the client

Each tool says what a call does with MCP's `annotations` in the tool list
(`ToolHints` in [host.ts](host.ts)): `recall`, `get`, `query` and `hear` are
read-only, so a client may run them without asking the person; `remember`
adds and `forget` retires (`destructiveHint`). Hints, not guarantees: what
a call may do is still the actions' to say.

## The recall test

Pulled memory is only as good as the agent's habit of calling `recall` (the
risk #129 names). [scripts/recall-test.ts](../../scripts/recall-test.ts)
measures it: it serves a small fixture map (a made-up team's decisions and
conventions) with only these three tools and the standing note, runs a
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

`get` and `query` each give an `outputSchema`, the shape of the JSON they
answer ([shapes.ts](shapes.ts)). An item or a link also has its own fields,
which the schema allows without naming them. The tool list doesn't send
these schemas. The [code](../code/README.md) tool makes its types from them.

Three more parts of `mcp.host` are optional, so a host can leave them out:

- `McpHost.tools()` gives the tools served now.
- `ToolRun.call(tool, args)` calls another served tool in the same run. It
  answers with an `InnerResult`: the tool's own `text`, and in `said` what
  the nodes said, for the caller to pass on to the agent.
- `ToolRun.hooked` is true only for a call the harness's own hook saw. It
  isn't a security boundary.

How Claude Code's adapter provides them:
[claude-code](../claude-code/README.md), "A tool that calls other tools".

## The descriptions are nodes

What a tool's description says is said to the agent, so it is a node like
any other: a `node` item of kind `tool_text` at the tool's place
(`tool:mcp__archipelago__get`), made through `words.add` the first time the
plugin loads with the words plugin there, and found again after that. The tool
list says its words now, so `words.set` refines a description and the
context interface shows and judges it; the words plugin also says it where the
agent is about to call the tool. Retired, or with no words plugin, the
defaults in [index.ts](index.ts) are said. `act`'s description adds the
actions declared now.

## Refusals are nodes

Each kind of refusal an action gives through `act` or `tell` (its code, such
as `schema.quarantined` or `action.input`) is a node too, made through
`words.add` the first time the code is seen: kind `schema_check` for the
schema's, `rule` for the rest, at `tool_result:mcp__archipelago__*` with
`when` `Refused (<code>)`. The tool still answers with the refusal's own
message. For `action.input` it adds the shape the action takes and, on a
line of its own, `fix: ` and the refusal's `InputRefusal` as JSON (edition
11, [spec](../../spec/action.md)): each path, what it wants and an example,
and the input to send instead. The adapter reaches the tool's result with it, where the node says
its words. So each kind is said, judged by the verdicts, and reworded with
`words.set` like any instruction.

The descriptions are short on purpose. The old map's tools grew long
passages steering agents between types; with bases and flavours, a
refusal says what would pass (the statuses of a type, its fields, the kinds
of link), and that is said only when it is needed.

## Read as the run

`get` and `query` read the map as the run's agent, never as this plugin:
through a context intercepted with the run's actor and run, so the graph is
told who the read is for (`caller.as`, the database's `app.actor`). `query`
finds in its copy (below), then reads what it found again as the run and
answers only what that read returns. A call whose run isn't known reads as
the plugin, as before. Tested in `test/mcp.test.ts`.

## The query's copy

`query` reads a copy of the map: every item and link of a type defined
now, read in bounded pages through `graph.read` and kept live by
`graph.watch`, as the page's find plugin does. An item it didn't hold that a
change gives a shown type (a node moved to a record) is read whole. When
the types change, the copy is read again, one read at a time: types that
change during a read are read once more after it, so the copy ends with the
types there are and one watch. Once the plugin is unloading nothing more is
read: a read already under way stops there and watches nothing.
