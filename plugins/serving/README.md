# serving

Which code and which map a server is, so two servers never look the same in
the browser. The top bar shows one fact at its end, the map in words:
**live · current**, ticked, or **try · not current** (a server without a
name shows its port). Its tooltip has the commit (`+` when the checkout has
changes not committed), the checkout, the whole path and the port. A map served here by
name also says whether it is the current one (the switch, `npm run map --
use`): **current** after its name when it is; when it isn't, the line turns
the failed colour and its title names the map sessions report to instead.
It is asked again whenever the page comes back into view.

| File | Runs | What it is |
|---|---|---|
| [index.ts](index.ts) | server | `serving.about`: `{ map, commit, checkout, port, folders, hot, switch }`. `switch.current` is the map the switch names, and `hot` is, for each plugin folder, why the server or the page server doesn't watch it, the server's last reload and what is wrong there. Both are read at each call. Read only. Config `map`, `commit`, `checkout`, `port`, `folders`, `hot`, `sayCurrent`, set by [app/tree.ts](../../app/tree.ts); behind a host there is no `checkout`, no `folders`, no `hot` and no `switch` |
| [view.ts](view.ts) | page | Fills `top` with the line (`lineOf`), and `docs.list` with "Plugin folders" (`foldersOf`): each plugin folder loaded and its path, where the list came from (`--plugins`, `ARCHIPELAGO_PLUGINS`, or remembered by the map), and each named folder that didn't load, with why. Each loaded folder says whether it is watched (`hotOf`), and below it, for the server and for this page, the last reload and what is wrong. Config `hot`, filled in by [app/boot.ts](../../app/boot.ts) on the entry the server serves, is this page's own reloads. It asks again after each change on either side. Injects `action.invoke`, `slot.fill` |

A folder is "watched" only while both its watchers run. When one side's
stops, or never started, it says which side and why. With hot reload off, it
says so and claims nothing else. Another open page isn't asked: each page
shows its own reloads
([runtime](../../runtime/README.md#editing-a-plugin-folder)).

A map is served by name with `app/server.ts --map` (`npm run map`,
[guide/live-and-dev.md](../../guide/live-and-dev.md), "Maps by name").
