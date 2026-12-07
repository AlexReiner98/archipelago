# share

Who may see and change what on a map. Edition 18, proposed (issue #99).
Types: [share.ts](share.ts).

**In one line:** you see what's shared with you and everything inside it,
and the database enforces it for every person, agent and plugin.

| Capability | What it is |
|---|---|
| `share.can` (18) | The highest level the caller has on each item, or none |

## The links

Sharing is three kinds of link on the map, so it is undone, synced and
read like anything else.

| Link | From → to | Means |
|---|---|---|
| `shared_with` `{can}` | item → person, agent or group | They may do `can` with the item and everything `part_of` it |
| `member_of` | actor → group | In the group, and so in what is shared with it. Groups nest |
| `acts_for` `{can?, until?, on?}` | agent → person | Has that person's rights, no higher than `can`, until `until`, on `on` and its parts only |

`can` is one of four levels, each including the ones before it:

- `see`: read it and its parts.
- `add`: also make new parts of it (`part_of` it).
- `edit`: also change it and its parts.
- `share`: also share it, and see who it is shared with.

A group is an actor of the flavour `group`.

## Who sees what

- **Owners**, named by the map's config, see and change everything. So do
  plugins themselves, working in their own context, and an agent that acts
  for an owner with `share`.
- **Everyone else** sees an item when it, or anything it is `part_of`, is
  shared with them, with a group they are in, or with a person they act
  for. They see themselves and their groups too.
- **Makers** may edit what they made, and share a group they made.
- **A link** is seen when both its ends are. An access link (`shared_with`,
  `member_of`) is seen by the actor it names and by those who may `share`
  its item or group; an `acts_for` by the agent and the person.
- **No deny.** To keep a part from someone who sees its whole, don't make
  it a part.
- **A plugin** called by a person reads as that person (`caller.as`, spec
  [agent](agent.md), "Who a call is for"). Work it starts in its own
  context is its own.

Sight is enforced only on a map that names its owners: on one person's
own map, which names none, everyone sees everything, as before.

## Where it is enforced

In the database. Each read of the graph for a restricted actor runs as a
role the policies apply to, with `app.actor` set to who the call is for; a
policy on the items table gives only the rows that actor may see. A
change set is checked before it is stored: a change to an item needs
`edit`, a new part needs `add` on the whole, a new link needs sight of
both ends, and sharing needs `share`. A refusal says, in words, what was
needed.

The change sets `since` and `watch` give, and the journal's, carry only
the facts on what the caller sees, and a set given in part no reason
(spec [graph](graph.md), "Who may read"); `action.refusals` gives each
person only their own refusals (spec [action](action.md)); the journal's
reads of the whole map (verify, checkpoints, snapshots, forgetting) are
the owners'.

The leak test (`test/leak.test.ts`) holds a server to this: the server as
it runs, with the Northwind example on it, every key the bridge serves,
every method of it, every watch and every action called as Sam. Nothing
he is given names what he can't see, says its title or counts it, and an
id of a hidden item answers as an id of nothing does. A key or method
served that the test doesn't call fails it.

## Agents

An `acts_for` with `on` (a list of items) gives the agent the person's
rights on those items and what is part of them only. A group's maker may
share it, and so add people to it. A map's config may name agents that act
for a person without a link (`agents`): the server names Claude Code on its
own machine for the person at it.

The exchange needs nothing more: a run is its person's, and
`exchange.person` gives each person only their own runs (edition 17). An
agent lent rights on some items only is given them by sharing those items
with it (`shared_with`), or by `share.act_for` with `on`.

A page that follows the map reads its copy again when a share, a
membership or a lending is given or taken away (a `shared_with`,
`member_of` or `acts_for` set), and reads again an item taken out of a
whole (a `part_of` taken away), dropping it when the read gives nothing.

What a plugin sees follows from where it runs. On the server it reads the
database directly: a call someone makes reads as them (`caller.as`), and
its own work, with no one asking, as itself (`plugin:<id>`), which sees
every item. In the page it reads through the bridge as the person there.
A box reads as its own agent, `box:<folder>` (spec/box.md), and on a map
with owners sees only what is shared or lent to it. The Plugins view says
this on each plugin's page.
