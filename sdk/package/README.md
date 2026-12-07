# archipelago-sdk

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
action, a check and a view in a box. Change it into your own.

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
the plugin's name, connect that repository on the firm's `/box` page, and
reload it there after each push.

## Where things go

- The first run of a version copies Archipelago's core to
  `~/.archipelago/core/<version>` (or `$ARCHIPELAGO_HOME/core/<version>`) and
  installs its packages there, with no install scripts. Later runs use it.
- `try` keeps its map in `~/.archipelago/maps/try-<name>`.
- A folder made by `new` runs this same version from its `package.json`
  scripts, so it keeps working the same after a newer one comes out.

The guide's chapter
[Plugins for a shared map](https://github.com/AlexReiner98/archipelago/blob/main/guide/shared-maps.md)
says what a plugin there may use.
