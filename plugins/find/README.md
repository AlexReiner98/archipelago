# find

Page side. The map as the page holds it, and the queries run over it.

- Provides `find.index`: every item and link of a type defined now
  (`types.read`), read in bounded pages through `graph.read` and kept live
  by `graph.watch` (an item it didn't hold that a change gives a shown type,
  such as a node moved to a record, is read whole). Where sight is enforced
  (plugins/share) it follows what the person sees: a set that gives or takes
  away a `shared_with`, `member_of` or `acts_for` makes it read everything
  again, and an item taken out of a whole (a `part_of` taken away) is read
  again and dropped when the read gives nothing. When the types change it
  is read again, one read at a time: types that change during a read are read
  once more after it, so it ends with the types there are and one watch. Once
  the plugin is unloading nothing more is read: a read already under way stops
  there and watches nothing. `run(query)` answers a query over it
  (query.ts).

The search line, its suggestions and the command line were taken out on
10 Dec 2026: a person finds what they need in a plugin's view, not by
searching the map (guide/ui.md, "Useful first").

## Queries

| Term | Matches |
|---|---|
| words | titles holding every word |
| `is:open` `is:closed` | the status's side in its base |
| `status:x` `type:x` | a status; a type or its base |
| `in:<id>` | the item and all that is part_of it (an id, or a title, underscores for spaces) |
| `near:<id>` | the item and what it is linked to (an id, or a title: `near:Frontend`) |
| `id:<id>` | the item |
| `as_of:<date>` | records true in the world then: `as_of` on or before it, and no `valid_to` or one after it; an item with no `as_of` fails it ([record](../record/README.md)) |

An empty query is `is:open`. At most 150 items come back, and the links
among them. Writes nothing.

## Why nothing

A query that finds nothing says why, in its result: `missing`, the words no
title in its pool holds (the pool is the map, or what `in:` `near:` `id:`
give); or else `empty_by`, the term that left nothing (`id:nope`,
`status:blocked`, `as_of:2010-01-01`). When every word is in some title but
no one title holds them all, it names neither. There are no synonyms:
matching stays strict, so "nothing" is an honest "not on the map under that
word", and the reader picks another word.
