# claude-code

The Claude Code adapter. Claude Code's hooks and an MCP server are mere
callers of `agent.run` ([spec](../../spec/agent.md)): what a hook or tool
tells the model is what the nodes say or refuse at a place, and what the
agent does comes in as an act. Nothing past this plugin knows which harness
runs. Injects `agent.run`, `agent.tree`, `action.invoke`, `action.list` and
`exchange.read`, so it waits for an agent plugin, an action plugin and an
exchange.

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

At `session_start` (and a subagent's) the standing words, the `instruction`
nodes, come first, ordered by node id, not by when their plugins loaded; what
changes per run (any other node said there: the run's own facts, what
changed since it last heard) comes after them. So the start of what the map
says is the same from run to run with the same nodes. Elsewhere the order is
the answer's (config-tree order).

### A budget

Claude Code keeps about 10,000 characters of a hook's `additionalContext`;
past that the model gets a short preview and the rest goes to a file it is
not made to read. So the block is kept under a budget, `contextMax`
characters (default 9,000, `CONTEXT_MAX`), and the same budget holds for a
refusal's reason. Under it, every node's words are whole. Past it
(`fitted`):

- a refusal is said first, whole;
- then the other nodes said at this place, then the standing words, are
  said whole in the answer's order, each while it still fits;
- every node left over is one line: its tag and how to read its words in
  full, `recall` on the map item it was made from, else that they are said
  again at the place.

```
[More from the map] The words here pass this hook's 9000 characters, so 2 of its 7 nodes are one line each. Each line says how to read it in full.
- [Branch up to date before merge] in full: recall {"ids":["e_5mrg7up2"]}
- [Plugins stay revertible] in full: said again at session_start
```

Those said whole keep the order above (standing words first at
`session_start`); the lines come after them. If even the lines don't fit,
the last ones become one line that counts them. Only the hook's text is cut:
the exchange still records each node's say whole, so a listed node is held
back the next time like any node said once in the context, and it is the
agent's to ask for. Which nodes went out as a line is not yet on the
exchange; that needs a spec change (an edition after 12).

The Context interface's run pane shows, on an opened say or refusal, the
whole block as the agent got it, rebuilt with the same `context.ts` from the
moment's events (with the nodes' titles as loaded now). Words said at
`skill:` and `memory:` places are not handed back, so they show none.

### Reading the cache in a transcript

Each assistant entry in a Claude Code transcript carries its message's
usage: the cache-read input tokens are the part of the prompt read from the
cache, the cache-creation input tokens the part written to it. On a
session's first entry the read is the system prompt and tools another
session already cached (the same count across sessions of one setup); the
first user message, where the SessionStart context sits, is written. The cache matches
a prefix only up to a cache breakpoint, so the map's words count as read
only when everything before such a breakpoint is the same as in a run that
wrote it: stable standing words are what makes that possible, they don't
promise it. The harness view's window (plugins/transcript) shows these counts.

## Hooks to places

| Hook | Calls | The hook answers |
|---|---|---|
| SessionStart | `begin` (once per session), reach `session_start` | what was said, as context, standing words first |
| UserPromptSubmit | reach `prompt`, then act `prompt` by the person | context, or block on a refusal |
| PreToolUse | reach `tool:<name>` and `file:<path>` (from `file_path`, `notebook_path`, relative to the run's folder) | context, or deny on a refusal; a denied call is its own act, `ok: false` |
| PostToolUse / PostToolUseFailure | act `tool`, then reach `tool_result:<name>` with the result | context |
| Stop | reach `reply_end` with the reply, then act `reply` (on a refusal, a denied act: the reply as input, the refusal as output) | block on a refusal: the agent keeps going |
| SessionEnd | `end` (and of any subagent run still open) | nothing |
| SubagentStart | `begin` the subagent's run, reach `session_start` (input `{source: "subagent", agent_type}`) | what was said, as context |
| SubagentStop | as Stop, on the subagent's run and its own transcript, then `end` it | block on a refusal: the subagent keeps going |
| PreCompact | reach `compact` (input `{trigger}`): the agent plugin records it, and marks what is said again after it as re-said | what was said there, as plain text: Claude Code's instructions for the summary it writes (below) |
| PermissionRequest | note the ask; the person's answer becomes a `decision` act at `tool:<name>` | nothing: the dialog shows |
| Notification | act `notice` at `prompt` (input `{type, message}`): the run waits on the person | nothing |

## At a compaction

Claude Code takes a PreCompact command hook's plain stdout (exit 0) as
instructions for the summary it writes, kept under 10,000 characters. So
what the nodes at `compact` say is handed on there, each under its tag, in
the same budget as any hook's context: the server answers it as
`text/plain` (`instructions` in [mapping.ts](mapping.ts), `plainOf`), and
[hook.ts](hook.ts) prints it as it is. The map decides what the summary
keeps; the adapter only hands it on. Three nodes speak there now:

| Node | Says |
|---|---|
| `hub/task` | the run's task, by title, id and status, and what it is part of |
| `claim/kept` | the run's open claims, their intent and files, and the files written this turn |
| `words/heard` | the titles and ids of the map's nodes the run was told |

```
PreCompact ─▶ reach compact ─▶ hub/task, claim/kept, words/heard ─▶ text/plain ─▶ hook.ts stdout ─▶ the summary keeps them
SessionStart (compact) ─▶ reach session_start ─▶ re-said
```

The summary then carries the task, the claims and what was told across the
compaction, whatever comes back at `session_start` after. PreCompact must
be a command hook: an http hook's plain text answer is a hook error. A
manual `/compact` with its own focus still reaches `compact` the same way;
how Claude Code joins the two isn't documented.

## The person's decisions

A PermissionRequest names no tool use id, so an ask is matched to its call
by place and input. The answer shows in what follows: the call's
PostToolUse means allowed, and its result in the transcript, read at the
next prompt or stop, says whether the person rejected it (Claude Code's
"The user doesn't want to proceed…"). Either way it is a `decision` act by
the person, before the call's own act; a denial is `ok: false`, a miss the
verdicts and grow see, and a denied call has no tool act, since it never ran.

## Subagents

A subagent is a run of its own, `<session>:<agent_id>`, whose `parent` is the
session's run and whose title is its type ("Explore subagent"). Every hook
from inside it carries its `agent_id`, so its tool calls are its own acts,
judged in its own run. A SubagentStop for a subagent that never started
(Claude Code's own helpers, such as prompt suggestions) is not a run.
What a subagent loads is in its own transcript, which its hooks name only
when it stops: at SubagentStop its skills and memory files are reached in
its run, ahead of `reply_end`.

Claude Code rejects some tool calls before any hook runs (an Edit whose
`old_string` isn't in the file): the model sees the error, the hooks don't.
So at Stop, the turn's errored tool results that no hook saw are read from
the transcript and recorded as failed tool acts, ahead of `reply_end`.
What is already on the record is read back from the exchange (the turn's
tool acts, from the prompt's time on), not only remembered: each recorded
call at a place with the same input accounts for one transcript call. So a
call is recorded once even when the server restarted mid-turn and forgot
what its hooks saw, and a second Stop adds nothing.

## Skills and memory

Every hook but SessionEnd first reads the transcript from where the last
one stopped, for what Claude Code loaded: memory files from an
`instructions` attachment (`memory:<scope>/<path>`), a skill's text from
the meta entry after it loads (`skill:<name>`, named by its Skill call, else
its folder), and skills an `invoked_skills` attachment loads again after a
compaction. Each is noted with the action `loaded.note`, when a plugin
declares it ([loaded](https://github.com/AlexReiner98/archipelago-loop/blob/main/loaded/README.md)), and reached with what was
loaded as the input, ahead of the hook's own places: a memory file is said
before the turn's first tool call. What is said there isn't handed back:
the map speaks there through the file itself, which it writes once the
file is adopted ([written](https://github.com/AlexReiner98/archipelago-loop/blob/main/written/README.md)). Both places are edition 2
terms, listed in the adapter's `reaches`.
After a restart the transcript is read from its start, and the loads the
exchange already holds are skipped.

The run is the session id; each run has its own context, intercepted with
the agent as actor and the run, so everything a call of the run reaches is
for that agent, however deep (spec/agent.md, "Who a call is for"), and its hooks are handled one at a time in
the order they came. Long tool inputs and results are cut at 4000
characters per string before they're recorded. The reply comes from the
hook, or from the transcript's last assistant text.

## The MCP server

The adapter provides `mcp.host` ([host.ts](../mcp/host.ts)) and serves
whatever tools plugins add to it: the [mcp](../mcp/README.md) plugin's
`recall`, `remember` and `forget`, and [code](../code/README.md)'s `code`
where it runs. It knows none of them. It lists
them, says where each is called (`tool:mcp__archipelago__<tool>`, with the
`name` config the server is added under), and hands each call its run: a
tool call doesn't name its session, so the run is found from the tool use
id the PreToolUse hook saw for it, else the last run about to call one of
this server's tools. Without the mcp plugin the server answers with no tools.

A client without hooks (claude.ai, a desktop chat, Codex, Claude Code
through the relay) gets an `Mcp-Session-Id` at `initialize`, and its session is a run of
its own, `mcp-<id>`, with the client as harness. Its agent is the client's
name only for a request straight from this machine with no person named
(the person at it, whose agents a map may lend rights by name); with a
person a host in front names, `<client>:<person>`; through a host with no
person, `<client>:unnamed`. Those act for no one until lent rights, so a
client can't take a map's `claude-code` by calling itself that
(`sessionActor`). The adapter does
what the hooks would: it begins the run, reaches `session_start`, reaches
each call's `tool:` place before it and `tool_result:` after it, records the
call as an act, and hands back what was said with the result. `DELETE /mcp`
ends the run; a session the server doesn't know (it restarted) is a 404, and
the client starts a new one.

It is told one short standing note at `initialize` (MCP's `instructions`),
and again with its first tool's answer, since a script reads no
instructions: `HOOKLESS`, the memory surface's note
([memory.ts](../mcp/memory.ts), [spec](../../spec/memory.md)): the map is a
team's shared memory; recall before a task, remember what others will need,
forget what is wrong, never a secret. Nothing about runs or places.

Claude Code gets a session and the note too, since through the
[relay](../../relay/README.md), or once hooks are gone, nothing else gives it
a run. A call on that session that its PreToolUse hook saw (its tool use
id) still goes to the hooked run, as before, and the session begins no run
of its own for it. `hooks: false` in the config turns that off: every call
is its session's. Tested through the relay in `test/memory.test.ts`.

### A shared map: whose run it is

Behind a host that signs people in, several people can share one map.
`config.personHeader` names a header that host sets on every request to the
signed-in person's id. Each run started through it gets the fact `person`:
an MCP session at `initialize` (claude.ai, ChatGPT or any other client), and
a hooked Claude Code session at the hook that begins it. A hook's own
`archipelago_person` is dropped, so a client can't name someone else, and a
request without the header gets no `person`. Set it only where every request
comes through that host, and the host replaces the header on what it passes
on. The bridge does the same for the page's own calls
([bridge](../bridge/README.md)).

A run is then bound to its person. Session ids are on the exchange, which
every member reads, so the id alone proves nothing:

- A hook for a session (or a subagent in it) that began with another person,
  or with none, is refused 403, and nothing is recorded. The binding outlasts
  the run, so an ended session's id can't be taken up by someone else.
- An MCP request naming another person's `Mcp-Session-Id` gets MCP's
  "Session not found", as if there were none: it can't call in that run or
  end it.
- A call of Claude Code's own MCP server finds its run by the tool use id a
  hook heard, and only if that run is the caller's. Without one, a map not
  shared falls back to the run last heard calling this server; a shared map
  never guesses, since that run may be someone else's: the call runs with
  no run, and the calls it makes are recorded in none.

Tested in `test/claude-code.test.ts`.

### Who a run acts as

A Claude Code run acts as the agent of its folder's connection, which acts
for whoever connected the folder ([connect](../connect/README.md), "Whom
its runs act for"). The adapter asks once a run, at the first hook it
hears: `connect.runs_as { folder: <its cwd>, person? }`. Its hooks, and the
calls of its own MCP server, then act as that agent, so they see and do
what that person may and no more, and a lending taken away ends it at once.

- With a person a host in front names (`personHeader`), only a connection
  whose agent acts for that person alone. A run in a folder they didn't
  connect, or one whose lending was taken away, acts as an agent of no one
  (`claude-code:unconnected:<person>`): never as the adapter's own agent,
  which config may lend the person at this machine.
- With none (this machine), a folder connected before connections had an
  agent, or not connected, acts as the adapter's own agent (`agent`,
  default `claude-code`), which the server's tree lends the person at the
  machine on a shared map.
- Without the connect plugin, every run acts as the adapter's own agent.

A client without hooks acts as itself (the name it gives at `initialize`),
as before.

Tested in `test/leak.test.ts`: Sam's run in a folder he connected reaches
what he does; Tess's run in a folder of the same name, and his in one he
never connected, reach nothing; and taking his lending away ends his run's.

### A tool that calls other tools

Claude Code's hooks see only the call the agent makes, not the calls a tool
makes inside it. So a tool makes them through its run
([host.ts](../mcp/host.ts)), and the adapter does for each what the hooks do
for a direct call. The same code does it for a client without hooks.

| In `mcp.host` | |
|---|---|
| `ToolRun.call(tool, args)` | calls another tool served here, in the same run |
| `InnerResult` | `{ text, isError?, said? }`: the tool's own `text`, and apart from it what the nodes said |
| `ToolRun.hooked` | the call's own tool use id is one the PreToolUse hook saw, used once |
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
  arguments when asked, so the tool runs with what the nodes saw.
- **Its queue.** A session's outer call holds its run's queue, so its inner
  calls don't wait for it. Under Claude Code the outer call doesn't hold it:
  reaching and recording take their turn among the run's hooks, and the tool
  itself runs outside the queue, so a slow one never holds up a hook.
- **They don't nest.** An inner call's run has no `call`, and no `hooked`: it
  has no tool use id.
- **They end with the outer call,** with its run, or when the adapter
  unloads. A call already running when the outer tool returns is waited for,
  so it is recorded first; one that hasn't started isn't made. An inner call
  that never ends holds up the outer call's answer.
- **Only in a known run:** one the hook's tool use id names, or an MCP
  session. A guessed run (the last one about to call a tool here) has neither
  `call` nor `hooked`, as its inner calls could go on another run's record.

| The caller | `hooked` | `call` |
|---|---|---|
| Claude Code, with a tool use id its hook saw | true | yes |
| the same id again, an unknown id, or none (the run is guessed, if any) | no | no |
| an MCP session, whatever id it sends | no | yes |

`hooked` tells clients apart, so that a tool can refuse one without the
hooks. It is not a security boundary: whatever can post to `/mcp` can post to
`/hook` too. Claude Code's permission rules, its prompts and any other hooks
also see only the outer call, so allowing it allows the calls it makes. Only
the map's nodes check each one.

Each inner call is an act of its own, so it shows in the run and its
[trail](../trail/README.md), before the outer call's act. **Nothing on the
record ties the two:** an act (spec/agent.ts) has no id and no field for the
call it was made in, and order can't stand in for one, since the agent's
other calls can land in between. Putting it in `input` or `output` would
change what their readers take as the tool's own. A tie needs a new edition
of `agent.run` and the exchange's events: an optional call id on an act, and
on an inner act the id of its outer call, set by the adapter. With it, the
trail could draw inner calls under their outer one. At Stop, the adapter could
also tell inner calls from the transcript's: now a recorded inner call counts
as one of the turn's calls with the same tool and input, so if Claude Code
rejects such a call before any hook runs, that failure isn't recorded.

Tests: [test/claude-code-inner.test.ts](../../test/claude-code-inner.test.ts).

### A map by name

A server that serves a map by name (`app/server.ts --map`) takes any free
port, so nothing can name its address in advance. [registry.ts](registry.ts)
says where each map's server is (`~/.archipelago/servers/<name>.json`, or
under `ARCHIPELAGO_HOME`), and two scripts read it on every call:

- `hook.ts --map <name>`: the hook, sent to the map's adapter wherever it is;
  nothing, exit 0, while the map isn't running, except when a session starts
  (or is cleared): then one line, to the person and the agent, that the map
  is down and `archipelago` starts it.
- `proxy.ts <name>`: a stdio MCP server passing each message on to the map's
  `/mcp`. When the map moves, it opens a session there with the client's own
  `initialize`; while it is down it answers with no tools, and tells the
  client its tools changed (`notifications/tools/list_changed`) once the map
  starts.

A folder connected from such a map's page holds these
([connect](../connect/README.md)).

### The current map: one switch

`current` in place of a name (`hook.ts --map current`, `proxy.ts current`,
or `proxy.ts` with no name) follows the switch: `~/.archipelago/current`,
one map's name, set with `npm run map -- use <name>`. Both scripts read it
again on every call, so a switch moves every running session at once, with
nothing to restart. User-level hooks and MCP server set to `current` are
the one place that decides which map a session on this machine reports to.

A map may be served elsewhere: `npm run map -- remote add <name> <url>
--token-env VAR` keeps `~/.archipelago/remotes/<name>.json` (its address,
and the variable its token is in, never the token). Such a map is reached
at `<url>/mcp` and `<url>/hook`, with the token as `Authorization: Bearer`,
read from the variable at each call. `registry.ts` `reachOf` answers, for a
name or `current`, where a map is reached now; `npm run map -- ls` marks the
current map with `*`, and each map's page says whether it is the current
one ([serving](../serving/README.md)).

## Running it

```
node plugins/claude-code/host.ts [--port 5281] [--demo] [--data dir]
```

starts exchange, agent and this plugin in one hot-reloaded process, with a
live tail of the exchange on the console. `--demo` adds a few nodes
([dev/demo.ts](dev/demo.ts)) so there is something to say. The map's database (graph and
exchange) is in `<data>/postgres`, by default `plugins/claude-code/.data/postgres`.

Point Claude Code at it with [settings.json](settings.json) (the hooks) and
[mcp.json](mcp.json) (the MCP server). Both name 5281, the dev port, so
they reach this host or the dev app server (`npm run dev`, or `npm run serve`), never live:

```
claude --settings plugins/claude-code/settings.json --mcp-config plugins/claude-code/mcp.json
```

The hooks are Claude Code's `http` hooks, posting to `POST /hook`, except
SessionStart, which Claude Code runs only as a command:
[hook.ts](hook.ts) forwards it. If the adapter isn't running, every hook
says nothing and the agent carries on.

`ARCHIPELAGO_TOKEN`, when set, else the file `ARCHIPELAGO_TOKEN_FILE`
(default `~/.archipelago/token`) when it is there, goes with every post as
`Authorization: Bearer`, for a server that takes a token. A map with no run yet shows what
to copy, this server's own ([connect](../connect/README.md)).

hook.ts adds `git_remote`: origin of the session's folder as
`host/owner/name`, read where the session runs (no credentials leave), and
`git_branch`, the branch checked out there (none for a detached HEAD). The
run begins with them as its `remote` and `branch` facts, so a server that
can't see the folder still knows the repository and the branch
([git](../git/README.md), [claim](../claim/README.md)).

The run's transcript is its `transcript` fact: the hook's
`transcript_path`, and for a subagent its own file (`agent_transcript_path`,
else `<session>/subagents/agent-<agent_id>.jsonl` beside the session's).
The transcript plugin reads what the agent was given from it
([transcript](https://github.com/AlexReiner98/archipelago-loop/blob/main/transcript/README.md)). It is a path on this machine, so
the context interface never shows it.

A server elsewhere can't open that path, so hook.ts reads the transcript
where the session runs and sends it with each hook, as numbers: the next
page from a byte cursor it keeps per session (in the temp folder, by a
hash; `ARCHIPELAGO_HOOK_STATE` moves it), at most 1 MB a call, each record
made `slim` (its kind, time, sizes, tool names and token counts; a hook's
context by a hash of its start; never text, a path or an address). A page
that comes to more than 256 kB is not sent: the hook says how many bytes it
skipped. One call of a session holds the cursor at a time; another goes
without a page, and doesn't wait. The page is `archipelago_transcript` in
the hook input. The adapter takes it out before the hook is handled (it is
never in the run's record), gives it to the transcript plugin
(`transcript.take`), and answers with a header, `x-archipelago-transcript`:
`own` when it reads the file itself (a map on the same machine: the hook
then sends no more for that session), else `send <bytes>`, where the
run's next page starts, so a page that didn't land, or a server that
started again with nothing, is sent again. `ARCHIPELAGO_TRANSCRIPT=off`
stops the sending. hook.ts and [slim.ts](slim.ts) beside it import
nothing else from the repository, so a server elsewhere serves the two as
they are (`/hook.ts`, `/slim.ts`). `slim`, `readPage` and who a hook is
live in slim.ts, and the transcript plugin reads local files through the same
`slim`. The hook loads slim.ts only when it is there: without it, it
forwards as before and sends no transcript.

| Setting | Default | |
|---|---|---|
| `contextMax` | 9000 | A hook's context, and a refusal's reason, at most, in characters ("A budget"). Past it, nodes are listed a line each |
| `files` | true | Whether a transcript a hook names is opened on this server's disk (also the last reply, read from it). A server elsewhere sets false: a hook's path names a file on another machine, and it reads only the pages the hook sends. The path isn't kept either: such a run has no `transcript` fact |

## Every session

To have every Claude Code session, in any repo, report here: run the live
server, and add the hooks at user level.

```
npm run live:setup        # once: the live worktree, beside this checkout
npm run live:start        # also live:stop, live:status
```

starts `app/server.ts` detached from the live worktree, at a fixed commit
with hot reload off ([scripts/live.ts](../../scripts/live.ts)), with its
data, log and pid in the worktree's `app/.data`, so it outlives the
terminal, keeps its runs across restarts, and isn't touched by edits here.
`npm run promote` moves it to new code (the main README, "Live").

In `~/.claude/settings.json`, beside whatever hooks are there, add one group
per event (SessionStart, UserPromptSubmit, PreToolUse, PostToolUse,
PostToolUseFailure, Stop, SessionEnd, SubagentStart, SubagentStop,
PreCompact, PermissionRequest, Notification; `"matcher": "*"` on the tool
events and PermissionRequest),
each with:

```json
{ "type": "command", "command": "node \"<live worktree>/plugins/claude-code/hook.ts\"", "timeout": 5 }
```

And the MCP server, at user level, so any session can `recall`,
`remember` and `forget`:

```
claude mcp add --scope user --transport http archipelago http://127.0.0.1:5181/mcp
```

When the server is down, the session shows the MCP server as failed and
carries on.

The adapter answers only `127.0.0.1:<port>` and `localhost:<port>` as its
Host, and refuses a request carrying an Origin that is not the page's or one
in `config.origins` ([runtime/guard.ts](../../runtime/guard.ts)), so a web
page in the owner's browser can't post to `/hook` or `/mcp`. Hooks and MCP
clients send no Origin.

Command hooks, not http: an http hook to a server that is down shows as a
hook error in the session ("Stop hook error occurred", a PreToolUse
warning). [hook.ts](hook.ts) prints nothing and exits 0 when the server is
down or slow (3 s, `ARCHIPELAGO_HOOK_TIMEOUT_MS`), at about 0.2 s a hook.
