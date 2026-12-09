# items

The actions anyone edits the map with. Generic: it reads types from
`types.read` and knows bases and field kinds, never a type's name.

| Action | Does |
|---|---|
| `items.create` `{ type, title, fields?, part_of? }` | Makes an item at its base's first open status (or `fields.status`), linked `part_of` in the same change |
| `items.set` `{ id, fields }` | Sets fields, `null` clears one; a status must be its base's |
| `items.link` `{ type, from, to, fields? }` | Links two items; the ends must be of the bases the link allows |
| `items.unlink` `{ id }` | Takes a link away whole |
| `items.batch` `{ steps }` | Makes many of these edits, in order, as one change set (below) |
| `items.merge` `{ keep, drop, rule?, fields?, across_types? }` | Makes two items for one thing one, in one change set (below) |

## Many edits, one change

`items.batch` takes 1 to 100 `steps` (`BATCH_MAX`). Each is exactly one of
`create`, `set`, `link` and `unlink`, with that action's input:

```json
{ "steps": [
  { "create": { "as": "plan", "type": "work", "title": "Plan" } },
  { "create": { "as": "first", "type": "work", "title": "First task", "part_of": { "new": "plan" } } },
  { "link": { "type": "depends_on", "from": { "new": "plan" }, "to": { "new": "first" } } },
  { "set": { "id": { "new": "plan" }, "fields": { "status": "doing" } } },
  { "unlink": { "id": "i_old_link" } }
] }
```

- **Names.** A create can name its item with `as`. Later steps give
  `{ "new": "<name>" }` where an item's id goes: `set.id`, `link.from` and
  `to`, and `create.part_of` (a field never holds an item's id, types
  edition 28). An id is always
  a string and a name always this object, so neither is taken for the
  other. In any other field the object is just a value. Refused: a name no
  step gives (`items.batch_name_unknown`), one used in the step that gives
  it or an earlier one (`items.batch_name_early`), one given twice
  (`items.batch_name_twice`) and an empty one (`items.batch_name`). A name
  means nothing outside its batch, and isn't kept.
- **Each step sees the ones before it**: the items they made, the fields
  they set and the links they made or took away. Each step's facts come
  from the same code as the single action's, read against the graph with
  the batch's facts so far on top (`Draft` in [batch.ts](batch.ts)). So a
  field set twice takes back the value the first set gave it.
- **All or nothing.** It is one change set, and one `history.undo` takes it
  all back. If nothing changes, there is no change set.
- **A refusal names the step** in its message ("Step 3 of 5 (link): …") and
  in its `detail`, `{ step: 3, path: "/steps/2" }`, and says what would
  pass. Its code is the single action's. It is `items.batch_step` for a
  step that isn't exactly one kind; a wrong number of steps is
  `items.batch_size`, which names no step. An input of the wrong shape is
  `action.input`, as for any action, with a path such as
  `/steps/1/link/to`.
- **What only the schema checks** (a loop over an acyclic link, a link's
  end naming nothing) is asked of `schema.check` before the write, when
  the schema plugin is there. A misfit is refused as `items.batch_misfit`,
  with the schema's problems in `detail.detail`, and nothing is held. The
  step named is the one after which the batch no longer fits. Only the
  whole has to fit, so a later step can put an earlier one right. The
  schema still checks the write itself. If the map changes between the
  two, or the batch is part of another action's change, its own refusal
  stands, and that one holds the set and names no step.

It answers `{ steps: [{ do, id, as? }] }`, one for each step in order: the
id of the item or link it made, changed or took away. A `part_of` in a
create makes a link too, and the answer gives the item's id.

On the page a batch is one change set wherever change sets show, with one
undo. The Then view's "by change" shows its steps in order
([history](../history/README.md)). Tested in `test/items-batch.test.ts`.

## Merging two items for one thing

`items.merge` writes one change set, so `history.undo` of it unmerges:

- Every link at `drop` is re-pointed to `keep`. One that would then tie
  keep to itself, or double a link keep has (same kind, same ends), is
  taken away whole instead.
- Drop's fields come over by the rule: one keep doesn't have, keep takes;
  one both hold, keep's stays, unless `rule: "drop"`, or `fields: { note:
  "drop" }` for one field.
- `drop` is taken away with every value it held, and keep's type is said
  again (retracted, then asserted: nothing changes), so the log names
  keep for a reader such as sync.
- Refused when either is missing (`items.missing`), the two are one
  (`items.merge_self`), either is a link (`items.not_an_item`), or their
  types differ (`items.merge_types`) unless `across_types: true`; then
  drop's fields keep's type has no room for are left, named in the
  answer's `left`, and back on undo.

It answers `{ keep, drop, moved, removed, took, left }`. Links are the
map's only ties (types edition 28): an id written in a text or JSON value
is not changed.

On the page ([view.ts](view.ts)): "Merge with another…" on the item page, in its slot
`item.actions`, finds the item's twin among items of its type by a word
of its title; picking one shows both, which stays and which goes, the
links that move or go and each field that differs, worked out by the same
`mergeFacts` the action runs. "keep the other" swaps them. Merge runs
`items.merge` as the person at the page; its undo is in the item's
history. Tested in `test/items.test.ts`.

Each refuses early with the field named (`items.field_unknown`,
`items.status`, `items.link_end`, …); the schema plugin checks the same in
the write chain for writes from anywhere. Injects `action.register`,
`graph.read`, `types.read`; the page side `find.index`, `here.read`,
`here.set`, `slot.fill`, `action.invoke`.
