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
- `box.check`: before a change set touching some types is saved, it
  answers `true` or the words of a refusal. A check that doesn't answer in
  time refuses. Undo is never asked.
- To read, watch and call: `graph.read`, `graph.all`, `graph.watch`,
  `types.read`, `action.list`, `action.refusals` and `action.invoke`.
  Every read is bounded ([graph](../spec/graph.md)).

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

1. `npm run map -- plugins new <dir> --shared` makes a small one written
   this way: a type, an action, a check and a `box` view
   ([SDK](../sdk/README.md#for-a-shared-map)).
2. `plugins try <dir> --shared` runs it as a shared map would: its server
   side in a process of its own, given only the keys above, and its views
   as boxes. A line names any entry that injects something else.
3. `plugins check` and `plugins test`: `testMap(…, { shared: true })` holds
   it as a shared map does. Tests are input in, what it records or answers
   out, like any plugin's.
4. Push it to a repository the member can connect. The host fetches it,
   installs it and runs it; the member connects it, reloads it after a
   push, and takes it off.

## What isn't here yet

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
