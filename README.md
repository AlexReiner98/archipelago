# Archipelago

**A live context layer shared by a team and its AI agents, built from
swappable plugins.** Every change is recorded, attributed and reversible, so
you can build on it while it's in use.

https://github.com/user-attachments/assets/33d78d55-55c4-43cb-be13-d03aef9581a8

## What it is

- **The map**: one typed graph of items and links, the same for a person and
  an agent, and shown in the views plugins add for each problem. Plugins declare the kinds of item and
  link ([types](spec/types.md)).
- **One way to change it**: every change, whoever makes it, goes through a
  declared action. History keeps each change set whole, and any change to
  the map can be undone ([what undo doesn't cover](guide/trust.md)).
- **Agents use the same tools you do**: its MCP server gives an agent the
  map's actions and queries, and records what it was told and what it did.
- **Plugins all the way down**: the graph, the schema, history, views and the
  page itself are plugins, added and removed while it runs. An agent can add
  one without knowing the whole codebase ([Concepts](guide/concepts.md)).
  Inspired by DeepSeek Harness.

## What it is for

A base to build on: model a domain as types, then add the views and tools
that work on it. Each of these is a plugin on the same map:

- **Plans, decisions and rules**: kept as items and links you and your agents
  both read and change.
- **The shared plan**: agents working on one repository hold the files
  they write, and wait for each other, on the map.
- **The learning loop** ([archipelago-loop](https://github.com/AlexReiner98/archipelago-loop)), a plugin folder of its
  own: the Context interface (each Claude Code session, live or replayed, on
  the tree of what the map told it, where, and whether it worked), context
  filters that decide what a session is told, and the nodes that grow and
  retire from what worked.

More is coming over the next weeks, built on the map in the open.

## Quickstart

- [Node.js](https://nodejs.org/) 22.18 or later (it runs the TypeScript
  directly and keeps the map in Postgres, run in-process by PGlite or on a
  server; no build step).
- An AI tool that speaks MCP, such as
  [Claude Code](https://docs.claude.com/en/docs/claude-code), to connect an
  agent to it.

```
git clone https://github.com/AlexReiner98/archipelago.git
cd archipelago
npm install
npm run serve
```

Open http://127.0.0.1:5280/app/ (or http://127.0.0.1:5280/, which sends
you there). The map is kept in `app/.data/`, which git ignores. If 5280 is
already taken, it says so in one line and starts nothing;
`npm run map -- serve` runs on free ports instead. That is enough to try
it; for a map you mean to keep, set it up as below.

## Set it up to keep

The live map is kept in `~/.archipelago/maps/live/`, and the code that
serves it in a worktree beside your clone. Where the clone lives is your choice: clone into a
folder you keep, such as the one you keep code in. Not the system's temp
folder, a folder an app made for one session, or a Claude Code session's
own worktree (`.claude/worktrees/`): those go away with the session, and
the live code with them. `npm run serve` says so
when it starts in one (its map, in `app/.data/`, would go too), and
`live:setup` refuses one.

Then run the live copy, the one your AI tools reach:

```
cd <the folder you chose>/archipelago
npm install
npm link                  # once: the archipelago command, from any folder
archipelago               # map live set up and running, its page open
npm run map -- connect --local   # once: every AI tool on this computer reaches your maps
```

`archipelago` is safe to run any time, from any folder you work in: it
sets live up and starts it only when needed, and opens the page; until
your AI tools have the relay, it says the line that gives it to them. It
writes nothing into the folder you are in. After a restart, run it again.
Its steps, one at a time:

```
npm run live:setup        # once: a worktree at main beside this one (../archipelago-live)
npm run live:start        # map live, detached: it outlives the terminal; also live:stop, live:status
```

Plugins kept in a folder of their own, such as the learning loop
(`archipelago-loop`), are added to live once and come back on every start:

```
npm run map -- plugins add <the loop's folder> --map live
npm run live:stop; npm run live:start
```

`live:status` and the page's Plugins view say which folders are loaded
([Live and dev](guide/live-and-dev.md), "Plugin folders").

Open the address `live:start` prints (any free port; `live:status` says it
again). Live runs a fixed commit with hot reload off, keeps its map in
`~/.archipelago/maps/live/`, outside any checkout. Its empty map shows
the prompt that sets up your AI tools, which runs the connect line in the
checkout you set it up from (this one, not its own worktree). Edit and test here
(`npm run dev` on 5280 never touches live), and move live to new code with
`npm run promote` ([Live and dev](guide/live-and-dev.md)).

**If an agent sets it up for you,** these are its steps: it asks you where
your map should live before it clones anything (your choice, not its),
never works in a folder that goes away, starts live, adds the plugin
folders you keep (`npm run map -- plugins add <dir> --map live`), and
connects your AI tools with `npm run map -- connect --local` (the page's
prompt runs the same). Your next session then reaches the map from any folder.

## Connect your AI tools

The empty map shows one prompt. Copy it and paste it into your AI tool (Claude Code, Codex, Cursor, Gemini CLI). The
tool connects itself to the map, then helps you make your first plugin and
put it on the map, asking you only where you choose or approve.

What it runs, if you'd rather run it yourself: on this computer,
`npx archipelago-sdk connect --local`, once, from any folder (in this
clone, `npm run map -- connect --local` is the same). It gives every AI tool it
finds (Claude Code, in a terminal or in the Code tab of the Claude desktop
app; Codex; Cursor; Gemini CLI) the relay, at user level, which reaches the
maps served here ([relay](relay/README.md)). `npx archipelago-sdk
disconnect` takes it out again (`archipelago disconnect` once you've run
`npm link`). Then start a new session, in any folder. Any other MCP client
can be given the relay by hand, over stdio: `node <this folder>/relay/relay.ts`.

**A map on app.archipelago.tools** (yours, or your firm's) needs no clone,
only Node 22.18 or later. Its prompt runs this once on your computer, in
any folder:

```
npx archipelago-sdk connect
```

It prints a code and opens the site, where you approve this computer while
signed in (`--host <address>` for a map served elsewhere). Then it gives
every AI tool it finds the relay, as above, reaching your account's maps;
`npx archipelago-sdk status` says where each folder goes, and
`npx archipelago-sdk disconnect` takes it out. The first run copies the
relay to `~/.archipelago/core/<version>` (once per version), and each tool
runs it from there.

**A chat app** (claude.ai, ChatGPT) reaches a map served on the internet,
such as one on app.archipelago.tools, as a custom connector, with no relay:

- **claude.ai** (any plan; Free allows one): Customize, Connectors, then
  **+ Add**, **Add custom connector**, with the address
  `https://app.archipelago.tools/mcp` (your host's `/mcp`), and sign in when
  it asks. On a Team or Enterprise plan an Owner adds it under Organization
  settings, Connectors, and each member connects. A connector added there
  is in every Claude app: the Claude desktop app, mobile and Claude Code.
- **ChatGPT** (Business, Enterprise or Edu, on the web): Plugins, the plus
  button, **Add custom MCP server**, with the same address, then
  **Create as a plugin**. Developer mode isn't needed. ChatGPT calls
  without an MCP session; each call is made as your standing run, so
  `recall` and `do` work as they do from any other tool.

Either app reaches the server from its own cloud, at a public HTTPS
address (claude.ai only on port 443), so a map on your own computer, on
`127.0.0.1`, can't be added.

The session gets the map's tools: `recall`, `remember`, `forget`, `do` (an
action `recall` found, its input fitting the schema recall gave) and
`plugins` (what each plugin adds), with `code` where it is turned on and
the learning loop's `words` where that loads. Each call shows in Activity
live (with the
[learning loop](https://github.com/AlexReiner98/archipelago-loop) loaded,
the Context interface shows what it was told too). Give it something to
keep:

> Plan the next release of this project, and remember each step on the
> map, linked in the order they depend on each other.

The steps appear in **Settings**, **History** as the agent remembers them.
[First run](guide/first-run.md) has more.

## Your data

- Everything stays on your machine. Your AI tools reach your own server on
  `127.0.0.1` through the relay, and the server calls nothing outside it:
  no telemetry, no account.
- The map is kept in `~/.archipelago/maps/<name>/` (`app/.data/` for
  `npm run serve`). Delete that folder and the map is gone.
- What a connected tool sends the map is only its calls of the map's tools
  and what it put in them: never your files, prompts or its other work.
- Nothing is written into a repository. Connecting writes the relay into
  each AI tool's user-level settings and keeps everything else in them (the
  [learning loop](https://github.com/AlexReiner98/archipelago-loop), when
  loaded, also writes the skill and memory files adopted onto the map).
  `npm run dev` writes none of them.

## How it is built

- It gives each agent what it needs and the actions it can take, and records
  both, with everything the agent does.
- What works is kept. What doesn't is retired.
- Its types, rules, views and interface are plugins, added and removed while
  it runs, without residue.
- Every part sits behind a versioned contract ([spec/](spec/README.md)) and
  can be replaced.

One process ([app/server.ts](app/server.ts)) runs the server's plugins and the
page's dev server; the page's own plugins are `pageTree()` in [app/tree.ts](app/tree.ts), which
the server serves to [app/boot.ts](app/boot.ts). A host that serves the page
beside pages of its own gives the frame links to them in that tree
([frame](spec/frame.md), "The host's links").
The [guide](guide/README.md) walks through the concepts and how to write a
plugin. To write one for a map your team shares, with only Node and no
clone, `npx archipelago-sdk new <dir>` ([Plugins for a shared map](guide/shared-maps.md)).

## Status

Early. The graph and its plugins are the first build; the **Context
interface** for Claude Code is in the [learning loop](https://github.com/AlexReiner98/archipelago-loop). More plugins follow in the open, each a new thing built
on the same map.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). To change Archipelago itself while your
own sessions keep reporting to a stable copy, see
[Live and dev](guide/live-and-dev.md). Plugins are code that runs with the
server's rights, so only load plugins you trust ([Trust](guide/trust.md));
security reports go through [SECURITY.md](SECURITY.md).

## Licence

MIT
