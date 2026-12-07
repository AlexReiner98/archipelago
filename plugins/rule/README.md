# rule

Rules: items on the map that refuse a change, with their own words
([spec](../../spec/share.md), "Rules", edition 20; issue #118). "An
invoice over 10,000 needs two approvals."

| File | Runs | What it is |
|---|---|---|
| [index.ts](index.ts) | server | The flavour `rule`, a stage on the write chain that tests every rule, and its actions. Injects `graph.read`, `graph.stage`, `action.register`, `types.define`, `share.condition` |

## On the map

A rule is a record of the flavour `rule`:

```json
{
  "says": "An invoice over 10,000 needs two approvals.",
  "applies": "books.pay",
  "on": { "kind": "invoice" },
  "when": { "amount": { ">=": 10000 }, "links.approved_by": { "<": 2 } }
}
```

`applies` is an action, a prefix (`books.*`) or `*`; `on` one item and its
parts, or a kind; `when` a condition (spec/share.md, "Conditions"), which
may count links (`links.<type>`) and use a condition a plugin wrote in code
(`$check`, registered with `share.condition`).

## How it is tested

A stage on the write chain reads every current rule, as the plugin itself,
so a rule binds what the person making a change can't see. For each change
set, the rules that apply to its action are tested on each item it touches
and each item a link it makes or takes away leads from, as the set would
leave them; `links.<type>` counts the item's links on the map, give or take
the set's own. One that holds refuses the set, `rule.refused`, its `says`
the message, recorded in `action.refusals` as the rule's.

Rules bind everyone, the map's owners too. A set that touches only rules
is never stopped by one, so a rule that refuses too much can be stopped or
undone.

## Actions

Each is one change set, undone like any. Only the map's owners, and those a
grant gives `rule.*` (the admin role), run them; a rule written any other
way is refused by share's check. `rule.list` too: under `rule.*`, it is held as the rest.

| Action | Does |
|---|---|
| `rule.make {says, applies, on?, when, title?}` | Makes a rule, checked first |
| `rule.set {rule, says?, applies?, on?, when?, title?}` | Changes it; `on: null` takes `on` away |
| `rule.stop {rule}` | Stops it: it refuses nothing from then on |
| `rule.start {rule}` | Starts a stopped rule again |
| `rule.list {}` | The rules you see, each in words, those on first |

Tested in `test/share.test.ts`: the two approvals, the owner bound,
links counted as a set leaves them, a rule that refuses everything still
stopped, undo, `$me`, and a condition in code.
