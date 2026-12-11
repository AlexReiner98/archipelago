# First run

Everything runs on your own machine, in one process, with no build step.
You need Node 22.18 or later, and an AI tool that speaks MCP (Claude Code,
Codex, Cursor, Gemini CLI, or any other MCP client).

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

- The list at the left switches views. **Home** shows the views your
  plugins add, one for each problem: your books, a shop, a project. At
  the foot, **Settings** holds Plugins, Roles and rules, Your agents and
  History, and **Help** is this Guide.
- The bar at the bottom says when an agent is working, and the newest
  change: click it for History.
- Nothing is locked. Every change is an action, and `history.undo` takes
  any one back.

## Connect your AI

A map with no run opens on an empty canvas, with one card: **Paste this
into your AI**. It holds one prompt. Press **Copy prompt** and paste it into your AI
tool (Claude Code, Codex, Cursor, Gemini CLI). The tool does the rest, and
asks you only where you choose or approve:

1. It connects itself to the map with the published SDK, installing Node
   first if you don't have it. On a map such as
   one on app.archipelago.tools, `npx -y archipelago-sdk@latest connect`:
   a page opens where you approve this computer. On a map on this
   computer, the same with `--local`. Either way every AI tool
   it finds (Claude Code, in a terminal or in the Code tab of the Claude
   desktop app; Codex; Cursor; Gemini CLI) gets the relay, in its
   user-level settings, never in a repository ([relay](../relay/README.md));
   `npx archipelago-sdk disconnect` takes it out.
2. It asks what you'd like the map to do, and makes your first plugin for
   it with `npx archipelago-sdk new`, in a folder you keep code in.
3. It puts the plugin on your map: added to the map on this computer, or,
   on a hosted map, pushed to a GitHub repository (it asks first) that you
   add on the map: **Add a plugin** on Home (or **Settings**, then
   **Plugins**), paste the repository's address, **Add**.

The prompt is plain text: you can follow it by hand too. A chat app
(claude.ai, ChatGPT), which can't run commands, is told by it to have you
add the map's `/mcp` as a custom connector instead: on claude.ai under
Settings, Connectors, **Add custom connector** (it is then in every Claude
app), and on ChatGPT (Business, Enterprise or Edu, on the web) under
Plugins, **Add custom MCP server**. ChatGPT calls without an MCP session,
so its calls are made as your standing run. Any other MCP client can run
the relay by hand, over stdio: `node <the checkout>/relay/relay.ts`.

Start a new session, in any folder, and the first run shows as it begins.

The session gets the map's tools: `recall`, `remember`, `forget`, `do` (an
action `recall` found, its input fitting the schema recall gave) and
`plugins` (what each plugin adds), with `code` where it is turned on and
the learning loop's `words` where that loads. It sends the map only those
calls and what it put in them. Open **Settings**, **History**: the run appears live,
with what it changed. With the learning loop (`archipelago-loop`) loaded,
the **Context interface** shows what the map said to it and where.
[plugins/claude-code/README.md](../plugins/claude-code/README.md) has the
details.

## Next

Read [Concepts](concepts.md), then [Writing a plugin](writing-a-plugin.md).
