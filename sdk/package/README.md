# archipelago-sdk

Connect your AI tools to an [Archipelago](https://github.com/AlexReiner98/archipelago)
map, and make plugins for one, with only Node 22.18 or later. No clone of
Archipelago needed.

## Connect your AI tools

```
npx archipelago-sdk connect
```

Run it once on each computer, in any folder. It prints a code and opens
app.archipelago.tools (`--host <address>` for another), where you approve
this computer while signed in. Then every AI tool it finds (Claude Code,
Codex, Cursor, Gemini CLI) gets one entry, at user level, that reaches your
account's maps from every folder. Nothing is written into a repository.
Start a new session in the tool afterwards.

```
npx archipelago-sdk status            where this folder's sessions go, and your account's maps
npx archipelago-sdk use <map>         the map sessions reach by default
npx archipelago-sdk disconnect        takes the entries out (--forget: the link too)
```

## Make a plugin

Make a plugin for an [Archipelago](https://github.com/AlexReiner98/archipelago)
map a team shares, try it, check it and test it, with only Node 22.18 or
later. No clone of Archipelago needed.

```
npx archipelago-sdk new my-plugin
cd my-plugin
npm run try      # on an empty map of its own, as a team's map runs it; Ctrl+C stops it
npm run check    # its imports and its types
npm test         # its tests
```

`new` makes a small working plugin, named after its folder: a type, an
action, a check and a view in a box, built from the map's own parts so it
looks like the map. Change it into your own. It also writes `AGENTS.md`
and `CLAUDE.md` for an AI agent working in the folder: use the map's
parts and tokens, and read the UI guide (`guide/ui.md` in the core,
[online](https://github.com/AlexReiner98/archipelago/blob/main/guide/ui.md))
before any work on the view, and the `archipelago-ui` skill for design
work, in `.claude/skills/`. `npm run check` notes a colour or a font of
the plugin's own.

## Your firm's map

A firm's map runs a member's plugin from the firm's **box**, never from your
computer. To see what the box will make of it first:

```
npm run try -- --firm https://<your firm's address>
```

with your token in `ARCHIPELAGO_TOKEN` (make one on the account page). It
reads the firm's map through its `/mcp`, as your Claude Code does, and says
what the box will name the plugin (after its repository) and whether the map
already has actions of that name. It writes nothing there. Then the plugin
runs as `try` always runs it: on a map of its own.

To run it on the firm's map: push the folder to a GitHub repository with
the plugin's name. Then, on the firm's map, click **Add a plugin** on Home
(or **Settings**, then **Plugins**), paste the repository's address and
press **Add**. A private repository asks for access once: **Give access on
GitHub** on its card. After each push it updates by itself within about
ten minutes (its card says "Updates by itself"); **Reload** takes it at
once, and **Keep this version** stops it following.

## Where things go

- The first run of a version copies Archipelago's core to
  `~/.archipelago/core/<version>` (or `$ARCHIPELAGO_HOME/core/<version>`) and
  installs its packages there, with no install scripts. Later runs use it.
- Each AI tool runs the relay from that copy, so it starts with no
  download. A newer version's `connect` moves the tools to its own copy.
- `try` keeps its map in `~/.archipelago/maps/try-<name>`.
- A folder made by `new` runs this same version from its `package.json`
  scripts, so it keeps working the same after a newer one comes out.

The guide's chapter
[Plugins for a shared map](https://github.com/AlexReiner98/archipelago/blob/main/guide/shared-maps.md)
says what a plugin there may use.
