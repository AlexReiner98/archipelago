# plugins

The plugins a map was given from the map itself, in the Plugins view or by
an agent ([spec/plugins.md](../../spec/plugins.md), edition 21). Each is
an item of the flavour `plugin`, written only by its actions, so every
change is in history and undo takes it back.

- [index.ts](index.ts), the server side (`plugins`): the flavour and the
  actions `plugins.add { from }`, `plugins.reload { name }`,
  `plugins.remove { name }`, `plugins.state { name, generation, state,
  detail?, go? }` and `plugins.list { limit?, after? }` (writes nothing).
  It runs nothing itself: whatever runs the map follows the items, and the
  kinds it takes are this entry's config.
- [view.ts](view.ts), the page side: a fill of the Plugins view's
  `docs.top`, before the cards. One line to give a repository's address or
  a folder, then each plugin given with how it is going, a link where a
  person must let it go on, and Reload and Remove (Add again, once taken
  off). The foot says what happened, with Undo. It reads `plugins.list`
  every few seconds while it shows; a map that takes none shows nothing.
  Where the map takes plugins, it also puts an **Add a plugin** tile last
  on Home (the views plugin's `views.add`): one click to this line, the
  cursor in its field, so nobody has to know it is under Settings.

```js
// the server's entry, on a host whose box runs repositories
{ id: "plugins", plugin: "plugins/plugins/index.ts", config: { kinds: ["repository"], max: 8 } }
```

| Config | |
|---|---|
| `kinds` | `"folder"`, `"repository"`: what the map takes plugins from. None (the default here): nothing runs them, so every add is refused and the view shows nothing. |
| `max` | At most this many given and not taken off. Default 8. |
| `origins` | The repositories' hosts it takes. Default `https://github.com`. |
| `help` | Where to read how to make a plugin for this map: a path or an https address. The Add line links it. |

A plugin's name is the repository's or the folder's, lowercased, with
anything but letters, digits and `-` made `-`. One name is one source:
another under a name that runs is refused until that one is taken off.

What runs the map says how each is going (`installing`, `running`,
`failed`, `stopped`) for the generation it runs; a word for an older one
is refused, so a slow report never covers a reload. It is written on an
item of its own (`plugin-state`, its `plugin` the plugin item's id), never
the plugin's, so an add can be undone after the plugin started.

The source is the field `source`, not `from`: a `from` makes an item a
link, and the schema holds such a change back.

This repository has nothing that follows the items: a map of one's own
still adds a folder with `npm run map -- plugins add <dir>`. The hosted
server's plugin box follows them, for repositories.

Tested in `test/plugins.test.ts`, with the schema plugin as on a map: the sources, each action and refusal,
state for the current generation only, and undo of an add after it
started, of a remove and of a reload.
