# style

Page side: the look every view shares, as data (tokens.ts). Sets the
tokens of [spec/style.md](../../spec/style.md) as custom properties on the
page's root: colours by day and by night, type, space, and the glyphs of
the marks. Needs nothing and nothing needs it: unloaded, every view falls
back to the system's own colours and font, with plain marks.

- By day on the root, by night when the system is dark, and either scheme
  on any element with `data-scheme="light"` or `"dark"`.
- Tokens made of others (`mark-done` is `held`, `control` is `panel`) are
  set again wherever a scheme is, so they follow it.
- Fires `style:changed` on `document` when its sheet comes or goes; views
  that draw glyphs or a canvas re-read then.

`view.ts` is the plugin `style-view`: every token as the page draws it now, day
and night side by side, as a section of the style plugin's own page in the
Plugins view (the slot `docs.page`). It is not a view in the list: a
reference for whoever builds a plugin.

## Themes

[theme.ts](theme.ts) makes a page's colours from a few seeds, and makes a theme
plugin of them. The style's own colours come from seeds too (`SEEDS` in
tokens.ts: a violet accent over blue-tinted greys). A theme plugin lays
its colours over these while it is on; type, space, marks, the verdicts'
colours and the plugins' hues stay the style's. Two come with it, off
until turned on from their cards in the Plugins view:
[theme-ember](../theme-ember/README.md) and [theme-sea](../theme-sea/README.md).

To make your own, a folder of its own (a card is a folder) with one file:

```ts
import { theme } from "../style/theme.ts";
export default theme("theme-moss", "Moss green over warm greys.", { accent: 140, tint: 80 });
```

- `accent`: the accent's hue in degrees (OKLCH): picked things, links, the
  primary button.
- `tint`: the greys' hue (default: the accent's); `grey`: how tinted they
  are (default 0.012, 0 is neutral).
- `chroma`: how strong the accent is (default 0.16).

`palette` works out `bg`, `panel`, `line`, `fg`, `dim`, `lit`, `pick` and
`say` for day and night at fixed lightness steps, so any hue keeps the
style's contrast: text on the page and on the primary button at least
4.5:1, checked for every hue in `test/style.test.ts`. Add its entry to
`app/page-tree.ts` with `disabled: true` and turn it on from its card.
Two themes on at once: the later in the tree wins.
