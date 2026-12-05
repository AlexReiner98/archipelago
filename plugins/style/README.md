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

The type is IBM Plex Sans, the brand's typeface, shipped in
`fonts/` under the SIL Open Font License ([OFL.txt](fonts/OFL.txt)):
regular, medium and semibold, Latin and Latin Extended, and a regular
italic, about 150 KB, each file fetched only when a character needs it.
Until it loads, and with the style off, the system's sans is drawn.

`view.ts` is the plugin `style-view`: every token as the page draws it now, day
and night side by side, as a section of the style plugin's own page in the
Plugins view (the slot `docs.page`). It is not a view in the list: a
reference for whoever builds a plugin.

## Themes

[theme.ts](theme.ts) makes a page's colours from a few seeds (the sums in
[colour.ts](colour.ts), which tokens.ts reads too), and makes a theme
plugin of them. The style's own colours come from seeds too (`SEEDS` in
tokens.ts: a violet accent over blue-tinted greys). A theme plugin lays
its colours over these while it is on; type, space, marks and the
verdicts' colours stay the style's, unless the theme names them. Six come with it, off until turned on from their cards in the
Plugins view: [theme-ember](../theme-ember/README.md) and
[theme-sea](../theme-sea/README.md) are seeds only;
[theme-frost](../theme-frost/README.md), [theme-prism](../theme-prism/README.md),
[theme-lavender](../theme-lavender/README.md) and
[theme-night](../theme-night/README.md) set tokens of their own.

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
- `second`: the second accent's hue (default: the accent's, turned 150°).
- `light`, `dark`: any tokens by day and by night, over what the seeds
  work out: an exact colour, a near-black `pick`, a gradient `surface`.
- `both`: tokens for day and night alike: `shadow`, `glass`, `radius`,
  `radius-control`, type (edition 16).
- `chosen`, `chosen-fg`: the option chosen in a filter, a fill (a colour
  or a gradient) and its words.
- `hues`: the six hues plugins colour their kinds with (the Landscape's
  particles), as six angles and a strength (`{ angles, chroma }`, default
  chroma 0.13). Without it, the style's own six.

The hues are made readable on each scheme's own background (`huesOn`,
`readable` in colour.ts): a colour too faint keeps its hue and strength and
moves away from the background, darker by day and lighter by night, until
it has 3:1 (`MARK`, what a mark needs to be seen). The style's own six are
drawn the same way, so by day they are a shade deeper than by night. A test
checks every hue of the style and of each theme that comes with it, by day
and by night: 3:1 on its background, and no two alike (`apart`, at least
0.08 in OKLab). A theme changes what the Landscape draws only through
these tokens: its background (`bg`, flat), its ink (`fg`, `dim`, `pick`,
`say`), its type (`font`) and its six hues. Shapes, status marks and the
layout stay the Landscape's.

`palette` works out `bg`, `panel`, `line`, `fg`, `dim`, `lit`, `pick`,
`say`, `pick-fg`, `accent-2`, `surface`, `chosen` and `chosen-fg` for day
and night (and a theme writes the plain look, no shadow or blur, unless it
names its own, so two themes on at once never mix) at fixed lightness steps, so any hue keeps the
style's contrast: text on the page and on the primary button at least
4.5:1, checked for every hue in `test/style.test.ts`. A theme that names
its own colours keeps the same contrast; the test checks the ones that
come with it. Add its entry to
`app/page-tree.ts` with `disabled: true` and turn it on from its card.
Two themes on at once: the later in the tree wins.

A theme may carry its own typefaces, in its own folder: `fonts` names
each family, where its files are (`new URL("./fonts/", import.meta.url)`)
and its faces (`file`, `weight`, `style`, `range`); the theme writes the
`@font-face` rules with its colours, and names the family first in
`both.font` to use it. The same `faces()` writes the style's own Plex.
