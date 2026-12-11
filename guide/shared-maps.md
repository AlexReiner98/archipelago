# Plugins for a shared map

A map one person keeps trusts every plugin it loads: they run with the
server's rights ([Trust](trust.md)). A map shared by a team behind a host
can't: one member's plugin would act as everyone. So a shared map takes a
member's plugin **at a distance**: its code runs outside the map, and
reaches it only through a few calls, as the plugin. Used from its view,
it acts for the person looking: it sees what they see and changes what
they may, so on a map that keeps things from some members, each sees in
your view only what they may, and an admin sees everything.
Write it for that from the start, and it runs on your own map too.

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
  `var(--fg)` like any view ([style](../spec/style.md)), and the map's
  parts: `/@box/ui.css` and `/@box/ui.js`, the markup of
  [sdk/ui.ts](../sdk/ui.ts) in plain DOM, so it looks like the map.
- Its calls are the plugin's, never the person's at the page.

## Building one

A member needs only Node 22.18 or later: the SDK package (`archipelago-sdk`,
[sdk/package](../sdk/package/README.md)) brings the core with it.

1. `npx archipelago-sdk new <dir>` makes a small one written this way: a
   type, an action, a check and a `box` view built from the map's parts,
   and an `AGENTS.md` and `CLAUDE.md` for an AI agent working there
   ([SDK](../sdk/README.md#what-new-tells-an-agent)). Its `package.json` runs the
   same version of the package from then on.
2. `npm run try`, in the folder, runs it as a shared map would: its server
   side in a process of its own, given only the keys above, and its views
   as boxes, on an empty map of its own. A line names any entry that
   injects something else.
3. `npm run check` and `npm test`: `testMap(…, { shared: true })` holds
   it as a shared map does. Tests are input in, what it records or answers
   out, like any plugin's.
4. `npm run try -- --firm https://<the host>` reads the firm's map first,
   as you may: through its `/mcp`, with the token from your account page in
   `ARCHIPELAGO_TOKEN`. It says what the firm's box will name the plugin,
   and whether the map has actions of that name already: it recalls the
   map's actions (`type:action`), on a map that serves `do`. It writes nothing
   there: your plugin can't run on the firm's map from your computer.
5. Push the folder to a GitHub repository. The box names a plugin after
   its repository (lowercased, anything but letters, digits and `-` made
   `-`), and its types and actions must start with that name, so name the
   repository as the folder.
6. On the firm's `/box` page, connect the repository. The host fetches it,
   installs it and runs it in the firm's box. Reload it there after each
   push, and take it off there.

With a clone of this repository instead, `npm run map -- plugins new <dir>
--shared` and `plugins try <dir> --shared` do the same, and the folder's
scripts run `archipelago plugins` (`npm link` in the clone).

## What isn't here yet

- **A live watch in a box view.** Read again after each action, or on a
  timer.

## What the map records

- A box view's calls are made as `box:<plugin>`, an agent, on its own
  judgment, for the person at the page (edition 24): the change set names
  them as `for`, they are checked against their rights, and what it makes
  is theirs, as if they made it.
- An action of your plugin asked for a person or an agent (from its view,
  by them, or by a script with their token) is for them all the way: what
  it reads and calls back while it answers is for them too, so it sees what
  they see. Work it does on its own, outside any call, is its agent's
  alone: give that agent a role for what it needs then.
- An action that only a person may decide (it refuses `authority.of:
  "agent"`) is refused to every agent over MCP, and to a box view's calls
  (they are `box:<plugin>`'s; let your own view's through by its actor).
  A person reaches it from an app they linked to the host as acting as
  them (an add-in in their design tool): that app's calls are theirs, `of:
  "human"`, with the app named in the basis, unless it marks one an
  agent's (`x-archipelago-authority: agent`). A computer linked for its
  agents is never a person (spec [memory](../spec/memory.md), "An app
  that acts as its person").
- An action a plugin registers at a distance is credited to whoever calls
  it, with the plugin's id in the change set's header. A host may credit
  what the plugin's own code does to the plugin, on the say of the member
  who added it, so history says which plugin did it and on whose say.
- Undo takes any of it back, as it does any change.
- Every refusal, a check's included, is in `action.refusals`.
