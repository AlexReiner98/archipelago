# The spec

The interfaces plugins talk through. Any plugin can be replaced; these can't
be changed silently. Each contract is a TypeScript module (the types) and a
short doc.

<!-- contracts: written by scripts/contracts.ts from the spec -->
This is **edition 24**. A capability that came after edition 1 shows the edition it came in.

| Contract | Capabilities | What it is |
|---|---|---|
| [graph](graph.md) | `graph.read` `graph.watch` `graph.stage` `graph.commit` `graph.all` (12) `graph.scoped` (13) `graph.reads` (13) `graph.forget` (15) `graph.sight` (18) | The graph plugin stores items and links. |
| [action](action.md) | `action.register` `action.list` `action.invoke` `action.attest` (11) `action.refusals` (13) `action.guard` (20) `action.hints` (22) `action.may` (22) | Every change goes through a declared action, whether a person or an agent makes it. |
| [agent](agent.md) | `agent.node` `agent.tree` `agent.run` `agent.facts` (5) `agent.gate` (5) | Everything the map says to an agent and everything the agent does passes through one service. |
| [exchange](exchange.md) | `exchange.append` `exchange.read` `exchange.watch` `exchange.person` (17) | One event for each thing that passes between the map and an agent. |
| [slot](slot.md) | `slot.declare` `slot.fill` `slot.read` `slot.arrange` (8) | How the UI is put together out of plugins. |
| [scene](scene.md) | `layout.region` `scene.layer` `scene.view` | How large graphs are drawn. |
| [here](here.md) | `here.declare` `here.read` `here.set` | What is being looked at, now. |
| [types](types.md) | `types.define` `types.read` `types.mark` (10) `types.acyclic` (11) | What kinds of item and link the map holds. |
| [profile](profile.md) | `profile.read` (5) `profile.hears` (11) | Not every node fits every run. |
| [loader](loader.md) | `loader.tree` (7) `loader.entries` (13) | The config tree as a capability. |
| [vault](vault.md) | `vault.seal` (15) `vault.forget` (15) `vault.forgotten` (15) `vault.store` (15) | Content is sealed per item, so an item can be forgotten while the change set log stays add-only, and every store of a map is encrypted at rest. |
| [share](share.md) | `share.can` (18) `share.condition` (20) | Who may see and change what on a map. |
| [box](box.md) | (a format) | A plugin's page code the map doesn't trust, in a sandboxed frame. |
| [changeset](changeset.md) | (a format) | A change, written in full. |
| [effect](effect.md) | (a format) | What a plugin does outside the map, declared so it can be shown before it happens. |
| [frame](frame.md) | (a format) | The page around the canvas. |
| [memory](memory.md) | (a format) | The four tools any AI client reaches a map through. |
| [plugins](plugins.md) | (a format) | The plugins a map was given from the map itself, in the Plugins view or by an agent. |
| [style](style.md) | (a format) | The look every view shares. |

<!-- /contracts -->

[common.ts](common.ts) holds the shared words; [index.ts](index.ts) puts
every capability's key and type in one map for a runtime to declare.

Decided: panels are Preact, the graph is one WebGL2 scene
surface, and the spec owns the six places of edition 1 and edition 2's
`skill:` and `memory:`, where the map speaks through the files it writes.
Edition 3 adds the place `compact` and the person's acts, `decision` and
`notice` ([agent](agent.md)). Edition 4 says a node's same words once per
context (`repeat`, `again`). Edition 5 adds a run's facts and gates
([agent](agent.md)), and the read side of profiles ([profile](profile.md)).
Edition 31, proposed and not accepted yet (decided 18 Dec 2026), adds
workspaces to plugins given ([plugins](plugins.md) "Workspaces"): a plugin
whose files are items on the map (`plugin-file`), written and removed by
`plugins.write` as one change set and read by `plugins.files`, with a
`fingerprint` that changes with every write and every undo. Whatever runs
the map loads each write in place, at once, and undo takes it back.
Edition 30, proposed and not accepted yet (#200), lets a box opt in to
opening a link in a new tab ([box](box.md) "Opening a link"): a box that
says `"links": true` has `allow-popups allow-popups-to-escape-sandbox` in
its frame's `sandbox` and its page's, so a link it shows with
`target="_blank"` opens an ordinary page in a new tab; never
`allow-top-navigation` or `allow-same-origin`, and `connect-src` stays
`'none'`. The views menu says the view can open web pages in a new tab.
Edition 29, proposed and not accepted yet (decided 10 Dec 2026), lets an
app a person drives act as them over MCP ([action](action.md) "Who is
calling", [memory](memory.md) "An app that acts as its person"): where a
host in front says a request comes from an app its person linked to act as
them, the session's calls carry the person's authority (`of: "human"`) and
are for them (`for`), with the session's agent as actor and the app named
in the basis and the run's fact `app`. A request may mark its calls an
agent's (`x-archipelago-authority: agent`), and then they are. Nothing
else changes, and nothing lets an agent's own token act as a person.
Edition 28, proposed and not accepted yet (#171), drops the field kind
`id` ([types](types.md) "Fields refer to nothing"): an item refers to
another only by a link. The broker refuses a base, flavour or kind of link
that declares an `id` field (`types.field_kind`), and the schema's check
of one goes; `id` stays in `FieldKind` as accepted, retired. A plugin with
an `id` field moves it to a kind of link first.
Edition 27, proposed and not accepted yet (#170), lets a box opt in to
saving a file ([box](box.md) "Saving a file"): a box that says
`"download": true` has `allow-downloads` in its frame's `sandbox` and its
page's, so a file it made is saved; nothing else changes, and the views
menu says the view can save files.
Edition 26, proposed and not accepted yet (#172), adds a box view's state
([box](box.md) "A view's state"): the page keeps what a person had in
progress in a view, set and read with two messages, so the view's next
version takes it up when its plugin reloads; it is never written to the map.
Edition 25, proposed and not accepted yet (#164), lets a box opt in to
WebAssembly ([box](box.md) "WebAssembly"): a box that says `"wasm": true`
is served with `'wasm-unsafe-eval'` in its `script-src`, and nothing else
changes; the views menu says the view runs it.
Edition 24, proposed and not accepted yet (#160), makes a box's call for
the person at the page ([box](box.md)): a plugin used from its view acts
for them, with their sight and rights, and a change set names them as
`for` (`CallerFor.for`, `HeaderFor.for`, [agent](agent.md) "Who a call is for");
an action asked of a plugin at a distance for a person is for them while
it answers, and one asked by an agent for no person is for that agent, with
its sight and rights. It replaces edition 23's "seen by both".
Edition 23, proposed and not accepted yet (#155), adds a box's read seen
by both ([box](box.md)): a box view's read gives only what the plugin sees
that the person at the page sees too, so on a map that enforces sight a
member sees in a plugin's view only what they see anywhere else.
Edition 22, proposed and not accepted yet (#129), adds the memory
surface ([memory](memory.md)): four tools, `recall`, `remember`,
`forget` and `do`, and one short standing note at `initialize`, the same in
every client that speaks MCP. `remember` and `forget` write through the
declared actions `mcp.remember` and `mcp.forget`, so undo takes each back;
`recall` is bounded by `LIMIT_MAX` with a cursor, and finds the map's
actions too, each with whether the session may run it; `do` runs one as
the session's agent, through `action.invoke`, so rights, schemas, rules and
roles hold as for a person. For that it adds `action.may`, whether the
caller may run each action before its input is given, which a guard
answers ([action](action.md)) and share answers from roles
([share](share.md)), and `action.hints`, an action's optional `readOnly`
and `destructive` hints, which `recall` returns so a client can ask the
person before a destructive `do`. The mcp plugin's six earlier
tools (`hear`, `act`, `get`, `query`, `tell`, `run`) are gone. The Claude Code adapter's hooks and
connect's folder writing are gone too: every client reaches a map through
MCP alone. A session a host names a person for gets that person's rights
on its first call, through share's declared action `share.agent`, once;
the person narrows or takes them back ([share](share.md), "A person's AI
client"). The harness that spoke at places leaves the core for
archipelago-loop: `words` (nodes, reflexes, `words.heard` and its tool),
`hub` and `scripted` go there, and a fresh map is seeded with no words.
The `agent` contract stays: an MCP session is still a run, and any
plugin that registers a node is heard at its places. Runs the relay reads
from transcripts are recorded on the exchange as a record only
([exchange](exchange.md)). The rest of #129 (the `agent` and `exchange` contracts made
smaller) comes in later steps.
Edition 21, proposed and not accepted yet (#122), adds plugins given to a
map from the map itself ([plugins](plugins.md)): each an item of the
flavour `plugin`, written only by the actions `plugins.add`,
`plugins.reload`, `plugins.follow` and `plugins.remove`, so each change is in history and
undo takes it back; whatever runs the map follows the items and says how
each is going with `plugins.state`. The Plugins view gives a map a plugin
from a repository or a folder, when it takes any. Each runs a version
(a commit): whatever runs it says which runs and the newest at the source,
a reload takes the source as it is now, and undo goes back to the version before
([plugins](plugins.md), "Versions"). A plugin from a repository follows
its default branch: whatever runs it reloads it to each newer version by
itself, unless a person keeps it on its version (`plugins.follow`).
Edition 20, proposed and not accepted yet (#118), adds roles
([share](share.md), "Roles"): items on the map, actors of the flavour
`role`, whose grants `{ can, on, when }` give their members a level on an
item and its parts or on every item of a kind, under a condition on its
fields that the database tests on every read. A grant of an action holds
it, so only those given it may run it, checked before it runs by a guard
(`action.guard`, [action](action.md)); plugins add kinds of condition in
code with `share.condition`, for acting and writing, never seeing. Rules
are items too, `{ applies, on, when, says }`: a change set one holds of is
refused, in its words, whoever makes it. A map that names its owners is
made with the admin role, whose grants are `share.*`, `role.*`, `rule.*`,
`sync.*` and `switch.set`; owners stay the way in that no one can lock out.
Edition 19, proposed and not accepted yet (#113), adds the host's links to the
frame format: a host that serves the map's page beside pages of its own
gives the frame a few links to them, as the config `links` of the entry
that fills `root`, and the frame shows them, or nothing when there are
none ([frame](frame.md), "The host's links").
Edition 18, proposed and not accepted yet (#99), adds who may see and
change what ([share](share.md)): items shared with people, agents and
groups through `shared_with`, `member_of` and `acts_for` links, enforced
by the database's policies, and `share.can`, what the caller may do with
items. `since`, `watch` and the journal give each caller only the facts on
what it sees, and `graph.sight` lets a plugin give what it keeps the same
way ([graph](graph.md), "Who may read"). It also says a call is for its
actor all the way down ([agent](agent.md), "Who a call is for").
Edition 17, proposed and not accepted yet, adds `exchange.person`: on a
map several people share behind a host that names each person, the record
as one person sees it, only the runs whose fact `person` is theirs
([exchange](exchange.md)). It also seals each run's events with the run's
own key where the map is encrypted, and reserves `exchange.forget`, which
destroys that key on a person's word; `vault.seal` and `vault.forget` are
given to the exchange for it ([vault](vault.md)).
Edition 16, proposed and not accepted yet (#95), adds six style tokens
so a theme can change more than colour: `surface`, `shadow`, `glass`,
`radius-control`, `pick-fg`, `accent-2`, `chosen` and `chosen-fg`
([style](style.md)).
Edition 15, proposed and not accepted yet, seals content per item so an
item can be forgotten while the log stays add-only: the journal keeps each
content value sealed with its item's key, a retraction names the sealed
form it removes, and `history.forget` destroys the key, leaving each value
as its digest, the one change that can't be undone. It adds `vault.seal`,
`vault.forget` and `vault.forgotten` ([vault](vault.md)), and
`graph.forget`, forgotten values out of the sets the graph keeps
([graph](graph.md)). Under that, every store in a map's data folder is
encrypted at rest with a key derived from the map's data key, which is kept
with the root key and never in a backup (`vault.store`).
Edition 14, proposed and not accepted yet, adds the box format, a
plugin's page code the map doesn't trust in a sandboxed frame from another
origin, reaching the map only through messages, as the plugin
([box](box.md)).
Edition 13, proposed and not accepted yet, adds the effect format, what a
plugin declares it does outside the map ([effect](effect.md)), and
`graph.scoped` and `graph.reads`, reads of granted types only and the record
of them ([graph](graph.md)), which the [graph-scope](../plugins/graph-scope/README.md)
plugin provides. The Plugins view shows declared effects
([docs](../plugins/docs/README.md)) and scoped reads. It also adds
`loader.entries`, a swap that changes a group of plugins or none of them, and
the template with the plugins added since the start ([loader](loader.md)). It also adds
`action.refusals`, the record of every refused call, so a rule that says no
leaves a trace a person can read ([action](action.md)). Edition 12 adds `graph.all`, every item a page
at a time, for a checkpoint of the log now that the log is the truth
([graph](graph.md)). Edition 11 adds
`types.acyclic`, kinds of link a plugin holds acyclic, which the schema plugin
keeps from closing a loop ([types](types.md)), and `action.attest`, a
change made on a test's word at the version of its inputs
([action](action.md)), an `action.input` refusal that says how to fix
the input, a fix per path and the input fixed (`InputRefusal`,
[action](action.md)), and a person's `decision` on a run's reply, at
`reply_end`, with the facts `item` and `version` a call follows
([agent](agent.md)), and `profile.hears`, whether a run hears a node
when a strict profile gives its runs only what it holds; `profile.read`
keeps its edition 5 meaning ([profile](profile.md)).
Edition 11 also renames the word `pack` to `plugin` everywhere it is
spelt (`PluginId`, `PluginRef`, and the field `plugin` of `Caller`, the
change set `Header`, `Refusal`, `ActionInfo`, `NodeInfo`,
`ExchangeEvent` and `ExchangeFilter`, `Change`, `LoaderEntry` and
`LoaderStatus`, `FillInfo` and `slots()`, `TypeInfo` and `LinkInfo`),
its meaning unchanged (`RENAMED` in [common.ts](common.ts)). Edition 10 adds
`types.mark`, the shape each base is drawn in, named by its plugin, and two
mark shapes, pentagon and hexagon ([types](types.md), [style](style.md));
from it a contract's `Capabilities` map is frozen one key at a time, as its
list is. Edition 9 adds the style token `harness`, the colour of what the
harness gave an agent rather than the map ([style](style.md)). Edition 8 adds `slot.arrange`, an arrange laid over the
page's while a plugin holds it, so a view moves fills without a reload
([slot](slot.md)).

## Plugins ask for capabilities

The kernel is the Cordis runtime and its loader. A capability is one key
in the Cordis context and what it means. A plugin lists the capabilities it
uses in its `inject`, and whichever plugin provides each key right now
satisfies it. A plugin never names another plugin, or a version of one. That
is what lets plugins come, go and be swapped while the system runs: a
consumer doesn't know or care which provider it got.

- A capability the plugin didn't ask for, it doesn't get. Nothing in these
  contracts hands one out as a side door; an action or a node that reads
  the graph has its plugin inject `graph.read`.
- When nothing provides a capability, the plugins that need it stay inactive
  until something does. That's the only failure mode, and it isn't an error.
- Capabilities are fine-grained so a plugin's `inject` says what it does,
  and so the orchestrator can narrow one per plugin through Cordis
  interception without reloading anything. `graph.commit` should be given
  only to the action plugin, and `exchange.append` only to the provider of
  `agent.run`.

Every call that adds something (a node, an action, a watcher, a stage, a
slot fill, a `here` key) returns a `Dispose`, and the runtime makes it an
effect of the calling plugin, so unloading the plugin takes back everything it
added. Capabilities many plugins contribute to (nodes, actions, stages,
slots) are brokers in Cordis's sense (§6.2): contributors come and go
without consumers reloading.

Calls that may cross a process are async.

## What the spec asks of the runtime

Three things, all of them plain Cordis:

1. **Registrations are the caller's effects.** Whatever a plugin adds
   through a capability goes when the plugin unloads.
2. **Providers know their caller from its context.** A provider reads the
   calling plugin, and the actor and run where interception set them
   (`Caller` in common.ts). No call takes "who I am" as an argument, so no
   plugin can claim to be another or speak for a person. Sign-in intercepts
   a person's page with them as actor; the harness adapter makes one child
   context per run with the agent and the run.
3. **The config tree orders everything.** Where contributions need an order
   (write stages, nodes' words, slot fills), it is the contributing plugins'
   order in the config tree (`byPosition`), then the order each plugin
   registered in. There are no ranks or priorities: reordering is moving
   an entry, and a `one` slot shows the first fill.

`here` is the one place the spec leaves the Cordis way on purpose: see
[here](here.md).

## The spec is versioned, plugins aren't

The spec has editions: 1, 2, 3… Plugins don't declare versions of anything.

- Once an edition is accepted, a capability's meaning is fixed for good.
  Nothing about it changes, so nothing can change silently under a plugin.
- A change old users couldn't ignore is a **new capability with a new
  key**. The old one is retired in that edition, and may still be provided
  alongside the new one for as long as plugins use it.
- An addition is also a new capability, not a widening of an old one. A
  plugin that wants the addition asks for it, and a plugin that doesn't is
  unaffected.
- Vocabularies (places, node kinds, event kinds) are open: an edition may
  add terms, each marked with the edition it came in, and every consumer
  ignores a term it doesn't know.
- Each capability says the edition it arrived in (`since`) and, if
  retired, the edition and what replaces it. The list is the spec's
  history.
- A word can be renamed, meaning kept: `RENAMED` in common.ts says the
  word, what it reads now and the edition. Every accepted entry is read
  with the rename applied, so the rename is recorded, never silent, and
  the frozen entries stay as they were accepted.
- Editions 1 to 12 are accepted (edition 1 on 20 Nov 2026, up to 9 on
  23 Nov 2026, the first public release, 10 the same day, 11 on
  25 Nov 2026, and 12 on 27 Nov 2026): their capabilities' meanings are
  fixed. `ACCEPTED` in common.ts says up to which edition. Editions 13 to 18
  are proposed, so what they add can still change. Their parts can be accepted
  separately: one left out moves to a later edition.
- A test holds it: `test/spec-frozen.test.ts` compares every accepted
  type, capability and term with `test/spec-frozen.json` and fails on any
  change. Accepting an edition (`node scripts/spec-surface.ts --accept`)
  adds what it brought and never rewrites what is there.

Cordis links by key alone and leaves versioning open (§6.6). It names two
problems: drift (a key's interface changing under a consumer) and
collision (two meanings for one key). Fixed meanings answer drift. The spec
owning every key in its namespaces answers collision; a plugin's own keys
start with its id.
