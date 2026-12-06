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
| `acts_for` `{can?, until?}` | agent → person | Has that person's rights, no higher than `can`, until `until` |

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
- **Makers** may edit what they made.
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

Not yet under the policies (the next steps of issue #99): the change sets
`graph.read.since` and `graph.watch` give, the journal's own reads, and
the exchange's runs beyond each person's own.
