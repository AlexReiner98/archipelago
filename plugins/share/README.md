# share

Who may see and change what on a map ([spec](../../spec/share.md), edition
18, proposed; issue #99). **You see what's shared with you and everything
inside it, and the database enforces it for every person, agent and
plugin.**

| File | Runs | What it is |
|---|---|---|
| [index.ts](index.ts) | server | Three kinds of link, the flavour `group`, the database's functions and policy, a check on every change set, six actions, `share.can`. Injects `graph.db`, `graph.stage`, `graph.read`, `action.register`, `types.define` |
| [view.ts](view.ts) | page | **Share…** on the item page. Injects `here.read`, `slot.fill`, `action.invoke` |

## On the map

| Link | From → to | Means |
|---|---|---|
| `shared_with` `{can}` | item → person, agent or group | They may do `can` (see, add, edit, share) with it and everything `part_of` it |
| `member_of` | actor → group | In the group. Groups nest |
| `acts_for` `{can, until}` | agent → person | The agent has the person's rights, no higher than `can`, until `until` |

A group is an `actor` of the flavour `group`. Owners are named in
`config.owners` (`person:<email>`); on a map with sign-in, the server's
tree names its sign-in owners and the person at the machine's own page
(app/tree.ts). **Without owners nothing is enforced**: one person's own
map stays open, everyone may share, and the links are kept for when it is
shared.

## Actions

Each is one change set, undone like any (`history.undo`).

| Action | Does | Needs |
|---|---|---|
| `share.grant {item, to, can}` | Shares the item with a person, agent or group; given again, changes the level in place | `share` on the item |
| `share.revoke {link}` | Takes a share, a membership or a lending away | `share` on its item or group; your own membership or lending, yours |
| `share.group {title}` | Makes a group | (anyone; its maker may edit it) |
| `share.join {actor, group}` | Adds someone to a group | `share` on the group |
| `share.act_for {agent, can?, until?}` | Lends your rights to an agent | (your own rights only) |
| `share.who {item}` | Who it is shared with, at what level, directly or `through` a whole it is part of; what you may do; with `share`, who it could be shared with | `see` on the item; others' shares only with `share` |

## How it is enforced

- **Reads.** The functions `share_can(who, item, need)` and
  `share_sees(who, id, type, src, dst)` sit in the graph's schema
  (`graph.db`, the graph's own key, given to this plugin alone). One query
  walks `part_of` up from the item and `member_of` / `acts_for` out from
  who. A policy on the graph's items table lets the role `map_reader` see
  a row only when `share_sees` says so. With owners named, the graph runs
  every read for anyone else as that role, with `app.actor` set to who the
  call is for (`graph.db` guard, `caller.as`): Postgres gives them only the
  rows they may see, at whatever depth the call is made. Owners, plugins in
  their own context, and an agent acting fully for an owner read as before.
- **Links.** A link is seen when both its ends are. A `shared_with` is
  seen by those it names and those who may share its item; a `member_of`
  by the member and those who may share the group; an `acts_for` by the
  agent and the person.
- **Writes.** A stage on the write chain checks each change set against
  its actor: changing an item needs `edit` (makers have it on what they
  made), a new `part_of` needs `add` on the whole, any other new link sight
  of both ends, and an access link `share`. A refusal (`share.denied`)
  names the item and what was needed. A trigger keeps who made each item
  (a table beside the items), from the change set's actor.
- **Unloading** takes the policy, the trigger, the check and the guard
  down: the graph reads and writes whole again.

## Not yet

- `graph.read.since` and `graph.watch` give change sets whole: a person's
  page, which follows the map through them, still hears of changes to
  items it can't read (issue #99, step 4: re-read through the policy).
- The journal's own reads (`history.list`, `history.since`) aren't under
  the policy yet.
- An agent's run in a connected folder acts for no one until its person
  lends it their rights (`share.act_for`); writing that link when a folder
  is connected is next.
- `acts_for`'s `on` (only some items) isn't read yet.
- Making a group, adding someone to it and lending rights to an agent are
  actions with no page yet: **Share…** shares items with the people and
  groups already on the map.

Tested in `test/share.test.ts`: the Northwind example of issue #99, read
and written as each person.
