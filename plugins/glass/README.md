# glass

A frame of floating glass panels over a backdrop ([spec](../../spec/frame.md)).
It fills `root` with the six regions, as [frame](../frame/README.md) does,
and every fill lands in it unchanged.

```
╭──────╮ ╭────────── top ──────────╮
│      │ ╰─────────────────────────╯
│ left │    center (clear)   ╭right╮      backdrop: behind it all
│      │                     ╰─────╯      over: above all
╰──────╯ ╭──────── bottom ─────────╮
         ╰─────────────────────────╯
```

## How it differs from frame

The behaviour is frame's, imported from it: the center shows the fill
`here.view` names ([center.ts](../frame/center.ts), with `wait`), the sides
stack their fills and fold to a rail ([fold.ts](../frame/fold.ts)), `over`
lies above all, and a region with no fills takes no room. The folds are
frame's page key `frame.folded`, so they carry over between the two frames;
with frame off that key isn't declared, and glass keeps them in its own,
`glass.folded`.

The look is its own:

- **Backdrop:** the slot `glass.backdrop` (merge `one`) fills the whole
  window behind everything. With nothing in it the page is `bg`. The
  [backdrop](../backdrop/README.md) plugin fills it.
- **Panels:** top, left, right and bottom are frosted cards, inset from the
  window's edge (`space-4`) with gaps between them: `surface`,
  `surface-line`, `radius-l`, `shadow` and a blur of `surface-blur`
  (style edition 16). Until a style sets those, each falls back to a token
  of before (`panel`, `line`, `radius`), so the page still reads.
- **Left** runs the full height, a tall card; top and bottom span the center
  and the right. A region with no fills has no track, so no gap is left for
  it ([layout.ts](layout.ts)).
- **Center** is no panel: it is clear, so a view's own cards (the
  [grid](../grid/README.md)'s) float over the backdrop.

## Config

- `folded`: the fills folded to a rail when the page opens, as
  `plugin/name` (shipped: `harness/run`).
- `wait`: the center shows nothing until `here.view` first names a fill
  that is there (shipped: on).

## Turn it on

It sits before `frame` in the page tree, off. On, it fills `root` ahead of
frame (merge `one`, first in the tree wins):

```
page.set { plugin: "glass", on: true }
page.set { plugin: "backdrop", on: true }
```

Turn it off again, or undo the change, and frame is back.

Injects `slot.declare`, `slot.fill`, `slot.read`, `here.read`, `here.set`
and `here.declare`. Its layout is tested in `test/glass.test.ts`. Its sheet
uses style tokens only.
