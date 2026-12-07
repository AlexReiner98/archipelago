# First run

Everything runs on your own machine, in one process, with no build step.
You need Node 22.18 or later and Claude Code.

## Start it

```
npm install
npm run serve
```

Open http://127.0.0.1:5280/app/. The server's plugins, the page's dev server
and the bridge between them run on 5280, 5281 and 5282. The map is kept in
`app/.data/`, which git ignores. It writes the skill and memory files you
adopt onto the map, so a change made there is what the next session loads;
`npm run dev` is the same server without writing them.

If 5280, 5281 or 5282 is already taken (another Archipelago, or any other
program), it says which in one line and starts nothing.
`npm run map -- serve` runs a map on free ports instead, and prints where
([Live and dev](live-and-dev.md), "Maps by name").

The map lasts as long as that folder. To try it, anywhere will do; for a
map you mean to keep, clone into a folder you choose and keep, and run the
live copy from there (the README, "Set it up to keep"). The server says so
when it starts in a folder that goes away: the system's temp folder, one an
app made for one session, or a session's own worktree.

## Look around

- The view picker at the top switches views: **Landscape** (the map, home),
  **Activity**, **Shared plan**, **Plugins** and this **Guide**. The
  **Context interface** (what is said to agents) comes with the
  learning loop (`archipelago-loop`), a plugin folder of its own.
- Ctrl+K (⌘K) opens the find line from any view: type a view's name or an
  item's, and Enter goes to it.
- Nothing is locked. Every change is an action, and `history.undo` takes
  any one back.

## Connect your AI tools

A map with no run opens on an empty canvas, with one card: **Connect your
AI tools**. On a map on this computer it is one line to run once in the
checkout:

```
npm run map -- connect --local
```

It gives every AI tool here (Claude Code, the desktop app, Codex, any MCP
client) the relay, in its user-level settings, never in a repository
([relay](../relay/README.md)); `archipelago disconnect` takes it out. A map
elsewhere shows its MCP address instead, with a token where it takes one.
Start a new session, in any folder, and the first run shows as it begins.

The session gets the map's tools, `recall`, `remember`, `forget` and `do`, and
sends the map only those calls and what it put in them. Open **Activity**:
the run appears live, with what it changed. With the learning loop
(`archipelago-loop`) loaded, the **Context interface** shows what the map
said to it and where.
[plugins/claude-code/README.md](../plugins/claude-code/README.md) has the
details.

## Next

Read [Concepts](concepts.md), then [Writing a plugin](writing-a-plugin.md).
