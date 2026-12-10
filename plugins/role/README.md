# role

Roles: items on the map that grant their members what they may see and do,
under conditions ([spec](../../spec/share.md), "Roles", edition 20;
issue #118). The [share](../share/README.md) plugin enforces what they
grant; this plugin makes and changes them.

| File | Runs | What it is |
|---|---|---|
| [index.ts](index.ts) | server | The flavour `role`, its actions, and the admin role. Injects `graph.read`, `action.register`, `action.invoke`, `action.list`, `types.define`, `share.can` |
| [view.ts](view.ts) | page | The view Roles and rules: make and change roles, their grants and members, and rules. Injects `action.invoke`, `action.list`, `graph.watch`, `types.read`, `slot.fill` |

## On the map

A role is an actor of the flavour `role`, with `grants`, a list of
`{ can, on, when }`. Members join it with `member_of`, as a group: people,
agents, groups and other roles, so roles nest.

| A grant | Means |
|---|---|
| `{ can: "see", on: { kind: "invoice" }, when: { amount: { "<": 10000 } } }` | Members see every invoice under 10,000 |
| `{ can: "edit", on: { item: "w_books" } }` | Members edit the books and everything part of them |
| `{ can: "edit", on: { kind: "invoice" }, when: { maker: "$me" } }` | Members edit the invoices whose `maker` is them |
| `{ can: "see", on: { kind: "invoice" }, when: { client: { in: "$my.clients" } } }` | Members see the invoices of the clients on their own `clients` field |
| `{ can: "books.approve", on: { kind: "invoice" }, when: { amount: { "<": 10000 } } }` | Only members approve invoices, and only under 10,000 |
| `{ can: "books.pay", on: { kind: "invoice" }, when: { "links.approved_by": { ">=": 2 } } }` | Members pay an invoice once it has two approvals |
| `{ can: "role.*" }` | Members make and change roles |

Conditions are said in [spec/share.md](../../spec/share.md),
"Conditions". A grant on seeing names the item's own fields only.

## The admin role

With `config.admin` (app/tree.ts gives it on a map that names its owners),
the plugin makes the role `role:admin`, Admins, once `history.undo` is
registered (so the history keeps the set), and again whenever it finds it
gone. Its grants (`ADMIN_GRANTS`): `share.*`, `role.*`, `rule.*`,
`sync.*`, `switch.set`, and `see` on the kinds role, rule, actor and
group. `role.ungrant` leaves its grants as they are; only this plugin makes
a role with that id. Owners in config stay the way in.

## On the page

**Roles and rules**, a view in the center, with two tabs. Roles: each role
with how many are in it; opened, its grants in words with Remove, a form
to grant a level or an action on a kind with one condition, and its
members with Remove and Add someone; Make the role below. Rules: each rule
in its own words, on or stopped, with Stop it and Start again; Make the
rule below. An action is chosen from a list in words, grouped by plugin
(`action.list`: each plugin's "Anything in …" for `plugin.*`, then its
actions by title), never typed by name. What happened is said at the foot, with Undo. It reads through
`share.roles` and `rule.list`, and only those who may change roles see the
forms.

## Actions

Each is one change set, undone like any (`history.undo`). Only the map's
owners, and those a grant gives `role.*`, run them; a change to a role
written any other way is refused by share's check.

| Action | Does |
|---|---|
| `role.make {title, grants?}` | Makes a role, with its grants, each checked (`id` is the plugin's own, for the admin role) |
| `role.grant {role, can, on?, when?}` | Adds a grant; one already there is kept once |
| `role.ungrant {role, grant}` | Takes a grant away, by its place from 0 |
| `role.join {actor, role}` | Adds a person, agent, group or role to the role |
| `role.leave {actor, role}` | Takes them out |

A grant is checked before it is kept: `can` is a level or an action's name
or prefix; a level says `on` what; an item in `on` is one the maker sees;
a condition on seeing tests fields only, never code, the input or links.

Tested in `test/share.test.ts`: Northwind's Approvers, `$me`,
`$my.<field>`, nesting, undo, refusals, and each kind of test read both in
the database and in code; and in `test/leak.test.ts`, a role with a
condition.
