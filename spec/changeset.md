# changeset

A change, written in full. The journal keeps them, undo inverts them, and
they are what moves between two places (an export, a sync, a plugin's seed
data). Types: [changeset.ts](changeset.ts).

## Shape

```ts
{
  header: { actor, authority, plugin, action, reason, time, undoes?, run? },
  facts: [
    ["+", "e_1", "type",   "task"],
    ["+", "e_1", "title",  "Write the contracts"],
    ["-", "e_2", "status", "todo"],
    ["+", "e_2", "status", "doing"],
  ]
}
```

- A fact is `[op, id, field, value]`. `+` asserts, `-` retracts.
- A field holds one value. Changing it is `-` of the old value and `+` of
  the new one, in that order.
- An item is created by asserting its fields, `type` among them. A link is
  an item with `from` and `to` fields. Removing an item is retracting every
  field it has.
- A retraction always names the value it removes. That's what makes the
  set complete: the inverse is the facts reversed with each op flipped
  (`inverse()` in the types), and needs nothing read from the graph.
- `header.plugin` and `header.action` are always set: no change is made
  outside an action (see [action](action.md)).

## At rest: sealed values

Edition 15, proposed ([vault](vault.md)). What `graph.commit`, `graph.read`
and `graph.watch` carry is unchanged: plaintext. The journal keeps each
set **sealed**: a value that is content (a title, a note, a declared
field's text, number, date or JSON, a link's own fields) is written as
`{ "$k", "$n", "$c" }`, encrypted with the key of the item it is a field
of, and the header's `reason` and `authority.basis` with the set's own
key. Ids, field names, ops, `type`, `from`, `to`, choices, flags and ids in
fields stay clear.

- A retraction is written with the very sealed form of the assertion it
  removes, never sealed again, so the two are the same bytes. `inverse()`
  is the same function, and still needs nothing from the graph.
- Forgetting an item destroys its key, and each of its sealed values
  becomes its digest, `{ "$h": "<hex SHA-256>" }`, the same for an
  assertion and the retraction that names it. Replay pairs them by sealed
  form or digest, without a key.
- Read back from the journal, a value is opened for its reader, or is its
  digest where it was forgotten. A set holding a forgotten value can't be
  undone (`vault.forgotten`), and a forget itself can't be.

## Undo

Undo is a new change set: the inverse of the old one's facts, `undoes`
naming it, with its own actor, authority and reason. It goes through the
write chain like anything else.

The graph applies a retraction only when the field holds that value now.
If something has changed the field since, the undo is refused with
`graph.conflict` and says which facts no longer hold. Undoing the later
change first, or a fresh change, resolves it. Nothing is merged silently.

## The chain

Proposed with the move to Postgres (issue #99), not accepted yet. The
journal keeps the log tamper-evident: each change set it keeps holds the
hash of the one before it (SHA-256 over that set's canonical form: its id,
seq, committed time, header, facts, and its own hash of the one before;
object keys sorted, a sealed value written as its digest, so forgetting a
value never changes a hash), and a signature of its own hash by the
server's key. A fold of old sets is signed in their place, holding the
hash before the first and the hash of the last. `history.verify` checks
every set and names the first that doesn't hold: changed, removed or put
in outside the journal. The chain is the journal's: a committed set as the
graph and `graph.watch` carry it has no hash. Which key signs is the
vault's to give (`vault.sign`); until then the history plugin's config.

## What it is not

The log of change sets is the truth (decided 27 Nov 2026; it was the
graph until then). The history plugin keeps every one, and the graph's
tables are their projection: replayed in order, from nothing, they make
every item (`history.verify` checks). Maps sync by sending each other their
change sets, opened; each map seals what it takes with its own keys.
