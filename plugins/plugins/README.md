# plugins

The plugins a map was given from the map itself, in the Plugins view or by
an agent ([spec/plugins.md](../../spec/plugins.md), edition 21). Each is
an item of the flavour `plugin`, written only by its actions, so every
change is in history and undo takes it back.

- [index.ts](index.ts), the server side (`plugins`): the flavour and the
  actions `plugins.add { from }`, `plugins.reload { name }` (to its
  source as it is now, whatever was last checked; undo goes back),
  `plugins.remove { name }`, `plugins.state { name, generation, state,
  detail?, go?, runs?, newest? }` and `plugins.list { limit?, after? }`
  (writes nothing; each with `runs`, `newest`, `newer`, `want`).
  It runs nothing itself: whatever runs the map follows the items, and the
  kinds it takes are this entry's config.
  A workspace (`plugins.add { from: "workspace:<name>" }`, edition 31)
  keeps its files on the map: `plugins.write { name, files: [{ path,
  text }] }` writes them (text `null` removes one) as one change set, so
  undo takes a write back; `plugins.files { name, text?, limit?, after? }`
  reads them, each with its hash, and the workspace's `fingerprint`, which
  changes with every write and undo. Whatever runs the map loads each
  write in place.
- [view.ts](view.ts), the page side: a fill of the Plugins view's
  `docs.top`, before the cards. One line to give a repository's address or
  a folder, then each plugin given with how it is going, a link where a
  person must let it go on, and Reload and Remove (Add again, once taken
  off). One whose source has a newer version says so, "A newer version is
  available: 2222222, 3 h ago", is listed first, and its Reload is the
  view's primary button; the top bar says "Update for <name>" on every
  view, one click to here. The foot says what happened ("Updating x from
  1111111 to 2222222"), with Undo. It reads `plugins.list`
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
| `kinds` | `"folder"`, `"repository"`, `"workspace"`: what the map takes plugins from. None (the default here): nothing runs them, so every add is refused and the view shows nothing. |
| `max` | At most this many given and not taken off. Default 8. |
| `origins` | The repositories' hosts it takes. Default `https://github.com`. |
| `help` | Where to read how to make a plugin for this map: a path or an https address. The Add line links it. |
| `runner` | The actor that runs the map's plugins (the hosted box: `agent:box`). Set, only it may call `plugins.state`, since what it says of versions is what following and undo act on. |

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

Versions ([spec](../../spec/plugins.md#versions)): what runs the map says
which commit runs (`runs`) and the newest at the source (`newest`). A
reload moves the generation and takes the pin off, nothing else: what runs
it fetches the default branch as it is now, so a push is taken at once
even when the last check of the source was before it. What runs it
fetches `want`, the pin, else what ran at that generation (`ran`, on the
state item), so undoing a reload fetches the version before. A newest
older than what runs (both dated) isn't a newer version. A version is a commit's hash (`VERSION_ID`): anything else
said is dropped. An agent reloads as a person does, with the rights it was
lent: the owner's AI clients may, an agent lent nothing doesn't see it.

Following ([spec](../../spec/plugins.md#following-the-source)): a plugin
from a repository follows its default branch unless its item says
`follow: false`. `plugins.list` gives `update` when whatever runs the map
should reload it now, and that runner calls `plugins.reload` itself. An
undo of an update is not followed back (`passed`, on the state item);
the next newer version is. `plugins.follow { name, follow }` keeps it on
the version that runs (pinned) or has it follow again (unpinned, taking the
newest at once). The view's row says "Updates by itself" or "Kept on this
version", with one link button to switch.

Tested in `test/plugins.test.ts`, with the schema plugin as on a map: the sources, each action and refusal,
state for the current generation only, and undo of an add after it
started, of a remove and of a reload; a reload to the head, not to a
check from before a push, and its undo back to the one before; no source or version in a reload's input;
an agent's reload on a shared map (the owner's agent, and one lent
nothing); the view's words and the `plugins` tool's lines; following:
told to update when main moves, not after an undo (before and after the
undone version ran), not back to an older newest, kept and followed
again with undo, refused for a folder, cleared by a new source.
