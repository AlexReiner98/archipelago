# share

Who may see and change what on a map. Edition 18, proposed (issue #99);
roles, edition 20, proposed (issue #118). Types: [share.ts](share.ts).

**In one line:** you see what's shared with you and everything inside it,
and the database enforces it for every person, agent and plugin. A role is
an item on the map that grants its members what they may see and do, under
conditions; admins make roles, and both can be undone.

| Capability | What it is |
|---|---|
| `share.can` (18) | The highest level the caller has on each item, or none |
| `share.condition` (20) | Kinds of condition written in code, for acting and writing; a condition tested |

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

## Roles (edition 20)

A role is an actor of the flavour `role`. People, agents, groups and other
roles join it with `member_of`, as they join a group, so roles nest. Its
field `grants` is a list of grants (`Grant` in share.ts), each `{ can, on,
when }`:

- **`can`**: a level (`see`, `add`, `edit`, `share`), or an action by name
  or by a prefix ending in `*` (`books.approve`, `sync.*`).
- **`on`**: `{ item }`, one item and everything `part_of` it, or `{ kind }`,
  every item of that type. A level needs one.
- **`when`**: a condition on fields (below). Without one, the grant holds
  of everything it is on.

A `shared_with {can}` link keeps its meaning: it is a grant of one item to
one actor, with no condition. A role's members see the role and its
grants. Roles are made and changed through the role plugin's actions, and
only by the map's owners and those a grant gives `role.*`; a change to a
role written any other way is refused.

Grants only add. There is no deny on sight: a forgotten deny would leak,
and every read would be slower. Rules refuse writes (Rules, below).

## Conditions (edition 20)

A condition (`When` in share.ts) is an object every key of which must hold:

```json
{ "amount": { "<": 10000 }, "status": "draft", "maker": "$me", "client": { "in": "$my.clients" } }
```

- A key names a field of the item. A bare value means equal; an object
  holds tests: `=`, `!=`, `<`, `<=`, `>`, `>=` (numbers with numbers, text
  with text), `in` (one of a list).
- A value is a literal, a list, `$me` (an actor the person is or acts as:
  themselves, their groups and roles, the people they act for) or
  `$my.<field>` (that field of the person, or of the people they act for;
  a list stands for each of its values).
- A field the item doesn't have holds only for `!=`.
- **On seeing**, a condition names the item's own fields and nothing else,
  so it can't be used to probe what the person can't see; the database
  tests it in `share_can`, as SQL. **On acting**, a key may also be
  `input.<name>`, a field of the action's input; on acting and writing,
  `links.<type>`, how many links of that type lead from the item, and
  `$check`, a condition a plugin registered in code (`share.condition`).
  Conditions in code apply to acting and writing, never to seeing.

## Acting (edition 20)

An action a grant names, by its name or a prefix, is **held**: only those a
grant gives it may run it, where the grant's `on` reaches the action's
target (the item its input names as `id`, else `item`) and its `when` holds
of the target and the input. The action layer asks before the action runs
(`action.guard`, spec [action](action.md)). An action no grant names runs
as before, for anyone, limited by what they may see and change. Owners and
plugins working on their own run any. An agent acting for a person has the
person's grants of actions only when it was lent `edit` or more.

A refusal says, in words, what the roles the caller is in would need:
"“Approve an invoice” is for Approvers, on any invoice, when amount under
10,000." It never names a role the caller is not in, or an item.

Before any input (`action.may`, edition 22), the guard answers the same
way: an action no grant holds, or a caller who runs any, nothing; one a
grant of the caller's names, yes, with where and when in the grant's words
("on any invoice, when amount under 10,000", "on what you were lent")
unless one of their grants holds everywhere and always; one held from
them, no, in the refusal's words. An agent lent less than `edit` has none
of its person's grants of actions here either.

What an action run under its grant writes is not checked against the
caller's levels: its target and condition were checked before it ran, and
the action writes as it says. Rules still apply. Share's own actions
(`share.*`) are never held: each checks what its caller may share. A grant
of `share.*` lets its members share whatever they see.

A plugin adds kinds of condition with `share.condition`: a name starting
with its id, words that read after "when", and a test given who acts, who
they are (`me`, `my`), the action and input, and the item. A grant or a
rule names it with `$check`: `{ "$check": "books.within_limit" }`. A
condition no plugin registers now never holds.

## Rules (edition 20)

A rule is an item that refuses a change, with its own words: "An invoice
over 10,000 needs two approvals." It is a record of the flavour `rule`:

| Field | Means |
|---|---|
| `applies` | The action it applies to (`books.pay`), a prefix (`books.*`), or `*` for every change |
| `on` | `{ item }`, one item and its parts, or `{ kind }`; absent, every item |
| `when` | The condition that refuses (Conditions, above): fields, `$me`, `$my.<field>`, `links.<type>`, `$check` |
| `says` | Its words, given with the refusal |

The rule plugin tests every current rule on every change set, in the write
chain, before it is stored: on each item the set touches and each item a
link it makes or takes away leads from, as the set would leave them, with
links counted as they would be. One that holds refuses the whole set
(`rule.refused`, by `rule`), its words the message. A stopped rule
(`superseded`) refuses nothing.

Rules bind everyone: the map's owners too, and plugins. They are business
logic, not sight. They never stop a change to rules, so a wrong one can
always be stopped, or undone. Only the map's owners and those a grant gives
`rule.*` make and change rules.

## The admin role (edition 20)

A map that names its owners is made with one role, `role:admin` (title
Admins, `admin: true`), once its history is there to keep it, and made
again if it is ever gone. Its grants are `share.*`, `role.*`, `rule.*`,
`sync.*` and `switch.set`, and `see` on the kinds `role`, `rule`, `actor`
and `group`: admins share whatever they see, make and change roles and
rules, sync the map, turn plugins on and off, and see the roles, rules,
people and groups they work with. Syncing and turning plugins on and off
are admins' only, since a grant names them. Its own grants stay as they
are; more go in another role.

Owners in config stay the way in that no one can lock out: they see and
do everything, and no role or rule takes that away (rules bind them as
business logic, never as sight). Admins don't see everything: what isn't
shared with them, or granted to a role they are in, they don't.

A role is changed only through `role.*` actions (or undone), by those a
grant gives `role.*`: an admin can't rewrite one by hand around their
checks. The same holds of rules and `rule.*`.

## Saying it (edition 20)

`share.who {item}` also answers `roles`: each role whose grant reaches the
item and whose condition holds of it, as `{role, name, can, words, yours}`
(`words` such as "can see any invoice when amount under 10,000"). Those who
may share the item get every such role; anyone else only their own. A
refusal by a grant names only roles the caller is in, never an item.
`share.roles {}` answers the roles the caller sees, each grant in words,
their members, and `may`: whether the caller changes roles. It is not under
`role.*`, so a member can read the roles they are in.

## Who sees what

- **Owners**, named by the map's config, see and change everything. So do
  plugins themselves, working in their own context, and an agent that acts
  for an owner with `share`.
- **Everyone else** sees an item when it, or anything it is `part_of`, is
  shared with them, with a group they are in, or with a person they act
  for; or when a role they are in grants `see` (or more) on it, or on its
  kind, and the grant's condition holds of it. They see themselves, their
  groups and their roles too.
- **Makers** may edit what they made, and share a group they made.
- **A link** is seen when both its ends are. An access link (`shared_with`,
  `member_of`) is seen by the actor it names and by those who may `share`
  its item or group; an `acts_for` by the agent and the person.
- **No deny.** To keep a part from someone who sees its whole, don't make
  it a part.
- **A plugin** called by a person reads as that person (`caller.as`, spec
  [agent](agent.md), "Who a call is for"); called by an agent that acts for
  no person, as that agent: what it was lent and what it made, no more
  (edition 24, proposed). Work it starts in its own context is its own.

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
(spec [graph](graph.md), "Who may read"). A set that touches nothing the
caller sees is left out whole, so the `seq` of what they are given has
gaps: a reader who sees part of the map can tell that other changes happen,
though not what they are or what they touch. That is kept, on purpose. `action.refusals` gives each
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

An agent's run in a connected folder acted for the person who connected it
(decided 7 Dec 2026, edition 20). Connected folders went with the hooks
(#129): nothing makes a connection or its agent now, and nothing asks
which agent a folder's run acts as. The `acts_for` lendings made with them stay on the map
until revoked, and removing the person from the map (`signin.remove`)
still takes away every `acts_for` that leads to them.

An MCP session's agent is the client's name only for a request from the
server's own machine with no person named; through a host in front, it is
`<client>:<person>`, or `<client>:unnamed` with no person, and acts for no
one until it is lent rights.

### A person's AI client (edition 22, proposed)

A session a host names a person for gets that person's rights on its first
call, through a declared action run as the person: `share.agent {client}`
makes the agent `<client>:<person>` (the person's id without `person:`)
and an `acts_for` from it to them, with no `can`, `until` or `on`, in one
change set by them. So it has their rights exactly, never more: their
shares, groups and roles, grants of actions included, and rules bind it as
they bind everyone.

- **Named** as the host calls the person, when it says (`share.agent
  {client, name}`): a person with no node yet is made with that name, and
  their agent `<name>'s <client>`; never a host's bare account id. A
  person still named only from their id (as share made them before a host
  said) is renamed with it, and their clients' agents named from it, once;
  a name given on the map stays.
- **Once.** An agent of that name the person made already is left as it
  is: what they narrowed or took back stands for every later session. An
  agent of that name someone else made is refused (`share.not_yours`), not
  taken over.
- **Narrowed** with `share.act_for`: given for an agent that already acts
  for the caller, it changes that lending to the one given (what isn't
  given is taken off it), rather than adding a second, which would give
  the wider of the two.
- **Taken back** with `share.revoke`: it ends at once, and the next
  session isn't lent again. Undoing the first lending takes the agent away
  with it, and its next session lends again.
- **Seen** by its person: `share.agents {}` gives the agents that act for
  the caller, each with `can`, `until` (and whether it has `ended`) and
  `on`, and their clients they took their rights back from; an agent the
  caller can't see is named only by its id.

The host's own link of a computer to an account (its device link) says who
the person is; it doesn't lend rights. Revoking the link stops the client
reaching the map at all; Your agents narrows what it may do there.

Shares given to an agent itself (`shared_with`, `member_of`) add to what
its runs may, as they would to any agent's: that is sharing, by someone
who may share.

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
