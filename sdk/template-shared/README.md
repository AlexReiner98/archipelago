# my-plugin

An Archipelago plugin for a map a team shares: plants, and when each was
last watered. It is a sample to change into your own.

A team's map runs a member's plugin **at a distance**: its server side
outside the map, reaching it through the bridge, and its view in a
sandboxed frame. This one is written for that, so it runs the same on a
team's map and on your own (the guide's chapter "Plugins for a shared map", in the core's `guide/shared-maps.md` and its Guide view).

| File | What it is |
|---|---|
| [archipelago.json](archipelago.json) | What a map loads: the server side, and the view as a `box` |
| [server.ts](server.ts) | What a plant is, the action that waters one, and a check the map keeps |
| [box/plants.html](box/plants.html) | The **Plants** view, in its frame, with [plants.js](box/plants.js): built from the map's parts (`/@box/ui.js`, `/@box/ui.css`), no styles of its own |
| [plant.ts](plant.ts) | The type's name |
| [test/](test/plugin.test.ts) | Its tests, on a map in memory, as a team's map holds it |
| [AGENTS.md](AGENTS.md), [CLAUDE.md](CLAUDE.md) | How an AI agent works here: the map's parts and tokens, a design brief, and the impeccable skill for UI work |

In this folder:

```
npm run try      # on an empty map of its own, at a distance; Ctrl+C stops it
npm run check    # its imports and its types
npm test         # its tests
```

`npm run try -- --firm https://<your firm's address>` first reads your
firm's map with your token (`ARCHIPELAGO_TOKEN`, from its account page),
and says what the firm's box will name this plugin. It writes nothing
there.

To run it on your firm's map, push this folder to a GitHub repository
named `my-plugin`. Then, on the firm's map, click **Add a plugin** on Home
(or **Settings**, then **Plugins**), paste the repository's address and
press **Add**. A private repository asks for access once: **Give access on
GitHub** on its card. After each push it updates by itself within about
ten minutes (its card says "Updates by itself"); **Reload** takes it at
once, and **Keep this version** stops it following.

## What it may use

- **Its server side** injects only what a team's map gives a plugin at a
  distance: `graph.read`, `graph.all`, `graph.watch`, `types.read`,
  `action.list`, `action.refusals`, `action.invoke`, and to add to the
  map, `types.define`, `action.register` and `box.check`. `try --shared`
  says when it injects anything else, and `testMap(…, { shared: true })`
  refuses it.
- **Everything it adds** is named after it: `my-plugin.…`.
- **Its actions** write their own facts with `call.write`: at a distance
  there is no `call.call`.
- **Its view** calls only `graph.read` (`get`, `of`, `links`) and
  `action.invoke`, through `/@box/frame.js`, as the plugin. It has no
  network and no live watch: it reads again after each action and on a
  timer.
- **Its look** is the map's: the parts in `/@box/ui.js` and their sheet,
  `/@box/ui.css`, with the page's colours and typeface, so it follows the
  map's theme. `npm run check` notes a colour or font of its own.

After a fresh clone, run `npm run check` once. It writes `.archipelago/`,
which says where the core is on this computer: an editor needs it to find
the types. Git ignores it.
