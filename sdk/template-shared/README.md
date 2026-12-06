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
| [box/plants.html](box/plants.html) | The **Plants** view, in its frame, with [plants.js](box/plants.js) and [plants.css](box/plants.css) |
| [plant.ts](plant.ts) | The type's name |
| [test/](test/plugin.test.ts) | Its tests, on a map in memory, as a team's map holds it |

In this folder, with the core's `archipelago` command:

```
archipelago plugins try . --shared   # on an empty map of its own, at a distance; Ctrl+C stops it
archipelago plugins check .          # its imports and its types
archipelago plugins test .           # its tests
```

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

After a fresh clone, run `plugins check` once. It writes `.archipelago/`,
which says where the core is on this computer: an editor needs it to find
the types. Git ignores it.
