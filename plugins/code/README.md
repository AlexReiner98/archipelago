# code

A trial of one more MCP tool, `code`, beside the others: code mode for the
team's shared memory ([memory](../../spec/memory.md)). An agent sends one
script that calls `recall`, `remember` and `forget` as often as it needs
and returns only what it needs, so work across many items (several
searches, each item's links, many items remembered or retired at once)
takes one round trip. For one search or one item, the agent calls the
memory tools themselves; the description says so. **It is off by default,
and never runs on a hosted map.**

**It is not a security boundary.** Each script runs in a process of its own
that can be killed, but the process can still do
[harm](#what-the-process-stops). Turn it on only where you would let the
same agent run commands.

```
agent ─▶ code { script } ─▶ run.call? ─▶ code.executor ─▶ a process
                                               │ recall, remember, forget, by message
                             allowed? ◀────────┘
                                └─▶ run.call ─▶ its places, the record, the tool
```

| File | Runs | What it is |
|---|---|---|
| [index.ts](index.ts) | server | `code`: the tool, its checks, its record, and the action `code.scripts`. Injects `mcp.host`, `code.executor` and `action.register` |
| [process.ts](process.ts) | server | `code-process`: provides `code.executor`, with a process for each script. Injects nothing |
| [child.ts](child.ts) | the process | What runs inside it |
| [executor.ts](executor.ts) | server | What `code.executor` is, and the limits |
| [hosted.ts](hosted.ts) | server, hosted | `code` on a hosted map: no tool, only why. Injects `action.register` |
| [sdk.ts](sdk.ts) | server | The tool's description, made from the other tools' schemas |
| [log.ts](log.ts), [words.ts](words.ts) | both, page | What the page is told, and how it says it |
| [view.ts](view.ts) | page | The view Scripts. Injects `action.invoke`, `action.list`, `exchange.watch`, `here.declare`, `here.read`, `here.set` and `slot.fill` |

It needs two optional parts of `mcp.host`
([host.ts](../mcp/host.ts)): `tools`, and for each call, `call`. Claude
Code's adapter has them
([claude-code](../claude-code/README.md), "A tool that calls other
tools"). On a host with no `tools`, turning the plugin on adds no tool, and
the view says so.

## Writing a script

```js
const { items } = await tools.recall({ find: "staging port" });
for (const i of items.filter((i) => i.text?.includes("8080"))) {
  await tools.forget({ id: i.id, reason: "Staging moved to 8443." });
}
return items.map((i) => i.title);
```

- **Plain JavaScript:** the script is the body of an async function, so
  `await` and `return` work. Type annotations don't, and neither do
  `import` and `export` statements. The description is written as TypeScript
  only to show the shapes.
- **`tools`** has each allowed tool that is served now. Each takes one
  object and answers its text parsed as JSON. A tool with no `outputSchema`
  is typed as `Json`.
- **Errors:** a call that fails, is refused, or doesn't answer with JSON
  throws an error that says why. The script can catch it. When a node
  refuses a call, the error only says so: the node's words go to the agent,
  not the script.
- **Returns:** return a JSON value (nothing gives `null`). Anything the
  script logs is dropped.
- **The description** is made each time the tools are listed. Past 2000
  characters (`DESCRIPTION_MAX`), its types are made simpler, outputs first.
  Names and schemas are never trusted: a tool's name has to fit a pattern,
  everything else is a quoted string, a number or a fixed word, and other
  tools' descriptions are left out.

## What the agent gets back

JSON, then a blank line and what nodes said during the calls: every word the
host passed on, each thing once. It is never cut, as a node may not say the
same words again in this context.

- **`value`**, what the script returned; or **`error`**, with `limit` when
  it went over one.
- **`calls`**, also after an error or a limit: each call's `tool`, `ms`
  (its wait for a turn included), `ok` and `bytes`, or `unfinished` when the
  script ended first.
- **`ms`**, the whole time: starting the process, the script, and any wait
  for its last calls.

## Who can use it, and what a script can call

- **Any run whose calls the host makes as its own:** it refuses without
  `run.call`. Claude Code's adapter gives it to a call its hooks saw and to
  every MCP session of a client without hooks (Codex, Cursor, Claude Code
  through the relay), never to a run it guessed. Hooks are no longer
  needed. A chat in a browser reaches only hosted maps, which have no tool.
- **Only the tools in `allow`,** checked for each call: by default
  `recall`, `remember` and `forget`, so a script changes the map only
  through `mcp.remember` and `mcp.forget`, each call one change set that
  undo takes back. `code` itself is never allowed, nor `act`, `tell` and
  `run` (tools of maps before #129), whatever the config says.
- **Each call is the run's own:** it goes through `run.call`, whose provider
  reaches its places and records it. A message from a script can only hold
  an id, a tool's name and its arguments, so the script is never given the
  run, the actor, an action or a credential.
- **Once a script ends, its calls stop working.** Those waiting their turn
  are never made. One that has reached its tool can't be taken back, so the
  answer waits for it, to pass on what nodes say. That holds after an error
  or a limit too, when the process is already gone. The script never gets
  its result. After 30 s (`grace`), or when the plugin unloads, the answer
  stops waiting, so what nodes say later is lost.
- **A caller that stops waiting isn't noticed,** as `mcp.host` doesn't say.
  The script runs until it ends or reaches its time limit.

## Limits

Set in config as `limits`. Reaching one ends the script and kills its
process, except `together`, where the other calls wait, and `source`, where
the process is never started.

| Limit | Default | At most | |
|---|---|---|---|
| `source` | 20,000 | 100,000 | The script's characters |
| `time` | 10,000 | 60,000 | ms, waiting for calls included. Starting the process isn't counted, and has 30 s of its own |
| `memory` | 64 | 512 | MB of JavaScript heap, checked by V8. **Buffers, typed arrays and WebAssembly memory aren't counted or limited** |
| `calls` | 50 | 200 | Calls made, refused ones included |
| `together` | 1 | 16 | Calls handed to `run.call` at once. Scripts can still use `Promise.all`: the rest wait here. Claude Code's adapter runs inner calls one at a time, so with more than 1, one it hasn't started could still be made after its script ends |
| `message` | 20,000 | 100,000 | Bytes in one call's message |
| `output` | 40,000 | 200,000 | Bytes of JSON returned |

A tool's answer to a script isn't limited here: each tool limits its own.

The other config keys are `allow` (default `recall`, `remember` and `forget`), `scripts`
(how many run at once for every agent together, default 2), `keep` (how
many scripts the record keeps, default 20) and `grace` (how many ms the
answer waits for calls still running after the script, default 30,000, at
most 60,000). A config that isn't valid stops the plugin from loading.

## What the process stops

Each script gets a new Node process:

- **Permissions:** `--permission` with no `--allow-` flag. The plugin also
  turns off `node:sqlite`, which otherwise opens and writes any file,
  whatever the permissions say.
- **Environment:** empty, except for `SYSTEMROOT` on Windows. Without that,
  Node 24 doesn't start there. libuv adds `PATH`, `USERNAME` and others
  back on Windows when they are missing, so they are given blank.
- **Start:** it starts in the root folder and gets the script on stdin, so
  the script isn't on its command line.
- **Messages:** each one's size, shape, depth and id are checked. One that
  is wrong ends the script.

Tried on 30 Nov 2026, on Windows 11 only, with Node 22.18.0 and 24.13.1.
The two gave the same results, and other systems and versions haven't been
tried.

| A script that tries to | Both versions |
|---|---|
| Read, write, list or watch files with `node:fs`, or load a file as code | Stopped |
| Open a file with `node:sqlite` | Stopped, but only because the module is turned off. With `--permission` alone, it works |
| Start a process, a thread, the inspector, WASI or a native addon | Stopped |
| Write a heap snapshot or a diagnostic report | Stopped |
| Loop forever, or use too much heap | Killed |
| **Use the network** (`fetch`, TCP, UDP, DNS, listening on a port) | **Not stopped.** These versions have no network permission |
| **Reach this map's own server over the network** | **Not stopped.** The local servers have no sign-in, so a script can make changes there, without its calls being checked here |
| **Kill another process of yours, the server included** | **Not stopped** (`process.kill`) |
| **Use a lot of memory outside the heap** | **Not stopped** before its time limit: 300 MB in one buffer worked with a 64 MB heap |
| Read your user name | Not stopped (with `node:os`) |
| Write a trace file with `node:trace_events` | Not stopped by Node. Windows refused it, as the process starts in the root folder |

These are what was tried, not all there is. Node's own documentation says
its permissions don't protect against malicious code. `node:vm` isn't used:
it isn't a sandbox either.

- **When the server stops:** unloading the plugin kills its scripts and
  waits until their processes are gone, and a normal exit kills them too. If
  the server itself is killed, a process ends when its input closes, but
  one stuck in a loop can't notice that and may keep running, outside
  Windows at least.
- **A version of Node that doesn't know one of these flags** won't start
  the process, so no script ever runs with fewer limits than these.

`code-process` declares its process as an effect that can't be undone
([effect](../../spec/effect.md)).

## Another executor

`code.executor` is this plugin's own key ([executor.ts](executor.ts)). To
run scripts another way, turn `code-process` off and load a plugin that
provides it. An executor has to:

- keep the limits on time, memory and messages;
- stop the script when its signal is aborted;
- answer only when nothing of the script is left running.

The `code` plugin itself checks who is calling, each tool's name, how many
calls are made and how many run at once, when they stop working, and the
size and depth of what is returned.

## On a hosted map

A hosted map is one whose server is given more origins or hosts
(`hosted` in [app/tree.ts](../../app/tree.ts)).

The switch can turn any entry on, and someone who edits its `server` item
can change any key of an entry's config. So being off by default isn't
enough, and neither is a setting. But neither can change which file an entry
loads, or add an entry. So on a hosted map the `code` entry loads
[hosted.ts](hosted.ts), which has no tool, and there is no `code-process`
entry. Turned on, it only tells the view why the tool isn't there.

This covers hosts that start from `serverTree`. A host or a plugin folder
that adds these files itself isn't stopped.

## On the page

All of its entries start off. The switch on its card in Plugins turns them
on and off together, and the card says when they are off. The view
**Scripts** then shows:

- **The tool:** on, off, not available, or not on hosted maps, and why; its
  tools, limits and executor; how many uses were refused, and the latest
  reason.
- **Each script,** as it runs too: its result or error, its calls on a time
  line (grey while one waits its turn) with their arguments, what nodes said, its source, and how much of
  its limits it used. A link opens its run on the Landscape, drawn by
  [trail](../trail/README.md).

The state and the list are in the page key `code.scripts`, without any
script's source, arguments or result, so a look or another view can read
them by name. The view reads the script that is open with the action
`code.scripts` `{ id }`.

**The record is only in memory.** The exchange keeps the first 4000
characters of each text in a call, too few for a long script or its trace.
So the plugin keeps the latest 20 scripts itself, and they go when the
server restarts or the plugin reloads. It keeps the first 4000 characters of
a result, 9000 of what nodes said, and 300 of each call's arguments and
error. The action writes
nothing to the map, and anyone who can call this map's actions can read
every script that is kept.

Tests: [test/code.test.ts](../../test/code.test.ts) (the plugin, with a
fake host and executor),
[test/code-process.test.ts](../../test/code-process.test.ts) (the executor,
with real processes) and
[test/code-join.test.ts](../../test/code-join.test.ts) (both, on Claude
Code's adapter).
