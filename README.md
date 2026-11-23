# Archipelago (next)

**Sculpt the landscape around your agents.**

Build views into their world, so you can decide how they plan, remember, and
evolve.

- It gives each agent what it needs and the actions it can take, and records
  both, with everything the agent does.
- What works is kept. What doesn't is retired.
- What a run is given depends on the run.
- Its types, rules, views and interface are defined while it runs, and
  removed without residue.
- Every part sits behind a versioned contract ([spec/](spec/README.md)) and
  can be replaced.

## Status

Early. The first build is a live **harness view** for Claude Code sessions. It
shows what is said to the agent, where it was said, by which pack, and whether
it worked.

## Running it

One process ([app/server.ts](app/server.ts)) runs the server's packs (graph,
action, exchange, agent, verdict, words, loaded, transcript, used, lean, context, written, grow, keep, the Claude
Code adapter, the bridge) and the page's dev server. The page's own packs
(bridge client, here, renderer, frame, views, harness) are in
[app/boot.ts](app/boot.ts).

It runs twice, so that editing the code never touches what real sessions
report to:

| | Live | Dev |
|---|---|---|
| Runs | a fixed commit, from its own git worktree (`../archipelago-live`, or `ARCHIPELAGO_LIVE`) | this checkout |
| Hot reload | off | on |
| Page, adapter, bridge | 5180, 5181, 5182 | 5280, 5281, 5282 |
| Data | `<worktree>/app/.data/`, the real one | `app/.data/` here, copied from live on demand |
| Writes skill and memory files | yes | no (`--no-write`) |
| Who reports to it | every session, through the user-level hooks and MCP server | sessions started with `packs/claude-code/settings.json` |

### Live

```
npm install
npm run live:setup        # the worktree at main's head, its own npm ci
npm run live:start        # also live:stop, live:status
```

Open http://127.0.0.1:5180/app/. Point the user-level hooks and MCP server
at it ([packs/claude-code/README.md](packs/claude-code/README.md), "Every
session"): the hook command runs the worktree's `packs/claude-code/hook.ts`,
not this checkout's.

To move live to new code:

```
npm run promote               # main's head
npm run promote -- <commit>   # or any commit
npm run rollback              # back to the commit before the last move
```

`promote` refuses when this checkout has uncommitted changes or the tests
(and `npm run check`) fail at the commit, run in a throwaway worktree. Then
it stops live, checks the commit out in the worktree (installing packages if
the lockfile changed), and starts it again; if it doesn't come up, it goes
back. Each move is a line in `promotions.log` in live's data, which
`rollback` reads. Live's data is ignored by git, so it stays across moves.

### Dev

```
npm run dev:copy          # live's data into app/.data (dev stopped)
npm run dev:start         # detached, also dev:stop, dev:status
npm run serve             # or in this terminal
```

Open http://127.0.0.1:5280/app/ and start Claude Code against it:

```
claude --settings packs/claude-code/settings.json --mcp-config packs/claude-code/mcp.json
```

That session reports to dev as well as to live, through the user-level
hooks.

### As a new person, again and again

```
npm run fresh -- --hosted     # wipe, the landing (opened first), an empty hosted app, and a new person's shell (ARCHIPELAGO_HOSTED: the hosted repo's folder)
npm run fresh                 # the same on a local map (its Hooks line is a settings file to merge by hand)
npm run fresh -- --next       # that shell again, on the same map: the next session
npm run fresh -- --wired      # skip connecting: Claude Code starts wired to the map
npm run fresh -- --step 3     # wired, sessions 1 and 2 stood in for: this one is the third
npm run fresh -- --stop
```

The new person's shell is a sandbox in `<tmp>/archipelago-fresh-home`: its
`~` and Claude Code's config dir, so the Connect card's lines (MCP at user
scope, hooks into `~/.claude/settings.json`, the hook script) run there as
a stranger runs them, and nothing of yours is touched. Claude Code asks for
`/login` there once; a reset keeps the login and drops the rest. The map is
in `<tmp>/archipelago-fresh`, on port 5790 hosted or 5690 local, with hot
reload, so an edit shows at the next session. `--repo <dir>` copies a
project of yours as the sample, `--model` and anything after `--` go to
`claude` when the script starts it, and a port already in use is refused
([scripts/fresh.ts](scripts/fresh.ts)).

## Licence

MIT
