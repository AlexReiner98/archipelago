# Concepts

A few words carry the whole design. Each has a contract in
[the spec](../spec/README.md).

## Plugins

Everything is a plugin: the graph, the schema, the history, the UI. A plugin
is a module with an `id`, an `about` line, the capabilities it needs
(`inject`) and an `apply` that registers what it adds. When it unloads,
everything it registered goes with it. Plugins come, go and reload while
the system runs.

## Capabilities

A plugin never names another plugin. It asks for keys like `graph.read` or
`slot.fill`, and whichever plugin provides each one now satisfies it. Until
every key is provided, the plugin waits, inactive. The spec owns the keys
and versions them in editions.

## The config tree

Which plugins run is a tree of entries, both in [app/tree.ts](../app/tree.ts):
`serverTree()` on the server, and `pageTree()` in the page, which the
server serves to it, so a host can leave a page plugin out as it leaves a
server one out. An entry can be
turned off, and the loader reads it as a capability
([loader](../spec/loader.md)). A host sets config there too: the frame's `links` put
its own pages (an account, its list of maps) on the map's page
([frame](../spec/frame.md), "The host's links").

## The map

The graph holds items and links, as the log of change sets makes them:
the log is the truth, and the graph's tables are its projection. Kinds of item are
declared by plugins ([types](../spec/types.md)). No plugin owns a part of the
data: a grouping is a link or a query.

## Actions and history

Every change goes through a declared action, whether a person or an agent
makes it ([action](../spec/action.md)). The history plugin writes each
change set in full, and undo applies its inverse. There are no gates:
every change applies, and any change to the map can be undone. What a
plugin does outside the map may not be ([Trust](trust.md)). The log is the
truth, so
the map at any point it holds can be read back (`history.at`), and what
changed between two points (`history.diff`, the view Then).

## The agent service and the exchange

What the map says to an agent passes through one service at named places,
and the exchange records every say, refusal and act
([agent](../spec/agent.md), [exchange](../spec/exchange.md)). The
learning loop (`archipelago-loop`), a plugin folder of its own, judges from it
whether each node worked in each run.

## The page

The page is made of slots that plugins fill ([slot](../spec/slot.md)), in
regions of a frame ([frame](../spec/frame.md)). What is being looked at is
`here` ([here](../spec/here.md)), and every view shares one look through
style tokens ([style](../spec/style.md)).
