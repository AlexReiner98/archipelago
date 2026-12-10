# Writing a plugin

A plugin is one module whose default export is a `Plugin`
([runtime/core.ts](../runtime/core.ts)). The same source runs on Node and
in the browser, with no build.

## In a folder of your own

The quickest start is the [plugin SDK](../sdk/README.md). It makes a small
working plugin in a folder of its own, outside this repository, with only
the files you change and nothing to install:

```
npm run map -- plugins new ../plants      # an action, a view and a test
npm run map -- plugins try ../plants      # on an empty map of its own
npm run map -- plugins try ../plants --seed some   # with made-up data (try.ts)
npm run map -- plugins check ../plants    # its imports and its types
npm run map -- plugins test ../plants     # its tests
```

Its code imports the SDK and the spec by package name
(`archipelago/sdk/page.ts`, `archipelago/spec/graph.ts`). What follows is how
a plugin works, wherever it is kept, and how one in this repository is
written.

## The smallest one

```ts
import type { Context, Plugin } from "../../runtime/core.ts";

const hello: Plugin = {
  id: "hello",
  about: "Says hello: an example.",
  category: "views",
  inject: ["slot.fill"],
  apply(ctx: Context) {
    ctx.get("slot.fill").fill({ slot: "left", name: "hello", title: "Hello", view: () => "Hello" });
  },
};

export default hello;
```

`about` is one plain sentence for a person; the Plugins view shows it, and a
test holds every plugin to having one. `category` is where the Plugins view
lists it: `views`, `kinds`, `agents`, `data`, `apps`, `look` or `system`
([the docs plugin](../plugins/docs/README.md#the-plugins-view)).

## Load it

In a folder of your own, `archipelago.json` says what loads: its `server`
and `page` entries, each a module of the folder (`plugins new` writes one;
[SDK](../sdk/README.md)). The rest of this section is for a plugin in this
repository.

Add an entry to the config tree: `pageTree()` in
[app/page-tree.ts](../app/page-tree.ts) for the page (the server serves it
to the page), `serverTree()` in [app/tree.ts](../app/tree.ts) for the
server. A new entry is read when the server starts; on dev the runtime
reloads the plugin as you edit it. The `examples/` folder of archipelago-apps has
two to copy, off until turned on.

A plugin that isn't the core's, such as an app built on the map, can live
in a repository of its own: a plugin folder, loaded with `--plugins <dir>`
([runtime](../runtime/README.md), "Plugin folders"), which dev reloads as
you edit too. It reaches this
repository only through the spec and the [SDK](../sdk/README.md), imported
by package name. `plugins check` holds one made with the SDK to that. A
plugin for a map a team shares is written for the other way in, at a
distance ([Plugins for a shared map](shared-maps.md)).

## What it may do

- Ask for what it uses in `inject`, and nothing else. A key nothing
  provides keeps it inactive, never broken.
- Change the map only through an action it registers
  ([action](../spec/action.md)), so every change is recorded and can be
  undone. A UI never writes directly. Its action makes the change with the
  items plugin's own (`items.create`, `items.set`, where `null` clears a
  field, `items.link`: [items](../plugins/items/README.md)).
- If it does something outside the map (writes a file, starts a process or
  sends anything to another service), it lists that in `effects`, with
  whether undo takes it back ([effect](../spec/effect.md), proposed edition
  13). The Plugins view shows the list even while the plugin is off.
- Read the graph or the exchange in bounded pages: ids given, or a limit
  and a cursor. There is no count: to count past a page (how many are
  overdue), read page by page up to a cap you choose and say "2,000 or
  more" past it, or keep the count on an item the plugin's actions update.
- If it needs only a few types, it can read with `graph.scoped` (proposed
  edition 13, so it can still change) instead of `graph.read`. Each read is
  recorded, and refused unless its type is granted to the plugin, as none
  is to begin with ([graph-scope](../plugins/graph-scope/README.md)).
- Style with the shared tokens only ([style](../spec/style.md)).

## Ship it

- Its tests, in `test/<plugin>.test.ts`: input in, what it records or
  answers out.
- A README in its folder: what it is for, what it adds, its rules. The
  Guide shows it beside the plugin's page.
- `npm run check` and `npm test` pass.
