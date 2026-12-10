# Live and dev

For working on Archipelago itself while your own AI sessions reach a
stable copy of it. To try it, [First run](first-run.md) is enough.

## Two copies

The server runs twice, so that editing the code never touches what real
sessions reach:

| | Live | Dev |
|---|---|---|
| Runs | a fixed commit, from its own git worktree (`../archipelago-live`, or `ARCHIPELAGO_LIVE`) | this checkout |
| Hot reload | off: nothing is watched | on: the core and every plugin folder |
| Page, adapter, bridge | any free ones, from 5300 (`live:status` says which) | 5280, 5281, 5282 |
| Data | map `live`: `~/.archipelago/maps/live/`, the real one | `app/.data/` here, copied from live on demand |
| Writes skill and memory files | yes | no (`--no-write`) |
| Who reaches it | every session the relay routes to map `live` ([relay](../relay/README.md)) | sessions started with `plugins/claude-code/mcp.json` |

## Live

```
npm install
npm run live:setup        # the worktree at main's head, its own npm ci
npm run live:start        # map live from the worktree; also live:stop, live:status
```

`live:setup` refuses a checkout in a folder that goes away (the system's
temp folder, one an app made for one session, a session's own worktree),
since the live code would go with it;
`--here-anyway` goes on regardless.

Live is map `live` ([Maps by name](#maps-by-name)), served by the
worktree's code: `live:start` is `npm run map -- up --map live --no-watch`
run there, and `live:stop` is `map down live` ([Stopping](#stopping-a-server)). Open the address it prints.
Live runs from its own worktree, so
`live:start` tells it the checkout you set it up from
(`ARCHIPELAGO_CHECKOUT`): its empty map shows the line that gives your AI
tools the relay, to run there, not in the worktree
(`npm run map -- connect --local`). The relay reaches live by name, at
whatever port it takes. The first `archipelago go` or `connect` on code
past #129 takes out the hooks an older live wrote into connected folders,
backing each file up first ([relay](../relay/README.md), "Old hooks").

### Plugin folders

Plugins kept outside this repository, such as the learning loop
(`archipelago-loop`: verdicts, the Context interface, the skill and memory
writers) or `archipelago-apps`, are plugin folders
([runtime/README.md](../runtime/README.md), "Plugin folders"). Live
remembers which ones it loads:

```
npm run map -- plugins add ../archipelago-loop --map live
npm run live:stop && npm run live:start
```

The list is kept in `~/.archipelago/maps/live/plugins.json`, so every
`live:start`, `promote` and `archipelago` brings the folders back, with no
`ARCHIPELAGO_PLUGINS` set. `live:status` names each folder loaded and where
the list came from, and says so in one line when none is: a live without
the loop has no verdicts and no Context interface. A folder that has gone
gets one line when live starts, and the rest still load. A dev map copied
from live (`npm run map -- serve`) loads the same folders;
`npm run map -- plugins add <dir>` with no `--map` adds one to the
branch's map. `--plugins` or `ARCHIPELAGO_PLUGINS`, when given, win for
that start.

On dev, editing a folder's files reloads its plugins on the server and in
open pages, each on its own
([runtime](../runtime/README.md#editing-a-plugin-folder)). Adding or
removing a folder, or changing its `archipelago.json`, needs a restart.
Live watches nothing: after a folder changes, restart it. A page reloaded
before then can run newer code than the server.

An older live kept its map in `<worktree>/app/.data/` and ran on 5180. The
first `live:start` with no map `live` yet stops that server and moves its
data in (`--from`). The old folder is
left as it was, as a backup. `live:status` says when an older live still
answers on 5180.

## Moving live

```
npm run promote               # main's head
npm run promote -- <commit>   # or any commit
npm run rollback              # back to the commit before the last move
```

`promote` refuses when this checkout has uncommitted changes or the tests
(and `npm run check`) fail at the commit, run in a throwaway worktree. Then
it stops live, checks the commit out in the worktree (installing packages if
the lockfile changed), and starts it again; if it doesn't come up, it goes
back. Each move is a line in `promotions.log` in map live's folder, which
`rollback` reads. The map is outside the worktree, so it stays across
moves. A commit from before maps by name (no `scripts/archipelago.ts`)
can't serve map live, so `promote` and `rollback` refuse one.

## Stopping a server

`map down`, and so `live:stop`, `promote` and `rollback`, stops a map's
server once its plugins have unloaded: each takes back what it did outside
the map. `dev:stop`, SIGTERM and Ctrl+C do the same. `map down` says which
way it went.

Windows can only end another process at once, with no undo run. There, the
server is asked through a file in its data folder,
`~/.archipelago/maps/<name>/stop.json`
([scripts/stop.ts](../scripts/stop.ts)). Nothing listens for it, so no web
page can send it. A host that runs the server its own way doesn't look for
it. The server has 5 seconds to take the request, then 15 to exit. After
either runs out, or for a server from an older commit, it is a hard stop:
nothing unloads, and the plugins that keep a ledger put things right at the
next start. Elsewhere the server gets SIGTERM, as before.

The writers that change files outside the map are the learning loop's. This
is what each does at a clean stop, and again at the next start:

| Writer | When it stops | At the next start |
|---|---|---|
| `lean-write` | What filters leave out of project settings is taken out | Written again |
| `written` | Adopted skill and memory files go back to their text from when they were adopted | Written with the map's words |
| `placed` | Copies taken out, with their git exclude lines; the originals go home | Placed again in the folders of its newest 500 runs; another folder gets its copy with its next run |

So a session started while a map is down, during a long `promote` for one,
loads the original files, not the map's words.

## Dev

```
npm run dev:copy          # live's data into app/.data (dev stopped)
npm run dev:start         # detached, also dev:stop, dev:status
npm run dev               # or in this terminal (serve without writing)
```

Open http://127.0.0.1:5280/app/ and start Claude Code against it:

```
claude --mcp-config plugins/claude-code/mcp.json
```

That session has dev's tools beside the relay's, which reach live.

## Maps by name

Live above is one map served by name; dev is tied to its checkout and fixed
ports. Any map can be served by name, so any number of servers run side by
side and none of them clash: a dev checkout, a fresh clone, a session's
worktree testing a plugin.

```
npm run map -- serve                  # this checkout's code, a map named after its branch, any free port
npm run map -- serve --map try --from live   # a named map, copied from another on its first start
npm run map -- serve --map new --empty       # a new map with nothing on it, not a copy of live
npm run map -- up --map live          # detached: outlives the terminal or preview that started it
npm run map -- ls                     # every server: map, port, commit, checkout
npm run map -- down try               # its plugins unload, then it exits
npm run map -- go                     # jump in: live running, its page open
npm run map -- use live               # the switch: the default map every session reaches
npm run map -- remote add hosted https://maps.example.org --token-env MAP_TOKEN   # a map served elsewhere
```

A new map starts as a copy of live, notes and all, unless `--empty` says
otherwise (`serve` and `up`). `--empty` is refused for live, with `--from`,
and for a map that has data. To try a plugin folder on an empty map of its
own, use `npm run map -- plugins try <dir>` ([the SDK](../sdk/README.md)).

### One switch for which map

`npm run map -- use <name>` names the current map (`~/.archipelago/current`).
The relay reads it on every call for a session whose repository has no
route of its own, so one command moves every such session on the machine,
running ones included ([relay](../relay/README.md), "The route").

A remote map (`remote add`) is reached at its address with its token, read
from the variable named, never written to a file. `npm run map -- ls` marks
the current map with `*`; a map's page says **current** in its header, or
names the map that is. A repository with its own route
(`archipelago use <map> --here`) stays on that map whatever the switch
says. Any other server entry naming a map (an `.mcp.json` with a map's
address, a connector) is a second switch: remove it.

`npm link` in a clone puts all of this on the PATH as `archipelago`
([bin/archipelago.mjs](../bin/archipelago.mjs)): `archipelago ls`,
`archipelago down try`, and `archipelago` alone for `go`.

| Piece | Is | Kept in |
|---|---|---|
| Code | a checkout at a commit, holding no data | wherever it is cloned |
| Map | a named data folder | `~/.archipelago/maps/<name>/` (`ARCHIPELAGO_HOME`) |
| Server | one code serving one map, on any free port | `~/.archipelago/servers/<name>.json` while it runs |
| Remote map | a map served elsewhere: its address, the variable its token is in | `~/.archipelago/remotes/<name>.json` |
| Switch | the current map's name | `~/.archipelago/current` |
| Route | "this repository reaches map *name*", never a port | `~/.archipelago/connections.json` ([relay](../relay/README.md)) |

- A second server for a map that runs is refused, naming the one that does.
- With no `--map`, the map is named after the branch (`claude/x` is
  `claude-x`) and starts as a copy of `live` when a map of that name exists.
  `--from` takes another map's name (a copy) or a data folder, such as an
  older live's `../archipelago-live/app/.data` (moved in).
- The `map` command runs from a checkout that has it (current `main`, or
  the live worktree): an older checkout answers "Missing script: map".
- The relay reaches a map by name through
  `plugins/claude-code/proxy.ts`, which finds the map in the registry on
  each call. A session follows the map to a new port, and has no tools
  while the map is down.
- The page's header says which map, commit and checkout it is
  ([plugins/serving](../plugins/serving/README.md)).
