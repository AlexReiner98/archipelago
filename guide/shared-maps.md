# Plugins for a shared map

A map one person keeps trusts every plugin it loads: they run with the
server's rights ([Trust](trust.md)). A map shared by a team behind a host
can't: one member's plugin would act as everyone. So a shared map takes a
member's plugin **at a distance**: its code runs outside the map, and
reaches it only through a few calls, as the plugin. Write it for that
from the start, and it runs on your own map too.

## Two ways in

| | Trusted folder | At a distance |
|---|---|---|
| Who adds it | the person who keeps the map (`plugins add`) | a member, through the host |
| Server side | loaded into the server, any key it injects | runs elsewhere; adds through the bridge ([Plugins at a distance](../plugins/bridge/README.md#plugins-at-a-distance), edition 13) |
| Page side | `page` entries, loaded into the page | `box` entries, each in a sandboxed frame ([box](../spec/box.md), edition 14) |
| Credited to | whoever calls its actions | its actions: whoever calls them; its views: the plugin ([below](#what-the-map-records)) |

A host decides which way a map takes plugins. A team's map takes a
member's plugin only at a distance.

## What its server side may use

At a distance, a plugin injects only what the bridge carries for it:

- `types.define`: its own types, named `<plugin>.…`
  ([types](../spec/types.md)).
- `action.register`: its own actions, named `<plugin>.…`. An action
  writes only its own facts (`ctx.write`); `ctx.call` isn't offered.
- A **check**: before a change set touching some types is saved, it
  answers `true` or the words of a refusal. A check that doesn't answer in
  time refuses. Undo is never asked.
- Reads and watches of the graph and the types, and `action.invoke`, as
  the host serves them. Every read is bounded ([graph](../spec/graph.md)).

Nothing else: no `loader.*`, no files, no processes, no network of its
own. A key it asks for that isn't there leaves it inactive. Everything it
added goes when its connection closes: reloaded or taken off.

## What its views may use

A `box` entry in `archipelago.json` is a view in a frame with no origin
of its own, no network and none of the page's cookies or storage:

```json
{ "name": "ideas",
  "server": [{ "id": "ideas", "plugin": "ideas.ts" }],
  "box": [{ "name": "ideas", "slot": "right", "title": "Ideas", "src": "box/ideas.html" }] }
```

- It calls only `graph.read` (`get`, `of`, `links`) and `action.invoke`,
  through `/@box/frame.js` ([plugins/box](../plugins/box/README.md)).
- It gets the style tokens as custom properties, so its sheet uses
  `var(--fg)` like any view ([style](../spec/style.md)).
- Its calls are the plugin's, never the person's at the page.

## Building one

1. `npm run map -- plugins new <dir>` makes a trusted plugin
   ([SDK](../sdk/README.md)). Change its `page` entry into a `box` entry,
   and keep its server side's `inject` to the keys above.
2. `plugins try <dir>` serves its boxes from their own origin, as a
   shared map would, so the views run as they will there.
3. `plugins check` and `plugins test`: tests are input in, what it records
   or answers out, like any plugin's.
4. Push it to a repository the member can connect. The host fetches it,
   installs it and runs it; the member connects it, reloads it after a
   push, and takes it off.

## What isn't here yet

- **A local run at a distance.** `try` loads the server side as a trusted
  folder, so it will run there even if it injects a key a shared map
  won't give it. Check `inject` by hand against the list above.
- **A template for it.** `plugins new` makes the trusted kind.
- **A live watch in a box view.** Read again after each action, or on a
  timer.

## What the map records

- A box view's calls are made as `box:<plugin>`, an agent, on its own
  judgment: never as the person at the page.
- An action a plugin registers at a distance is credited to whoever calls
  it, with the plugin's id in the change set's header. A host may credit
  what the plugin's own code does to the plugin, on the say of the member
  who added it, so history says which plugin did it and on whose say.
- Undo takes any of it back, as it does any change.
- Every refusal, a check's included, is in `action.refusals`.
