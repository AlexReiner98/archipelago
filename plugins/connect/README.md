# connect

The first moments of a new map: what to do until the first run lands. On a
hosted map with no run (the server takes a token or serves its hook script),
Field's empty state shows the next step, connect Claude Code, with what to
copy for this server and the token only the page can make. A local map shows
one line instead: **Connect Claude Code in <folder>**, which connects the
server's own checkout (`connect.here`), then "Connected" with a quiet
**disconnect**. Under `npm run dev`, which writes no files, the line is the
terminal command that writes nothing, where the checkout's
`plugins/claude-code/mcp.json` reaches this server. When the first run begins, a line
says so, live, and opens it in the harness view.

```
no run ─▶ Field: ○ Nothing on the map yet
            Connect Claude Code   Map tools · Reporting (copy) · ○ waiting
first run begins ─▶ ◐ First run · <its name>  open ─▶ Harness, on that run
```

| File | Runs | What it is |
|---|---|---|
| [setup.ts](setup.ts) | both | The MCP line and the hooks, from where the server is. Plain data |
| [here.ts](here.ts) | server | The `connection` type, and what a connected folder's files hold: the repository's hooks for this adapter, the MCP server, git's exclude lines. Plain data |
| [folders.ts](folders.ts) | server | `connect.here`, `connect.away`, `connect.folder`: a folder's connection on or off, and whom its runs act for, as a change set (history shows it, undo takes it back); `connect.runs_as`, the adapter's question. Refused where the server writes no files, unless its folders are members' (`remote`) |
| [write.ts](write.ts) | server | `connect-write`: each connection that is on written into its folder's files through [project-files](../project-files/README.md), beside what is there; taken out when it goes off, is undone, or the server shuts down (Ctrl+C; after a crash or a hard kill, at its next start, if the connection is off by then). Loaded only when the server writes and has no host in front |
| [index.ts](index.ts) | server | `connect.setup`, `connect.token` when a token action is named, and the folder actions (folders.ts). Config `writes`, `home`, `folder`. Injects `action.register`, `types.define`, `graph.read` |
| [view.ts](view.ts) | page | Fills Field's `field.empty`, `over`, and `top` on a guest map. Injects `action.invoke`, `exchange.read`, `exchange.watch`, `here.set`, `slot.fill` |

## What is copied

- **Map tools** (the MCP line): one line for a terminal, `claude mcp add --scope user --transport
  http archipelago <mcp>`, with an `Authorization` header where the server
  takes a token.
- **Reporting** (the hooks): a settings file, to merge into `~/.claude/settings.json`:
  every event Claude Code sends ([claude-code](../claude-code/README.md))
  as a command hook, `command`. Where the server takes a token, its `env`
  sets `ARCHIPELAGO_TOKEN`, which the hook script sends.

Where a hook script is served (`script`), the hooks row is instead one
command, the same in bash, PowerShell and cmd: `node -e "…"` fetches the
script to `~/.archipelago/hook.ts`, and `slim.ts` from beside it (the
transcript as numbers, [claude-code](../claude-code/README.md)) to
`~/.archipelago/slim.ts`, and merges a hook per event into
`~/.claude/settings.json`, replacing an earlier one of its own and keeping
everything else, with the token in its `env`. Run again, it changes
nothing. An address that isn't safe inside the command is refused.

Each row is one line on the page, cut to fit; the copy is the whole text.

## What is sent

Before anyone connects, the page says what a connected session's hooks send
and where (`sends` in [setup.ts](setup.ts)): its events, to this map, on
this computer or at its host. They include the prompts, Claude's replies,
the tool calls and their results, the folder, its Git repository and
branch, and sizes and token counts from its transcript, which a map on this
computer can also read itself. Undo can't take back what was sent. The hooks
run in Claude Code, not as a plugin, so no plugin declares this
([spec/effect.md](../../spec/effect.md)).

What these plugins do themselves they declare: `connect-write` writes a
folder's files, `connect.here` and `connect.away` lead to that, and undo
takes it back. Making a token, with `connect.token` or from the page, is
declared as something that can't be undone. The host makes the token, and
nothing here can take it back.

## Tokens

A server that takes a token names, in config, the action that makes one
(`token`). The page then shows "Make a token": `connect.token` calls that
action for the person asking and hands the token back once. Only a person
may: an agent or a plugin is refused, so a token is shown only to whoever it
is for. Nothing here keeps it; the page puts it into what is copied and
shows it as dots. With no token action, nothing asks for one.

## Config (server)

| Key | Default | |
|---|---|---|
| `hook` | `http://127.0.0.1:5181/hook` | The adapter's `/hook`, as Claude Code reaches it |
| `mcp` | `http://127.0.0.1:5181/mcp` | The adapter's `/mcp` |
| `command` | this checkout's `plugins/claude-code/hook.ts`, with `hook` | How each hook runs |
| `token` | none | The action that makes a token, or a path on the page's origin: the page posts `{name}` there with its cookie and gets `{name, token}` (a host's gateway that keeps tokens) |
| `script` | none | Where a hook script is served (`<origin>/hook.ts`): the hooks row is then one command |
| `name` | `archipelago` | The MCP server's name |
| `save` | none | On a guest map: where the guest goes to keep it. The page then shows "Save this map", filled, at the end of `top` |
| `account` | none | On a map behind a host's sign-in: the person's account page, where they sign out. The page then shows "Account" at the end of `top` |
| `folder` | the checkout the server runs from | The checkout people work in: what the empty map offers to connect and `connect.here` connects when no folder is named. The live server runs from a worktree of its own, so `live:start` sets it to the checkout live was set up from (`--checkout`, `ARCHIPELAGO_CHECKOUT`) |
| `map` | none | The map's name, when the server serves one by name (`app/server.ts --map`): a connected folder then reports to the map, not a port. Every hook runs `hook.ts --map <name>` and `.mcp.json` runs `proxy.ts <name>` ([claude-code](../claude-code/README.md)), which find the map's server in the registry on each call; the files stay when the server stops |
| `maps` | `ARCHIPELAGO_HOME`, or `~/.archipelago` | Where maps by name are kept: to tell whether a folder already reports to another one |
| `remote` | false | Behind a host: folders are on the members' machines. `connect.here` records a folder as the caller's computer names it, never writes it; each person's connections are their own |

## Whom its runs act for

A connected folder's runs act for whoever connected it, with their rights
and no more (spec [share](../../spec/share.md), "Agents"). A connection has
an agent of its own, `agent:<connection>`, made with it, and `connect.here`
writes an `acts_for` from that agent to the caller in the same change set:
history shows it, undo takes it back, and the person sees it, on the agent
and in `share.who`. The Claude Code adapter asks `connect.runs_as` once a
run which agent it acts as ([claude-code](../claude-code/README.md), "Who a
run acts as").

- **One person's lending only.** `connect.here` takes away any lending the
  agent had from someone else (share lets only them and the map's owners do
  that). For a run a host names a person for, `connect.runs_as` answers
  only a connection whose agent acts for that person alone: one someone
  lent more to is no one's.
- **Taken away, it ends.** `connect.away` sets the connection off and takes
  the lending away, so the agent sees nothing. So do `share.revoke` of the
  `acts_for`, and `signin.remove` of the person. A run already going acts
  for no one from then on.
- **Behind a host** (config `remote`, set by app/tree.ts when a host is in
  front), folders are on the members' machines: `connect.here { folder }`
  takes a full path as their computer names it, never looks at it or writes
  it, and the connection is the caller's own, so two people may each have
  `C:\Users\me\project`. The page's card has a folder field for it, beside
  the lines to copy.
- **Asked by the adapter only.** `connect.runs_as` is refused to a person or
  an agent; it answers the deepest connection that is on whose folder holds
  the run's, case and slashes as that folder's machine has them.
- A connection made before connections had an agent says nothing of whom:
  its runs act as the adapter's own agent, as before.

The connect line says whom: "Connected · Start a new Claude Code session in
<folder> · acts for you", from `connect.folder`'s `acts_for`,
`acts_for_name` and `acts_for_you`. Tested in `test/share.test.ts` (the
Northwind members) and `test/leak.test.ts` (the adapter behind a host).

## One map per folder

A folder reports to one map, the one its files name. When a connected
folder's `.mcp.json` names another map by name, and that map is there, this
server leaves the folder as it is: the writer skips it (and forgets, never
takes out, what it once wrote there), `connect.folder` says `reports_to`
that map, and `connect.here` is refused, naming it. So a map copied from
live (`npm run map -- serve --from live`), whose connections come with its
graph, never writes its hooks beside live's.

Files that name a port, an older server's, are taken over. A map started
from an older server's data folder (`--from ../archipelago-live/app/.data`)
brings that server's ledger (the writer's config `ledger`, kept beside its data) with it, so its writer replaces
the old entries with its own, leaving the folder exactly as `connect.here`
would write it. Stop the old server first: one still running writes its
own back.

[app/tree.ts](../../app/tree.ts) sets `hook` and `mcp` from the page's port.
A host in front sets its own address, command and token action.

## The first run

The page reads whether the map has a run (`exchange.runs`, one). While it
has none, the connect step shows. The first `begin` it sees then is the
first run: it is named by its title, else its folder, and the line in
`over` stays until it is opened or closed.
