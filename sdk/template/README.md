# my-plugin

An Archipelago plugin: plants, and when each was last watered. It is a
sample to change into your own.

| File | What it is |
|---|---|
| [archipelago.json](archipelago.json) | What a map loads: the server side and the page side |
| [server.ts](server.ts) | What a plant is, and the action that waters one |
| [view.ts](view.ts) | The **Plants** view |
| [plant.ts](plant.ts) | What both sides know |
| [test/](test/plugin.test.ts) | Its tests, on a map in memory |

In this folder, with the core's `archipelago` command:

```
archipelago plugins try .      # on an empty map of its own; Ctrl+C stops it
archipelago plugins check .    # its imports and its types
archipelago plugins test .     # its tests
```

Without that command, run the same in the core's checkout, with the path
of this folder: `npm run map -- plugins try <this folder>`.

After a fresh clone, run `plugins check` once. It writes `.archipelago/`,
which says where the core is on this computer: an editor needs it to find
the types. Git ignores it.
