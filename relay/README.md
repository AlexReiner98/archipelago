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
```

| File | What it is |
|---|---|
| [routes.ts](routes.ts) | `<home>/connections.json`: each repository to a map or `off`; the route, in order: the repository's own, else the default map (`<home>/current`), else none |
| [sessions.ts](sessions.ts) | `<home>/sessions/<pid>.json`: one file per session while it runs; a stale one goes when the list is read |
| [relay.ts](relay.ts) | The MCP server: records the session, routes each message through [proxy.ts](../plugins/claude-code/proxy.ts) |
| [accounts.ts](accounts.ts) | Linking this computer to an account on a host by device code; the account kept in `<home>/accounts/<host>.json`, readable by its owner only |
| [tools.ts](tools.ts) | The AI tools found here and the one entry each gets; what was written kept in `<home>/installed.json`, for `disconnect` |

## Repositories, not folders

A session is known by its repository: the address of its git remote,
written as `host/owner/repo` in lower case, so `git@github.com:Owner/Repo.git`
and `https://github.com/owner/repo` are one. A clone, a worktree and an
app's workspace of one repository therefore go to the same map. A
repository with no remote is known by its common git folder (`dir:<path>`),
so its worktrees count as it. A folder outside git takes the default map.

## The route

1. The repository's own entry in `<home>/connections.json`: a map, or `off`.
2. Else the default map: the switch, `<home>/current`.
3. Else none.

It is read again at every call. When the map a session reaches changes,
the client is told its tools changed (`notifications/tools/list_changed`),
and its next call goes to the new map. While no map is reached, or the map
isn't running, the relay answers with no tools and says why: which map,
and whether it came from the repository or the default.

## Commands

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
```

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
   | Gemini CLI | `~/.gemini` | `mcpServers.archipelago` in `settings.json` |

   An `archipelago` entry that isn't its own is left as it is, and said. Run
   again, it changes nothing.
3. With no default map yet, the account's first map becomes it.

It writes into no repository. The host's side of the link is in
`archipelago-hosted`.

## Accounts

A map an account can open is reached by its name on the host, like any
other map: `archipelago use <name>`, or `--here`. Order when names agree: a
remote named by hand (`<home>/remotes`), then an account's map, then a map
on this computer.

## What it doesn't do yet

The Connections page and switching one session on its own (step 2 of #129),
and running without a clone (the relay ships in this repository for now).
