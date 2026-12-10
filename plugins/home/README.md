# home

Page side: the view **Home**, the page's home. Everything on the map in
one list, as a mail app or an issue tracker opens on.

- One line per item: its title, its kind and its status, newest first.
- **Open** and **Closed** tabs, with counts, by each status's side in its
  base. A query that names a side itself (`is:closed`) shows that side
  alone, with no tabs.
- The find line in the top bar ([find](../find/README.md), `find.query`)
  narrows the list, with the same terms.
- A line opens the item page at the right ([item](../item/README.md),
  `here.item`); the line open is marked.
- 50 lines at first; **Show more** adds 50.

It reads `find.index`, the page's copy of the map, and writes nothing.

| File | Runs | What it is |
|---|---|---|
| [view.ts](view.ts) | page | The view Home. Injects `find.index`, `here.read`, `here.set` and `slot.fill` |

Tests: [test/home.test.ts](../../test/home.test.ts).
