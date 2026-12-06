# exchange

One event for each thing that passes between the map and an agent. It's
what the harness view streams live and what the verdict plugin judges a run
by. Types: [exchange.ts](exchange.ts).

## Capabilities

| Key | Gives |
|---|---|
| `exchange.append` | Record an event (the provider of `agent.run` only) |
| `exchange.read` | Runs and events, bounded |
| `exchange.watch` | Events live |
| `exchange.person` (17) | One person's runs and their events, bounded and live, on a shared map |

## The event

| Field | |
|---|---|
| `run`, `seq` | which run, and its order in that run (from 1, no gaps) |
| `time` | when |
| `place` | where in the run (see [agent](agent.md)); absent for `begin`, `end`, and a miss about the run itself |
| `direction` | `to_agent` (the map spoke) or `from_agent` (the agent did) |
| `kind` | `begin`, `end`, `say`, `refuse`, `act`, `miss`; `compact` (edition 3); `gated` (edition 5, a gate held the node back) |
| `node` | the node that spoke |
| `plugin` | the plugin the node or action belongs to |
| `text` | what was said, the refusal's words, or the error |
| `act` | for `act`: kind, by, input, output, ok |

`miss` is a fault in the exchange itself (a node threw, or refused where it
couldn't), so it's told apart from the agent getting something wrong, which
is an `act` with `ok: false`.

## The service

- `append(event)`: the agent service records each event. It's the only
  caller.
- `runs(page)`, `events(run, page)`: the record, bounded like every read.
- `said(node, page)`: a node's events across runs, for the node's page.
- `watch(filter, on)`: live, by run, node, plugin or kind. Returns a
  disposer.

## One person's runs (edition 17, proposed)

A map can be shared by several people behind a host that names each
person on every request. Their agents' runs are then recorded on one
exchange, and a run's events hold everything its person said to the agent,
what the agent's tools read and wrote, and its replies. One member must not
read another's.

- A run is a person's when its fact `person` is that person's id, as the
  host names them. The fact comes from the harness adapter, from the host's
  header, never from what a client sends.
- `exchange.person` gives the same reads and the same watch as
  `exchange.read` and `exchange.watch`, each with the person first:
  `runs(person, page)`, `events(person, run, page)`,
  `said(person, node, page)`, `watch(person, filter, on)`. Another person's
  run gives an empty page and is never watched; so is a run with no
  `person` fact.
- Whatever serves the record to people uses it, naming the person asking
  (the bridge, [its README](../plugins/bridge/README.md)). `exchange.read`
  and `exchange.watch` stay whole, for the map's own plugins. On one
  person's own map nothing changes.

## Sealed per run (edition 17, proposed)

Where the map is encrypted at rest, the exchange seals each event's
content (`text`, `act`, `detail`) with its run's own key, kept in the vault
under `run:<run>` (`vault.seal`, [vault](vault.md)). What routes and orders
stays clear: the run, seq, time, place, direction, kind, node and plugin.

`exchange.forget { run }` is an action, on a person's word only (authority
of `human`). It destroys the run's key (`vault.forget`), so no copy of the
journal, a backup included, opens what the run said again, and it takes
the run's lines out of the journal. An event the run sends after is not
kept. On a run with the fact `person`, only that person may forget it. It
is the one thing on the exchange that can't be undone, and it touches no
item or change set on the map.

## Where the events live

The exchange plugin decides how it stores events, and for how long: a
run's events may be dropped, whole, once the run is old (the plugin's own
README says when). They're a record of what
passed, not items on the map, so they don't go through actions or the
journal. What the verdict plugin concludes from them (a verdict per run and
node) is written to the graph through an action like any other change.
