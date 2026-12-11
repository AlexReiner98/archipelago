# relay

The one MCP server an AI tool is given for Archipelago, at user level, the
same in every folder ([#129](https://github.com/AlexReiner98/archipelago/issues/129)).
It is not a plugin: it runs beside the AI tool, on the person's computer,
and decides which map each session reaches. Nothing is written into any
repository.

```
AI tool ─ stdio ─▶ relay (in the session's folder)
                     │ its repository: the git remote, else its common git folder
                     │ the route: connections.json, else the default map
                     ▼
                   proxy ─▶ a map here by name (any port), or one served elsewhere
                     │
                     └─ each message out and its answer back, whole ─▶ <home>/traffic.log
```

| File | What it is |
|---|---|
| [routes.ts](routes.ts) | `<home>/connections.json`: each repository to a map or `off`; the route, in order: the session's own, else the repository's, else the default map (`<home>/current`), else none |
| [sessions.ts](sessions.ts) | `<home>/sessions/<pid>.json`: one file per session while it runs, with its own map when one was chosen for it and the session that map gave its client (`mcp`: the map and its `Mcp-Session-Id`); a stale one goes when the list is read. `<home>/seen.json`: the repositories a session has run in, and when |
| [page.ts](page.ts) | The Connections page, served by `archipelago connections` |
| [analysis.ts](analysis.ts) | Optional analysis: the transcripts of the repositories turned on (`<home>/analysis.json`), filtered here and sent to their map; every payload written to the traffic log first |
| [relay.ts](relay.ts) | The MCP server: records the session, routes each message through [proxy.ts](../plugins/claude-code/proxy.ts), and logs it and its answer; a call that names another map goes there alone ([below](#another-map-for-one-call)) |
| [traffic.ts](traffic.ts) | The traffic log, `<home>/traffic.log`: everything sent to a map and everything back, readable by its owner only, bounded and rotated ([below](#the-traffic-log)) |
| [accounts.ts](accounts.ts) | Linking this computer to an account on a host by device code; the account kept in `<home>/accounts/<host>.json`, readable by its owner only |
| [tools.ts](tools.ts) | The AI tools found here and the one entry each gets; what was written kept in `<home>/installed.json`, for `disconnect` |
| [unhook.ts](unhook.ts) | The hooks connect wrote before #129, taken out once, by `connect` and `go` ([below](#old-hooks)) |

## Repositories, not folders

A session is known by its repository: the address of its git remote,
written as `host/owner/repo` in lower case, so `git@github.com:Owner/Repo.git`
and `https://github.com/owner/repo` are one. A clone, a worktree and an
app's workspace of one repository therefore go to the same map. A
repository with no remote is known by its common git folder (`dir:<path>`),
so its worktrees count as it. A folder outside git takes the default map.

## The route

1. The session's own map, or `off`, when one was chosen for it on the
   Connections page. It lasts until the session ends.
2. Else the repository's own entry in `<home>/connections.json`: a map, or `off`.
3. Else the default map: the switch, `<home>/current`.
4. Else none.

It is read again at every call. When the map a session reaches changes,
the client is told its tools changed (`notifications/tools/list_changed`),
and its next call goes to the new map. While no map is reached, or the map
isn't running, the relay answers with no tools and says why: which map,
and whether it came from the repository or the default. For a map on this
computer it says how to start it (`archipelago`, or `npm run live:start`,
for `live`; `npm run map -- serve --map <name>` for another); a map served
elsewhere starts there, so it gives no command.

## Another map, for one call

A session reaches one map by its route, but one call can name another:
every tool the map lists takes `map`, a map's name, and that call goes to
that map alone, with the argument taken out. The next call without it goes
by the route again, and the client's tools don't change. So a session
working on one map can still write a report to another, with no second
MCP entry and no change to any setting.

- The relay adds a tool of its own, `maps`: the maps this computer can
  reach (running here, remote, an account's), which one this session
  reaches, and those kept here but not running. It is answered by the
  relay, so it never leaves the computer.
- A map that isn't running, or that this computer can't reach, is said in
  words, and nothing is sent. A name that isn't a map's name is refused.
- Each named map gets its own MCP session, opened with the client's own
  `initialize`, so the map records the call as it would any other: its
  own authority and its own change sets. The traffic log writes the map
  each call went to, and `"named": true` when the call named it.
- A session whose route is `off` names no other map either, and has no
  `maps` tool.
- Naming no map changes nothing: the call goes by the route, as before.

## Commands

With no clone, from any folder (Node 22.18 or later; the first run copies
the relay to `~/.archipelago/core/<version>`, and each tool runs it from
there):

```
npx archipelago-sdk connect [--host <address>]   this computer linked to your account, and every AI tool found gets the relay
npx archipelago-sdk connect --no-tools           the account link only
npx archipelago-sdk disconnect [--forget]        takes out what connect wrote; --forget drops the account link here too
npx archipelago-sdk use <map>                    the default map
npx archipelago-sdk status                       where this folder goes, the sessions connected now, accounts and their maps
```

The AI tools found are Claude Code (in a terminal or in the Code tab of the
Claude desktop app), Codex, Cursor and Gemini CLI ([tools.ts](tools.ts)).
In a clone, after `npm link`, `archipelago` runs the same commands and a
few more (without `npm link`: `npm run map -- <command>`):

```
archipelago connect                   every AI tool found gets the relay, and this computer is linked to your account
archipelago connect --local           the relay only, for maps on this computer
archipelago connect --no-tools        the account link only, no AI tool touched
archipelago disconnect [--forget]     takes out what connect wrote; --forget drops the account link here too
archipelago use <map>                 the default map, for every folder without its own
archipelago use <map> --here          this repository only
archipelago use off --here            this repository reaches no map
archipelago use default --here        this repository follows the default again
archipelago status                    where this folder goes, the sessions connected now, accounts and their maps,
                                      and every repository's own route
archipelago connections [--no-open]   the Connections page, in the browser
archipelago analysis on --here        this repository's transcripts read, filtered, and sent to its map
archipelago analysis full --here      the same, with each tool call's input and result
archipelago analysis off --here       nothing more is read
archipelago analysis [--now]          which repositories are on and what was sent last; --now reads once, now
```

## The traffic log

Everything that passes between a person's AI tools and Archipelago is
written on their own computer, in one place: `<home>/traffic.log`, one JSON
line each.

- **Each message out**: every request and notification a session sends to
  a map, as it left. With it: when, the session (its relay's process, its
  client, its repository), the map, its address, the method, and the tool
  for a tool call.
- **Each answer back**: what the map returned for it, as it came, with the
  HTTP status and how long it took; when nothing came back, why.
- **Each analysis payload** ([below](#analysis-optional)), before it is sent.

What is logged is what crossed the wire. A message the relay answers itself
(no map reached, or its map isn't running) never left the computer, so it
isn't there. A map's token travels in a header, which isn't logged.

**Whole, not cut.** Tool results are written whole, as the agent got them.
The log exists so a person can see exactly what a map returned to their
agent, and a cut copy can't show that: the part cut is the part nobody can
check. Reads of a map are bounded already (`LIMIT_MAX`, a page with a
cursor), so one answer is bounded; the log as a whole is bounded by
rotation instead.

**Bounded.** Past 8 MB the file moves to `traffic.log.1`, replacing the one
before, so at most two files' worth is kept (an answer larger than one
file's bound is still written whole, then rotated away).

**Its owner's only.** The file is made with mode 0600 (read and write by its
owner, nothing for anyone else). On Windows, modes don't apply: the file
takes its folder's access list, and `<home>` (`~/.archipelago`) is in the
user's own profile, which only they and administrators can read.

The Connections page shows it under **Traffic**: one session at a time (the
one heard from last first; analysis's payloads are one more), each message
a row, newest first, saying whether it was answered or failed, with the map,
the time and the sizes. A row opens to what went out and what came back,
whole. The page reads the last 4 MB of the log, and 50 messages at a time
(up to 200). The full record is the file itself.

Before the traffic log, analysis wrote its payloads to `<home>/sent.log`;
that file is left as it was.

## The Connections page

`archipelago connections` serves a page on this computer only (127.0.0.1),
at an address with a random key in it, and opens it. It shows the default
map, the sessions connected now, the repositories sessions have run in, the
maps this computer can reach, the AI tools that have the relay, and the
linked accounts. Every choice on it is the command that makes the same
change (`use`, `use --here`, `connect`), written to the same files, so the
relay follows it from the session's next call. A session can be given a map
of its own there, which no command does. Its Traffic list shows what each
session sent and got back ([The traffic log](#the-traffic-log)).

Each map has a colour of its own, one of the style's six hues chosen from
its name, drawn wherever the map shows: so where each session goes can be
read at a glance. A request without the key gets nothing, a change must come
from the page itself (its own origin, as JSON), and the Host must be this
address, so another site can neither read the page nor change anything. The
typeface is the only thing served without the key: the style's own font
files, by name.

## connect

1. Unless `--local`: links this computer to an account on the host
   (`--host`, default `https://app.archipelago.tools`). It prints a code and
   opens the host's `/link` page; the person approves it there, signed in as
   themselves. The host gives one token for this computer, which reaches
   every map the account can open; revoking the computer on the account page
   ends it. Already linked: the account's maps are fetched again instead.
2. Gives each AI tool it finds one user-level entry, the relay:

   | Tool | Found by | Entry |
   |---|---|---|
   | Claude Code (terminal and desktop app) | the `claude` command | `claude mcp add --scope user archipelago` |
   | Codex | `~/.codex` | `[mcp_servers.archipelago]` in `config.toml`, between two marked lines |
   | Cursor | `~/.cursor` | `mcpServers.archipelago` in `mcp.json` |
   | Gemini CLI | `~/.gemini` | `mcpServers.archipelago` in its settings.json |

   An `archipelago` entry that isn't its own is left as it is, and said. Run
   again, it changes nothing.
3. With no default map yet, the account's first map becomes it.
4. Takes out the hooks connect wrote before #129 ([Old hooks](#old-hooks)),
   unless `--no-tools`.

It writes into no repository. The host's side of the link is in
`archipelago-hosted`.

**Without a clone**, a hosted map's user runs the same command from the SDK
package: `npx archipelago-sdk connect` (also `disconnect`, `status`, `use`;
[sdk/package/bin.mjs](../sdk/package/bin.mjs)). Its first run copies the core
to `~/.archipelago/core/<version>`, and the entry each tool gets runs the
relay there: a path that stays, never npx's cache. A newer version's
`connect` moves the entries to its own copy. The lines it prints name
`npx archipelago-sdk` (`ARCHIPELAGO_CMD`, relay/accounts.ts `CMD`).

## Old hooks

Before #129, connecting a folder wrote the map's hooks into its
`.claude/settings.local.json`, and the served script's one-line setup wrote
them into `~/.claude/settings.json`. Those hooks run
plugins/claude-code/hook.ts, which is gone, or post to an adapter's
`/hook`, which no longer answers. `archipelago connect` (unless
`--no-tools`) and `archipelago go` (unless `--no-connect`) take them out
([unhook.ts](unhook.ts)):

- **Where**: the settings of each folder a map connected, read from the
  map's connect ledger (connect.json in `<home>/maps/<map>/`), and the
  user-level `~/.claude/settings.json`.
- **What**: only a `command` hook that runs our hook.ts
  (plugins/claude-code/hook.ts or .archipelago/hook.ts), and an `http`
  hook posting to `/hook` on this computer (127.0.0.1, localhost, ::1).
  A group, an event or `hooks` left empty goes with them; every other key
  and hook stays.
- **Backup**: each file changed is copied first to
  `<home>/backups/unhook-<time>/`, with where.json naming where each copy
  came from. Each file changed is said, with how many hooks, their events
  and where the copy is.
- **Again**: a file with nothing of ours isn't touched, so a second run
  changes nothing and says nothing. A file that holds ours but isn't JSON
  is left as it is, and said.

The ledgers themselves stay as they are.

## Accounts

A map an account can open is reached by its name on the host, like any
other map: `archipelago use <name>`, or `--here`. Order when names agree: a
remote named by hand (`<home>/remotes`), then an account's map, then a map
on this computer.

## Analysis (optional)

Off for every repository until the person turns it on, per repository
(`archipelago analysis on --here`, or the Analysis column on the Connections
page). Then the relay reads that repository's Claude Code transcripts
(`~/.claude/projects`, or `CLAUDE_CONFIG_DIR`), from the moment it was
turned on, never before. It filters them on this computer and sends what
is left to the map the repository reaches, where it is recorded as runs
([intake.ts](../plugins/claude-code/intake.ts)). A folder outside git is
never read.

| Level | Sent | Never sent |
|---|---|---|
| `filtered` (on) | prompts and replies; tool names; the path a call names, relative to the repository's top, when it is inside it; how long each call took; token counts and the model; whether each call worked; each compaction, with what started it and the context's tokens before and after | file contents, edits, commands, their output, any tool's result, any path outside the repository |
| `full` | the same, and each call's input and result, cut at 4,000 characters | |

Every payload is appended to the traffic log (`<home>/traffic.log`) before
it is sent, so what left can be read back exactly (`archipelago analysis`
lists the last ones; the page shows them under Traffic, as Analysis). A transcript's place
(`<home>/transcripts.json`) moves on only once its map took what was read:
while the map isn't running, it waits. One relay on the computer reads, every
15 seconds, holding `<home>/analysis.lock`; the others wait for it.

Each run sent names the MCP session it is, when the relay can tell: the
`Mcp-Session-Id` its map gave that client, from the session's file. Only
when exactly one Claude Code session is connected in the transcript's
folder, it started before what is sent, and it reaches the same map; with
two in one folder, or none, nothing is named rather than a guess. The map
then links the transcript's run, which carries the token counts, to the MCP
session's run ([intake](../plugins/claude-code/README.md#runs-from-transcripts)).
A map from before compactions refuses them: the call is sent again without
them.

Codex's and Gemini CLI's transcripts are not read yet. What is recorded shows
on the map wherever runs do. It is a record only: nothing is suggested from
it, and nothing changes what agents are told.

## What it doesn't do yet

Running without a clone (the relay ships in this repository for now).
