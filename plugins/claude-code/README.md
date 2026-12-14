# claude-code

The map's MCP adapter, named for the first client it served. Its MCP
sessions are mere callers of `agent.run` ([spec](../../spec/agent.md)):
what a tool's answer tells the model is what the nodes say or refuse at a
place, and what the agent does comes in as an act. Nothing past this plugin
knows which client runs. Injects `agent.run`, `agent.tree`,
`action.invoke`, `exchange.read` and `exchange.append` (runs from
transcripts), so it waits for an agent plugin, an action plugin and an
exchange.

There are no hooks (#129). Every client, Claude Code included, reaches the
map through MCP alone, usually by the [relay](../../relay/README.md), which
`archipelago connect --local` installs at user level. Hooks gave the map
words at moments MCP has no place for (a prompt, a file, the reply's end, a
compaction); those went with them. A record of the whole session comes
back another way: the relay reads the transcripts of the repositories a
person turned on and sends them as runs ([intake](#runs-from-transcripts)).

## What the agent gets

What the nodes say at a moment is one block (`context.ts`), each node's
words under a short tag naming it, so the agent can weigh and cite them and
a miss can be tied to a node:

```
[Branch up to date before merge]
Before a branch is merged, bring it up to date with main: …

[Since you last heard] A person retitled one item.
```

The tag is the node's title (from `agent.tree`), at most 48 characters, with
no path or id in it: a path is cut to its last name, an id gives way to the
node's kind. One line of words gets a one-line tag; longer words get the tag
on its own line. A refusal's words are tagged the same way. A node that is
no longer loaded when its words go out is said untagged.

At `session_start` the standing words, the `instruction` nodes, come first,
ordered by node id, not by when their plugins loaded; what changes per run
(any other node said there: the run's own facts, what changed since it last
heard) comes after them. So the start of what the map says is the same from
run to run with the same nodes. Elsewhere the order is the answer's
(config-tree order).

### A budget

Claude Code keeps about 10,000 characters of a tool's answer; past that the
model gets a short preview and the rest goes to a file it is not made to
read. So the block is kept under a budget, `contextMax` characters (default
9,000, `CONTEXT_MAX`), and the same budget holds for a refusal. Under it,
every node's words are whole. Past it (`fitted`):

- a refusal is said first, whole;
- then the other nodes said at this place, then the standing words, are
  said whole in the answer's order, each while it still fits;
- every node left over is one line: its tag and how to read its words in
  full, `recall` on the map item it was made from, else that they are said
  again at the place.

```
[More from the map] The words here pass the 9000 characters given to them, so 2 of its 7 nodes are one line each. Each line says how to read it in full.
- [Branch up to date before merge] in full: recall {"ids":["e_5mrg7up2"]}
- [Plugins stay revertible] in full: said again at session_start
```

Those said whole keep the order above (standing words first at
`session_start`); the lines come after them. If even the lines don't fit,
the last ones become one line that counts them. Only the answer's text is
cut: the exchange still records each node's say whole, so a listed node is
held back the next time like any node said once in the context, and it is
the agent's to ask for. Which nodes went out as a line is not yet on the
exchange; that needs a spec change (an edition after 12).

The Context interface's run pane shows, on an opened say or refusal, the
whole block as the agent got it, rebuilt with the same `context.ts` from the
moment's events (with the nodes' titles as loaded now).

## The MCP server

The adapter provides `mcp.host` ([host.ts](../mcp/host.ts)) and serves
whatever tools plugins add to it: the [mcp](../mcp/README.md) plugin's
`recall`, `remember`, `forget` and `do`, [docs](../docs/README.md)'s
`plugins`, [code](../code/README.md)'s `code` where it runs, and the learning
loop's `words` where it loads. It knows none of them. It lists them, says where each is
called (`tool:mcp__archipelago__<tool>`, with the `name` config the server
is added under), and hands each call its run. Without the mcp plugin the
server answers with no tools.

A client gets an `Mcp-Session-Id` at `initialize`, and its session is a run
of its own, `mcp-<id>`, with the client as harness. The adapter begins the
run at the first call, reaches `session_start`, reaches each call's `tool:`
place before it and `tool_result:` after it, records the call as an act,
and hands back what was said with the result. `DELETE /mcp` ends the run,
and so does a session quiet past `idleMinutes`, an end marked `quiet` (its
detail `{ quiet: true }`): the agent may still be at work, and a claim it
holds outlives it (plugins/claim). A session the server
doesn't know (it restarted, or it ended) is a 404, and the client starts a
new one. A call outside any session has no run: its tool runs, and nothing
it does is recorded in a run. On a shared map, a named person's call outside
any session is theirs instead (below).

It is told one short standing note at `initialize` (MCP's `instructions`),
and again with its first tool's answer, since a script reads no
instructions: `HOOKLESS`, the memory surface's note
([memory.ts](../mcp/memory.ts), [spec](../../spec/memory.md)): the map is a
team's shared memory; recall before a task, remember what others will need,
forget what is wrong, never a secret. Nothing about runs or places.

The run is the session; each run has its own context, intercepted with the
agent as actor and the run, so everything a call of the run reaches is for
that agent, however deep (spec/agent.md, "Who a call is for"), and its calls
are recorded one at a time in the order they came. Long tool inputs and
results are cut at 4000 characters per string before they're recorded.

### A session's agent

A session's agent is the client's name only for a request straight from
this machine with no person named (the person at it, whose agents a map may
lend rights by name, share `agents`); with a person a host in front names,
`<client>:<person>`; through a host with no person, `<client>:unnamed`.
Those act for no one until lent rights, so a client can't take a map's
`claude-code` by calling itself that (`sessionActor`).

With a person named, the session's first call gives the person's client
their rights: the adapter runs share's `share.agent {client}` as that
person, which makes the agent `<client>:<person>` and lends it their
rights, once ([share](../share/README.md), "Your AI clients"). After that
it changes nothing: what the person narrowed or took back in **Your
agents** stands for every later session. A map without share, or one that
refuses it, leaves the session acting for no one. Tested in
`test/leak.test.ts`.

### A shared map: whose run it is

Behind a host that signs people in, several people can share one map.
`config.personHeader` names a header that host sets on every request to the
signed-in person's id. Each session started through it gets the fact
`person` at `initialize` (claude.ai, ChatGPT, Claude Code or any other
client), and a request without the header gets no `person`. Set it only
where every request comes through that host, and the host replaces the
header on what it passes on. The bridge does the same for the page's own
calls ([bridge](../bridge/README.md)).

Some clients never send their session's id back (ChatGPT's connector, seen
on 8 Dec 2026), so every call of theirs would come outside a session: no
run, no rights lent, and `do` refused. Through this host such a call is
the named person's, so it goes to their **standing session**: one per
person and client (told apart by its `User-Agent`), a run like any other,
its client named by what that same client gave at its last `initialize`
(else `mcp-client`), ended once quiet past `idleMinutes`. Its calls are
answered without a session id. A request that names no person still gets
no run: nothing is guessed.

`config.nameHeader` names a header the same host sets to what it calls
that person (their name, else their address), URI-encoded. The adapter
passes it with the client's first call (`share.agent {client, name}`), so
the person's node on the map is named by it, not by the host's account
id. A value that doesn't decode is no name.

A session is then bound to its person. Session ids are on the exchange,
which every member reads, so the id alone proves nothing: an MCP request
naming another person's `Mcp-Session-Id` gets MCP's "Session not found", as
if there were none, so it can't call in that run or end it. Tested in
`test/claude-code.test.ts`.

### An app that acts as its person

`config.appHeader` names a header the same host sets when the request
comes from an app the person drives and linked to act as them (an add-in
in a design tool): the app's name as they approved it, URI-encoded. The
host sets it or drops it; it never passes on the caller's. It counts only
with a person named. A session opened through it is the app's: its calls
carry the person's authority (`of: "human"`, basis `<person> used <app>,
which they linked to act as them`), and are made for them (`META.for`), so
they read and act with the person's sight and rights and a people-only
action takes them. The change set's actor is still the session's agent
(`<client>:<person>`), so history says which app; the run has the fact
`app`, and its calls are recorded `by: "person"`.

An agent working through the app marks its calls with the request header
`x-archipelago-authority: agent`: they are then the session's agent's,
with the rights lent to it (`share.agent`, as for any session). The header
only lowers: any value but `agent` is refused 400, and on a session that
isn't an app's it changes nothing.

The session is bound to its app as to its person: a request without the
app header, or naming another app, gets "Session not found", so the same
person's other token can't take up the app's session and its say-so; and a
standing session is per person, app and client. Spec
[memory](../../spec/memory.md), "An app that acts as its person". Tested in
`test/claude-code.test.ts`.

### A tool that calls other tools

A client sees only the call the agent makes, not the calls a tool makes
inside it. So a tool makes them through its run ([host.ts](../mcp/host.ts)),
and the adapter does for each what it does for a direct call.

| In `mcp.host` | |
|---|---|
| `ToolRun.call(tool, args)` | calls another tool served here, in the same run |
| `InnerResult` | `{ text, isError?, said? }`: the tool's own `text`, and apart from it what the nodes said |
| `McpHost.tools()` | the tools served now |
| `ToolDef.outputSchema` | the shape of the JSON in a result's `text`; not in `tools/list` yet |

```
outer call ─▶ run.call("recall", args)
                ├▶ reach tool:mcp__archipelago__recall ── refused ─▶ act ok: false, the tool isn't run
                └▶ recall runs ─▶ act ─▶ reach tool_result:mcp__archipelago__recall
```

- **Refused by a node:** `text` is empty, `isError` is true, and `said` is the
  refusal. Otherwise `text` is exactly what the tool returned.
- **`said` is for the agent.** The outer tool hands it on. The same words are
  said once per context, so what it drops isn't said again until a
  compaction.
- **It never rejects.** An unknown tool, one removed since, one that throws,
  and arguments that can't be copied are each an `isError` that says what
  happened. All but the last are recorded as failed calls. A call made too
  late answers the same way, and nothing is reached or recorded.
- **One at a time,** in the order asked, each recorded before the next
  starts. The outer tool may ask for several at once. Each gets a copy of its
  arguments when asked, so the tool runs with what the nodes saw. A
  session's outer call holds its run's queue, so its inner calls don't wait
  for it.
- **They don't nest.** An inner call's run has no `call`.
- **They end with the outer call,** with its run, or when the adapter
  unloads. A call already running when the outer tool returns is waited for,
  so it is recorded first; one that hasn't started isn't made. An inner call
  that never ends holds up the outer call's answer.
- **Only in a session.** A call outside one has no run, so no `call`.

A client's permission rules see only the outer call, so allowing it allows
the calls it makes. Only the map's nodes check each one.

Each inner call is an act of its own, so it shows in the run before the
outer call's act. **Nothing on the
record ties the two:** an act (spec/agent.ts) has no id and no field for the
call it was made in, and order can't stand in for one, since the agent's
other calls can land in between. Putting it in `input` or `output` would
change what their readers take as the tool's own. A tie needs a new edition
of `agent.run` and the exchange's events: an optional call id on an act, and
on an inner act the id of its outer call, set by the adapter. With it, the
trail could draw inner calls under their outer one.

Tests: [test/claude-code-inner.test.ts](../../test/claude-code-inner.test.ts).

### A map by name

A server that serves a map by name (`app/server.ts --map`) takes any free
port, so nothing can name its address in advance. [registry.ts](registry.ts)
says where each map's server is (`~/.archipelago/servers/<name>.json`, or
under `ARCHIPELAGO_HOME`). `proxy.ts <name>` reads it on every call: a stdio
MCP server passing each message on to the map's `/mcp`. When the map moves,
it opens a session there with the client's own `initialize`; while it is
down it answers with no tools, and tells the client its tools changed
(`notifications/tools/list_changed`) once the map starts. Given `wire`, it
tells it each message as it leaves for the map and the answer as it came
back, whole: the relay writes them to the traffic log
([relay](../../relay/README.md#the-traffic-log)).

### The current map: one switch

`current` in place of a name (`proxy.ts current`, or `proxy.ts` with no
name) follows the switch: `~/.archipelago/current`, one map's name, set
with `npm run map -- use <name>`. It is read again on every call, so a
switch moves every running session at once, with nothing to restart. The
relay follows the same switch for a session without a route of its own.

A map may be served elsewhere: `npm run map -- remote add <name> <url>
--token-env VAR` keeps `~/.archipelago/remotes/<name>.json` (its address,
and the variable its token is in, never the token). Such a map is reached
at `<url>/mcp`, with the token as `Authorization: Bearer`, read from the
variable at each call. `registry.ts` `reachOf` answers, for a name or
`current`, where a map is reached now; `npm run map -- ls` marks the
current map with `*`, and each map's page says whether it is the current
one ([serving](../serving/README.md)).

## Runs from transcripts

The relay ([relay/analysis.ts](../../relay/analysis.ts)) reads the transcripts
of the repositories a person turned on for analysis, filters them on their
computer, and sends what is left as one JSON-RPC call on `/mcp`,
`archipelago/runs`, with the same token as every other call. No MCP session
is needed. [intake.ts](intake.ts) checks the call's shape (at most 50 runs
and 2,000 events) and records each run on the exchange: a `begin` with the
facts `remote`, `branch`, `source` and `level`, then an act for each prompt,
reply and tool call ([exchange](../../spec/exchange.md), edition 22,
proposed). Who the run is for comes from the host's header, never from the
call; a run already recorded for another person is refused. So the adapter
injects `exchange.append` too.

A compaction comes as an event of its own, `compact`, recorded at the place
`compact` with the detail `{trigger, tokens: {before, after}}`, the context's
tokens before and after it. An event of a kind the map doesn't know is
passed over, not refused, so a newer relay's calls still land.

**Its MCP session's run** (#146). The token counts are on the transcript's
run, `<sessionId>`; a plugin is given the MCP session's run, `mcp-<id>`. So a
batch may name the `Mcp-Session-Id` the relay holds for the session that
transcript is (`session`). Where that session is open here and the same
person's, the two runs name each other by facts: the transcript run's `mcp`
is `mcp-<id>`, and the MCP run's `transcript` is `<sessionId>`, in its first
`begin` or, if it began already, in a later one. A plugin given `mcp-<id>`
reads its fact `transcript` and pages that run's events (`exchange.read
.events(run, {limit, after})`), every read by id. A subagent's run is never
linked (it has its `parent`), and an id the map doesn't know, or another
person's session, links nothing.

## Running it

```
node plugins/claude-code/host.ts [--port 5281] [--demo] [--data dir]
```

starts exchange, agent and this plugin in one hot-reloaded process, with a
live tail of the exchange on the console. `--demo` adds a few nodes
([dev/demo.ts](dev/demo.ts)) so there is something to say. The map's
database (graph and exchange) is in `<data>/postgres`, by default
`plugins/claude-code/.data/postgres`.

Point Claude Code at it with [mcp.json](mcp.json), which names 5281, the
dev port, so it reaches this host or the dev app server (`npm run dev`, or
`npm run serve`), never live:

```
claude --mcp-config plugins/claude-code/mcp.json
```

| Setting | Default | |
|---|---|---|
| `port` | 5181 | Where it listens, on 127.0.0.1; 0 picks a free one |
| `name` | `archipelago` | The name the MCP server is added under: its tools are `mcp__<name>__<tool>` |
| `idleMinutes` | 10 | How long a session may be quiet before it is ended, and its run with it (a `quiet` end) |
| `contextMax` | 9000 | What the map says with a result, and a refusal, at most, in characters ("A budget"). Past it, nodes are listed a line each |
| `personHeader` | none | On a shared map: the header a host in front sets to the signed-in person ("A shared map") |
| `nameHeader` | none | With `personHeader`: the header the host sets to what it calls that person, URI-encoded; names their node ("A shared map") |
| `appHeader` | none | With `personHeader`: the header the host sets to the app a person linked to act as them; that session's calls are the person's ("An app that acts as its person") |
| `hosts`, `origins` | none | Added to what the guard answers |

The adapter answers only `127.0.0.1:<port>` and `localhost:<port>` as its
Host, and refuses a request carrying an Origin that is not the page's or one
in `config.origins` ([runtime/guard.ts](../../runtime/guard.ts)), so a web
page in the owner's browser can't post to `/mcp`. MCP clients send no
Origin.

## Every session

To have every AI tool on this computer reach your maps: run the live server
(`npm run live:setup` once, then `npm run live:start`; the main README,
"Live"), and give the tools the relay once:

```
npm run map -- connect --local
```

It writes the relay into each AI tool's user-level settings, never into a
repository, and `archipelago disconnect` takes it out again
([relay](../../relay/README.md)).

## The transcript, as numbers

[slim.ts](slim.ts) makes a Claude Code transcript record into numbers: its
kind, time, sizes, tool names and token counts, a hook's context by a hash
of its start, and never text, a path or an address; `pageFrom` reads a page
of whole lines from a byte offset. The hook script that sent those pages to
a map elsewhere went with the hooks, and nothing in this repository uses
slim.ts now: the relay's analysis reads transcripts on its own
([analysis.ts](../../relay/analysis.ts)). It stays because the transcript
plugin ([archipelago-loop](https://github.com/AlexReiner98/archipelago-loop/blob/main/transcript/README.md))
imports it (`archipelago/plugins/claude-code/slim.ts`) to read local files.
It can move into archipelago-loop later, and go from here then.
