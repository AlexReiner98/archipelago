# backdrop

Page side. What shows behind the glass frame's panels: a few large soft
shapes over the page's background, like light on frosted plastic, drifting
slowly. The glass blurs over them, so they are cheap: plain blurred
gradients, no canvas, no WebGL.

```
backdrop ─fill─▶ glass.backdrop ─▶ the glass frame, behind every region, full size
```

| File | What it is |
|---|---|
| [index.ts](index.ts) | The view and its sheet. Injects `slot.fill` |
| [shapes.ts](shapes.ts) | Where the shapes go, from the seed and the count; pure, tested in `test/backdrop.test.ts` |

## The slot it fills

`glass.backdrop`, which the glass frame ([glass](../glass/README.md))
declares (`one`) and draws absolutely behind its regions. Without the glass
frame the fill waits, shown nowhere, as any fill for an undeclared slot does
([spec/slot.md](../../spec/slot.md)).

The layer takes no pointer events and keeps no colours of its own
([spec/style.md](../../spec/style.md)): the background is `bg`, shade is
`fg` and light is `panel`, each mixed into transparent with `color-mix()`.
By day the shapes read as soft shadow, by night as soft light, and a style
that changes its tokens changes the backdrop with them.

## Config

```
page.set { plugin: "backdrop", config: { shapes: 6, seed: 3, motion: false } }
```

| Key | Default | What |
|---|---|---|
| `shapes` | 4 | How many, from 1 to 8 |
| `seed` | 1 | Which: the same seed draws the same shapes, on every machine |
| `motion` | true | Whether they drift (transform only, 40 to 90 s each way); never under `prefers-reduced-motion` |

## Turning it on

It is off in the page tree. Turn it on with the glass frame:

```
page.set { plugin: "glass", on: true }
page.set { plugin: "backdrop", on: true }
```

Off again (`on: false`), its sheet and its fill go; `history.undo` takes
either back.
