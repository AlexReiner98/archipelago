# share

Who may see and change what on a map ([spec](../../spec/share.md), edition
18, proposed; issue #99; roles, edition 20, issue #118). **You see what's
shared with you and everything inside it, and the database enforces it for
every person, agent and plugin.** It also enforces what roles grant
([role](../role/README.md)).

| File | Runs | What it is |
|---|---|---|
| [index.ts](index.ts) | server | Three kinds of link, the flavour `group`, the database's functions and policy (roles' grants and their conditions included), a check on every change set, nine actions, `share.can`. `share.condition`, a guard on every call. Injects `graph.db`, `graph.stage`, `graph.read`, `action.register`, `action.guard`, `types.define` |
| [when.ts](when.ts) | both | Conditions on fields: checked, tested and said in words, the same on the server and the page |
| [view.ts](view.ts) | page | **Share…** on the item page: who can see it and why (directly, or through what it is part of). Injects `here.read`, `slot.fill`, `action.invoke` |
| [agents-view.ts](agents-view.ts) | page | **Your agents** (center): the AI clients and agents that work with your rights, each one's state (Working, Ended, Stopped) and what it may do, in words; opened, change what it may do and until when, or take it back. With none, `share-agents.empty`: how to connect one (the connect plugin's). Injects `action.invoke`, `graph.watch`, `slot.declare`, `slot.fill`, `slot.read` |
| [sight-view.ts](sight-view.ts) | page | On each plugin's page in Plugins, **Whose items it sees**: on the server, what the person asking sees, and every item when it works on its own; in the page, what you see; a box, what is shared with its agent `box:<folder>`. Injects `slot.fill` |

## On the map

| Link | From → to | Means |
|---|---|---|
| `shared_with` `{can}` | item → person, agent or group | They may do `can` (see, add, edit, share) with it and everything `part_of` it |
| `member_of` | actor → group | In the group. Groups nest |
| `acts_for` `{can, until, on}` | agent → person | The agent has the person's rights, no higher than `can`, until `until`, on the items in `on` and their parts only |

A group is an `actor` of the flavour `group`. Owners are named in
`config.owners` (`person:<email>`); on a map with sign-in, the server's
tree names its sign-in owners and the person at the machine's own page
(app/tree.ts). **Without owners nothing is enforced**: one person's own
map stays open, everyone may share, and the links are kept for when it is
shared. On such a map the role plugin makes the admin role
([role](../role/README.md)): admins share whatever they see, make roles
and rules, sync, and turn plugins on and off; owners stay the way in.
`config.agents` names agents that act for a person without a link:
the server's tree names Claude Code on its own machine for the person at
it. A person's AI client on a shared map gets their rights on its first
call (Your AI clients, below).

## Actions

Each is one change set, undone like any (`history.undo`).

| Action | Does | Needs |
|---|---|---|
| `share.grant {item, to, can}` | Shares the item with a person, agent or group; given again, changes the level in place | `share` on the item |
| `share.revoke {link}` | Takes a share, a membership or a lending away | `share` on its item or group; your own membership or lending, yours |
| `share.group {title}` | Makes a group | (anyone; its maker may share it, and so add people) |
| `share.join {actor, group}` | Adds someone to a group | `share` on the group |
| `share.act_for {agent, can?, until?, on?}` | Lends your rights to an agent, on some items only with `on`; lent already, that lending becomes this one (what isn't given is taken off it), so narrowing narrows; makes your own node when you have none (the person at a map without sign-in) | (your own rights only; `on`, what you see) |
| `share.agent {client, name?}` | Makes your AI client's agent `<client>:<you>` and lends it your rights, the first time; once it is there, changes nothing. `name`: what the host calls you, for your node while it has only your id's name | a person; an agent of that name someone else made is refused (`share.not_yours`) |
| `share.agents {}` | The agents that act for you, each with `can`, `until` (`ended`), `on`; and your AI clients you took your rights back from | (only yours; an agent you can't see is named by its id) |
| `share.who {item}` | Who it is shared with, at what level, directly or `through` a whole it is part of; what you may do; with `share`, who it could be shared with; a group's `members`, an agent's `lent`; the `roles` whose grants reach it and whose condition holds, each in words |  `see` on the item; others' shares, members, lendings and roles only with `share` (else only your own roles) |
| `share.roles {}` | The roles, each grant in words, their members, who may join them, and the conditions plugins wrote in code; `may`, whether you change them | (what you see; roles are seen by their members, owners and admins) |

## Your AI clients

On a shared map a member's AI client reaches the map through a host that
names them; its session is the agent `<client>:<person>` (the Claude Code
adapter's `sessionActor`). On its first call the adapter runs
`share.agent {client}` as that person: one change set, by them, that makes
the agent and an `acts_for` from it to them with no `can`, `until` or `on`.
The client then has exactly their rights: their shares, groups and roles,
grants of actions included, and every rule binds it. Never more, since an
`acts_for` is capped by the person's own level.

- **Once.** Made before by that person, `share.agent` changes nothing, so
  what they set in **Your agents** stands for every later session:
  narrowed (`share.act_for`, the same lending changed), it stays narrowed;
  taken back (`share.revoke`), the client acts for no one until they lend
  again.
- **Undone** like any change: undoing the first lending takes the agent
  away, and its next session lends again. To stop it, take it back.
- **Named.** The adapter passes what the host calls the person (`name`):
  a person with no node yet is made with it, so a host's account id
  (`person:a_…`) never names them on the map. One share named from the id
  before is renamed with it, and their clients' agents with it, once; a
  name given on the map stays.
- **Only theirs.** Only a person runs `share.agent`, and only for an agent
  named for them. An agent of that name someone else put on the map isn't
  taken over (`share.not_yours`); an owner can remove it.
- Removing the person (`signin.remove`) takes every `acts_for` that leads
  to them, their clients' among them.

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
- **Roles.** `share_can` also reads the grants of every role the reader
  is in (through `member_of`, nested, and the people they act for): a
  level on an item and its parts, or on every item of a kind, when the
  grant's condition holds of the item. The condition is tested in SQL
  (`share_when`, `share_test`, `share_vals`): `=`, `!=`, `<`, `<=`, `>`,
  `>=`, `in`, `$me`, `$my.<field>`, on the item's own fields only.
  `test/share.test.ts` reads each kind of test both in the database and
  in [when.ts](when.ts), and holds them alike.
- **Acting.** A guard (`action.guard`) asks before each call runs: an
  action a role's grant names, by name or prefix, is held, and runs only
  for those a grant gives it, where its `on` reaches the target (the
  input's `id`, else `item`) and its `when` holds of the target and the
  input (`input.<name>`, `links.<type>`, `$check`). The refusal names the
  roles the caller is in and what each needs, never another role or an
  item. Share's own actions aren't held. What a granted action writes
  isn't checked against levels. The guard also answers `action.may`
  (edition 22), before any input: nothing for an action no grant holds,
  yes with the grant's place and condition in words for one the caller is
  granted, no in the refusal's words for one held from them.
- **Conditions in code.** `share.condition` registers a kind of condition
  a plugin writes (`books.within_limit`), named in a `when` with
  `$check`; it is tested on acting and writing, never on seeing. `holds`
  tests a whole condition as acting does, for the rule plugin.
- **Links.** A link is seen when both its ends are. A `shared_with` is
  seen by those it names and those who may share its item; a `member_of`
  by the member and those who may share the group; an `acts_for` by the
  agent and the person.
- **Writes.** A stage on the write chain checks each change set against
  its actor: changing an item needs `edit` (makers have it on what they
  made), a new `part_of` needs `add` on the whole, any other new link sight
  of both ends, and an access link `share`. A refusal (`share.denied`)
  names the item and what was needed. A change to a role, or to a rule
  (plugins/rule), is refused unless the map's owners make it, or a grant
  gives its actor `role.*` (or `rule.*`) and it is made through those
  actions or an undo. A trigger keeps who made each item
  (a table beside the items), from the change set's actor.
- **Change sets.** `since`, `watch` and the journal give a restricted
  caller only the facts on what it sees (spec/graph.md, "Who may read").
- **Unloading** takes the policy, the trigger, the check and the guard
  down: the graph reads and writes whole again.

## On the page

**Share…** on an item's page: who it is shared with, and a person or group
(or a new group) to share it with. On a group: its members, and Add to
group. On an agent: whom it works for, with Take back, and Lend my rights
(a level, and a day it ends).

Through roles: the roles that let people see or change the item, each
named with its condition ("Approvers: can see any invoice when amount
under 10,000. You're in it."). Roles are changed in the Roles and rules
view (plugins/role). Taking a share back says it is gone: from then on
they don't see the item from there. No record is kept of what was read.

A person's open page follows what they see (plugins/find): a share, a
membership or a lending given or taken away makes it read the map again,
and an item taken out of a whole it no longer sees leaves it. The page's
Lend my rights lends everywhere; to lend on some items only, share those
items with the agent (or `share.act_for` with `on`). The exchange is
already each person's own (`exchange.person`).

**Your agents** (center): each agent that works with your rights, its
state in words (Working; Ended, past its day; Stopped, taken back) and
what it may do ("Sees and changes what you may, and shares nothing").
Opened: what it may do (See, Add to, Edit, Everything) and until when,
saved as the same lending changed; Take back; a stopped one is lent again.
Each change says what happened in the foot, with Undo.

## Not yet

- What a person's client makes is the client's (makers), so the person
  sees it in the page only when it is shared with them or part of what
  they see. Their client recalls it in its later sessions.

Tested in `test/share.test.ts`: the Northwind example of issue #99, read
and written as each person; and in `test/leak.test.ts`, the whole server
called as Sam through the bridge, every key, watch and action.
