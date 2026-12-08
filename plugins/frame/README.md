# frame

The frame we ship ([spec](../../spec/frame.md)). It fills `root` with the six
regions and nothing in them. Any plugin that fills `root` can take its place.

```
┌──────────── top ────────────┐
├ left ┬──── center ────┬ right ┤   over: above all
├──────┴──── bottom ────┴───────┤
```

- **A region with no fills takes no room.**
- **Top:** three zones, each fill in the one its root names with the
  parts' `TOP` ([sdk/ui.ts](../../sdk/ui.ts)): `start` (the name and the
  view shown) on the left, `mid` (what the view offers, such as find) after
  it, and `end` (facts about the map) on the right; a fill that names none
  sits at the end. A view without a `mid` moves nothing. Under 52rem the
  facts show only their marks. It takes the theme's `glass`.
- **Bottom:** fills in a row, in config order.
- **Left and right:** fills stacked, sharing the height, each under its
  `title` when there are two or more. Widths are the
  tokens `frame-left` and `frame-right`, at most 28% and 32% of the window.
- **Folding:** a side folds to a thin rail with its fills' titles, from a
  tab on its inner edge ([fold.ts](fold.ts)). A title on the rail opens
  that fill; the rest of the rail opens them all. In an open side, a fill's
  title shuts it to one line, and a click on that line opens it again.
  The folded fills are the page key `frame.folded` (fill keys,
  `plugin/name`); a side is a rail when every fill it shows is folded. The
  page starts with the config's `folded` (none, as shipped), and any plugin
  opens one by taking its fill out of the list.
- **Center:** one fill at a time, the one `here.view` names, else the first. A fill taller than the center scrolls inside it, between the top and the bottom: a view need not bring its own scroller.
  The frame sets `here.view` to what it shows, read again first: a plugin
  reloading takes its fill away and puts it back, and a render made in
  between never stands another fill in for a view already back. The
  [views](../views/README.md) pick it. With the config's `wait` (on, as
  shipped), the center shows nothing until `here.view` first names a fill
  that is there ([center.ts](center.ts)): a page opened on a view (its URL)
  never paints another view first, whichever plugin's fill registered
  first.
- **Over:** a layer above the page. Only its fills take the pointer.
- **The host's links:** the config's `links` ([spec](../../spec/frame.md),
  "The host's links"), each `{ label, href, title? }`, show as plain links
  at the end of the top bar, after the facts, in the order given
  ([links.ts](links.ts)). A link with no label, or whose href is neither a
  path on this origin nor an http(s) URL, is dropped, and any past eight.
  As shipped there are none, and nothing shows; with links and no top
  fills, the top bar shows them alone. A host sets them where it serves
  the page's tree:
  `{ id: "frame", plugin: "plugins/frame/index.ts", config: { …, links: [{ label: "Account", href: "/account" }] } }`.

Injects `slot.fill`, `slot.read`, `here.read`, `here.set` and
`here.declare`. The folds and the host's links are tested in `test/frame.test.ts`. Its sheet uses
style tokens only.
