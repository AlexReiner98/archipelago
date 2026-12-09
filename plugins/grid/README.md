# grid

Page side. A view of tiles: a plugin adds a small part of a page, a tile,
instead of a whole view, and the grid lays the tiles out.

```
plugin ─fill─▶ grid.tile ─▶ the grid (center, "Grid") ─▶ a card per tile, under its title
```

| File | What it is |
|---|---|
| [index.ts](index.ts) | The view, and the slot `grid.tile`. Injects `slot.declare`, `slot.fill`, `slot.read` |
| [layout.ts](layout.ts) | Order and sizes from the config and the width; pure, tested in `test/grid.test.ts` |

## A tile

Fill the slot `grid.tile` (`many`) with a component and a `title`:

```ts
ctx.get<SlotFill>("slot.fill").fill({ slot: "grid.tile", name: "doing", title: "In progress", view: Tile });
```

The grid draws it in a card under its title, frosted glass from the style's
glass tokens ([spec/style.md](../../spec/style.md), edition 16) over
whatever is behind the grid, which stays transparent. It gives the tile
`{ size: { w, h } }`, its width and height in cells, so a bigger tile can
show more. A tile keeps
to the style tokens and keeps its reads bounded, like any view. It goes when
its plugin unloads. Four come with this repository: Today
([history](../history/README.md)), In progress and The map
([find](../find/README.md)), and Agents now ([claim](../claim/README.md)),
each plugin's tiles their own entry, so they go on and off apart from its view.

## Arranging

Order and size are the grid's config, keyed by `plugin/name`, so a person and
an agent change them the same way, and `history.undo` takes it back:

```
page.set { plugin: "grid", config: { sizes: { "history-tile/today": { w: 2, h: 2 } }, order: ["find-tile/doing"] } }
```

| Key | Default | What |
|---|---|---|
| `sizes` | 1 by 1 | `{ w, h }` per tile; `w` fits the columns there are, `h` at most 4 |
| `order` | the tree's | Tiles to put first, in this order; the rest follow in the config tree's |
| `columns` | 4 | The most columns, however wide |
| `min` | 260 | The narrowest a column gets, in px |

A tile is hidden like any fill, with the renderer's `arrange` (`"off"`,
[spec/frame.md](../../spec/frame.md)). The grid keeps nothing of its own.
