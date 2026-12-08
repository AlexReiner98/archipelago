# plugins

The plugins a map was given from the map itself, in the Plugins view or by
an agent. Edition 21, proposed (#122). Types: [plugins.ts](plugins.ts).

A map of one's own adds a plugin folder from the command line, and a host
runs plugins its own way. Neither was a declared action, so neither was in
the map's history, and the Plugins view could add nothing. Here a plugin
given is an **item on the map**, and every change to it goes through an
action:

- Each is an item of the flavour `plugin` (base `record`): its `name`,
  `source` (a folder or a repository's address; not `from`, which would
  make it a link), `by` (who gave it),
  and `generation`. How it is going (`state`, `detail`, `go`, for a
  generation) is an item of its own, of the flavour `plugin-state`, whose
  `plugin` is the plugin item's id.
- Given and not taken off, it is `current`; taken off, `superseded`.
- **Whatever runs the map follows the items**: it fetches or reads each
  current one and starts it, starts it again when its `generation` moves,
  and stops one that is superseded or gone. It says how each is going with
  `plugins.state`. A map with nothing that follows them takes none
  (`kinds` is empty), and the Plugins view offers no way to add one.

A format, not a capability: nothing is injected, as with [box](box.md).

## The actions

Registered by the plugin that keeps the items. Each is recorded like any
action, with its actor and authority.

| Action | Input | What it does |
|---|---|---|
| `plugins.add` | `{ from }` | Gives the map a plugin. `from` is a folder or a repository's address, of a kind the map takes. Its name is the folder's or the repository's, made a plugin's name (`PLUGIN_NAME`). Refused in words: a kind the map doesn't take, a name another source has, as many as the map runs. One taken off under that name from the same source comes back, a generation on. |
| `plugins.reload` | `{ name }` | A generation on: what runs it fetches or reads it again and starts it again. |
| `plugins.remove` | `{ name }` | Takes it off (`superseded`): it stops, and what it added (types, actions, checks, views) goes with it, as when any plugin unloads. |
| `plugins.state` | `{ name, generation, state, detail?, go?, goWords? }` | Whatever runs it says how it is going: `installing`, `running`, `failed` or `stopped`, with why in words. Refused for an older generation. |
| `plugins.list` | `{ limit?, after? }` | Writes nothing: `{ kinds, help?, items, next? }`, the plugins given a page at a time (`LIMIT_MAX`), each as `Given`. `help` is where to read how to make a plugin for this map, when what runs it gives one (the Add line links it). |

## Undo

Undo takes a change back as any other: the item moves back, and what runs
the map follows it. Undoing an add takes the plugin off, undoing a remove
gives it back, undoing a reload starts it once more. `plugins.state` writes
on the `plugin-state` item, never the plugin's, so an add can be undone
after the plugin started: what was said of it stays, of an item now gone. What a plugin did outside the
map while it ran is not undone ([trust](../guide/trust.md)).

## Waiting on a person

A plugin that can't go on without a person (a private repository, which
needs the host's sign-in with GitHub) is `failed` with a `detail` that
says so and a `go`, the address where they let it, with `goWords`, what
its button says (60 characters at most; absent, "Let it go on"). The view
shows it as waiting on them, not as broken: the detail in plain words, and
the way on as the card's one button, opened beside the map. Once they
have, what runs it tries again by itself, and the view reads again as soon
as the person comes back to it.
