# bridge

Server capabilities in the browser. [server.ts](server.ts) (Node) serves
`agent.tree`, `exchange.read`, `exchange.watch`,
`action.list`, `action.invoke`, `action.refusals` (edition 13), `graph.read`, `graph.all`, `graph.watch`, `types.read`, `types.mark` (edition 10), `docs.read` and `claim.read` over HTTP and
one event stream; [client.ts](client.ts) (the page) provides the same keys
by calling it. Plugins in the page inject them as if they ran there. The
client's `config.keys` provides only some of them, and `config.actor` names
an agent every `/call` is made as: so the SDK runs a plugin at a distance
on a map's keys and as itself ([sdk/shared.ts](../../sdk/shared.ts)).

- The bridge waits for each of those keys. A plugin from elsewhere (a
  plugin folder's) has it serve one more with `bridge.serve`:
  `serve(key, cap, sync?)`, given the capability it injected, served until
  that plugin unloads. The learning loop's served plugin (archipelago-loop) serves
  `verdict.read`, `profile.read` and `profile.hears` this way. `bridge.serve`
  is this plugin's key, not a spec contract. A page reads the keys as it
  loads (`GET /caps`), so a key served later is there on its next load.

- Calls are made from the server plugin's context intercepted with
  `config.actor`: whoever is at the page acts as that person. Each call
  runs in its actor's scope, so every capability and action it reaches (a
  key served with `bridge.serve` too), and the calls they make, are for that
  actor: `caller.as`, the database's `app.actor` (spec/agent.md, "Who a call
  is for"; `test/identity.test.ts`). It listens on 127.0.0.1, and the runtime's guard
  ([runtime/guard.ts](../../runtime/guard.ts)) refuses another Host and an
  Origin not in `config.origins` (`config.hosts` adds Host values).
- A script or agent calling `POST /call` says who it is with `actor`,
  `{ "id": "agent:<name>", "kind": "agent" }`: the call is made as that
  agent, so its change sets are the agent's and the next run hears that an
  agent changed the map, not a person. Only an agent can be named (an id of
  letters, digits and `. _ : @ / -`): a caller can say it is less than the
  person at the page, never someone else. With no `actor`, it is the page's.
- An agent's `/call` may also say whom it acts for (edition 24, #160):
  `for: "page"`, the person at the page (a box view's call, plugins/box),
  or `ask: { stream, ask }`, the person an action asked of a plugin at a
  distance is for, while it waits for the plugin's answer (the client
  names it on every call made while answering, [asking.ts](asking.ts)).
  The agent acts; the call is for that person (`CallerFor.for`, `caller.as`),
  so it sees what they see and changes what they may. An ask that isn't
  waiting, or is for no one, is refused.
- **A shared map.** Behind a host that signs people in, many people can
  use one map. `config.personHeader` names a header that host sets on every
  request to the signed-in person's id. Each `/call` then acts as
  `person:<that id>`, not as `config.actor`, so the journal names who made
  each change. A `/call` without it, or with an id that isn't one (letters,
  digits and `. _ @ -`), is refused. Set it only where every request comes
  through that host, and the host replaces the header on what it passes on.
  A caller may still name an agent, as above. A `POST /watch` needs the
  person too and runs as them, and only on a stream that person opened
  (`GET /events` with the same header); `/unwatch` likewise. Tested in
  `test/bridge.test.ts`.
- **Where the page finds it.** Behind a host, the page asks for the bridge
  beside its own folder, `../bridge/` from the page ([app/boot.ts](../../app/boot.ts)):
  `/bridge/` for a page at `/app/`, `/m/<map>/bridge/` for one at
  `/m/<map>/app/`. So a host can serve several maps on one origin, each at
  an address of its own, and a person can have them open in several tabs.
- **Sign-in.** A sign-in plugin ([signin](../signin/README.md)) hands the
  bridge a gate with `bridge.signin` (this plugin's key, not a spec
  contract): `use({ who(req), handle(req, res, path) })`, one at a time, and
  `end(person)`, which closes every stream that person opened. With a gate,
  a request the host's header doesn't name is the gate's to name (a session
  cookie); one it names no one for is refused, `{ error, signin: "signin" }`,
  and `GET /caps` answers `signin` too, so the page goes there instead of
  loading. Paths under `/signin` are the gate's own pages.
- **Each person's own exchange.** On a shared map, `exchange.read` and
  `exchange.watch` are served as the asking person's own, through
  `exchange.person` ([spec](../../spec/exchange.md), edition 17): only the
  runs whose fact `person` is theirs, the runs they began. A colleague's
  run is an empty page and never comes down a watch; so is a run with no
  person. Its prompts, tool input and output, replies and checkout stay
  with whoever began it. Naming an agent on the call doesn't change whose
  runs they are. `config.admins` lists the people (by the host's id for
  them) who may read every run, and each must ask every time:
  `everyone: true` beside the `/call` or the `/watch`. Anyone else asking
  so is refused. On one person's own map (no `config.personHeader`, no sign-in gate)
  nothing changes. Tested in `test/bridge.test.ts`.
- A watch takes its callback last; its calls come down the stream.
  `POST /watch` calls a key's `watch` and nothing else (`method: "watch"`,
  `args` a list): every other method goes through `/call`. The
  synchronous reads (`agent.tree.nodes`, `action.list.list`) are copies
  the client keeps fresh by the key's own watch.
- If the stream drops and returns (the server restarted), the client makes
  every watch again and refreshes its copies.
- A stream the browser closes for good (an answer that isn't the stream,
  such as a proxy's 502 while the server behind it restarts) is opened
  again, after `config.retry` ms (1000), doubling to 30 s.
- A copy the server can't read now (it restarts; the hosted door answers
  "the map isn't answering") keeps its old value and is read again, on
  the same wait, until it is: never an unhandled failure, which would end
  a plugin at a distance's process. Its first read, as the client starts,
  is tried 5 times before the client fails.
- The client also provides `bridge.link`, its own key: `state()` is
  `open` while the stream is up and `down` once it errs, and `watch(on)`
  hears each change. The status region shows it (plugins/activity).

## Plugins at a distance

Code that runs outside the map (in a locked box, or a script) can add what
a plugin adds, through the bridge, without running inside the server
([remote.ts](remote.ts)). Off unless the server's bridge has
`config.plugins` (`{ wait?: ms }`, default 3000, at most 30000).

1. Open a stream, `GET /events`; its first message names it. Its id is
   not guessable: whoever holds it answers for the plugin on it.
2. `POST /plugin { stream, id }` connects a plugin named `id` (lowercase
   letters, digits and `-`). A name a loaded plugin or the spec has is
   refused. It becomes a child plugin of the bridge that injects only
   `types.define`, `action.register`, `graph.stage` and `graph.read`:
   never `loader.*`, nor any other key.
3. `POST /plugin/add { stream, kind, def }` adds, under its own name, and
   answers a number for `POST /plugin/drop { stream, n }`:
   - `flavour` or `link`: a `FlavourDef` or `LinkDef` named `<id>.…`
     ([types](../../spec/types.md)).
   - `action`: `{ name, title, doc?, input, output?, readOnly?, destructive? }`,
     named `<id>.…`; the hints (edition 22) are kept only as booleans. When
     it is called, the stream carries `{ ask, kind: "action", name, input,
     actor, authority, reason }`, and the remote answers
     `POST /answer { stream, ask, value?, facts?, refuse? }`: the output,
     the facts written into the call's change set (`[op, id, field,
     value]`, through the write chain like any), or a refusal's words.
   - `check`: `{ name, types }`. Before a change set touching an item of
     one of `types` (1 to 50) is saved, the stream carries `{ ask, kind:
     "check", name, change }` and the map waits `wait` ms. `{ ok: true }`
     lets it pass; anything else is refused, `bridge.refused` with the
     remote's words (`refuse`) or `bridge.no_answer`, `by` the plugin and
     the check. An undo is never asked: anything applied can be undone.
4. Everything it added goes when its stream closes, and with the bridge.

Changes its actions make are credited to whoever called them, with the
plugin's id in the change set's header. Every refusal is recorded by the
action plugin (`action.refusals`), and shown on the action plugin's page
in Plugins. Behind a host that signs people in (`config.personHeader`),
these calls need the person too. Tested in `test/bridge-plugin.test.ts`.

The plugin's own side, the client of this protocol, is the SDK's
([sdk/remote.ts](../../sdk/remote.ts)): `npm run map -- plugins try <dir>
--shared` runs a folder's server side that way, against a map whose
bridge takes plugins at a distance (`app/server.ts --shared`, the tree's
`atDistance`), tested in `test/sdk-shared.test.ts` and
`test/sdk-try-shared.test.ts`.
