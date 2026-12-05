/**
 * The style's tokens as data: colours for light and dark, type, space and
 * marks (spec/style.md). `css()` writes them as custom properties on the
 * page's root; nothing else here touches the page, so Node can read them.
 */
import { MARK_SHAPES, markGlyph, SIDES, verdictGlyph, type Token } from "../../spec/style.ts";
import { faces, huesOn, palette, type Face, type Seeds } from "./colour.ts";

export type Tokens = Partial<Record<Token, string>>;

/**
 * The page's own colours come from seeds, as a theme's do (theme.ts): a
 * violet accent over blue-tinted greys. A theme plugin lays its own over
 * these while it is on.
 */
export const SEEDS: Seeds = { accent: 288, tint: 265 };
const OWN = palette(SEEDS);

/** Colours by day. A token not named in `DARK` is the same by night. */
/**
 * The six hues plugins colour their kinds with (the Landscape's particles,
 * the Then view's lanes). Each scheme draws them readable on its own
 * background (`huesOn`): as they are by night, darker by day. A theme may
 * name its own (`hues`); one that doesn't gets these, made readable on its
 * background the same way.
 */
export const HUE: Tokens = {
  "hue-1": "#5aa9e6",
  "hue-2": "#e07a5f",
  "hue-3": "#86b46d",
  "hue-4": "#e3b65f",
  "hue-5": "#9d79bc",
  "hue-6": "#4ecdc4",
};

export const LIGHT: Tokens = {
  ...OWN.light,
  held: "#1f8a4c",
  failed: "#c8322d",
  quiet: "#9a978f",
  write: "#e8912d",
  fire: "#3fb27f",
  owner: "#b06ee8",
  learned: "#d99a2b",
  schema: "#8c9bb0",
  harness: "#d97757",
  ...huesOn(Object.values(HUE).map(String), String(OWN.light.bg)),
};

/**
 * Tokens made of others. A custom property resolves where it is set, so
 * these are set again wherever a scheme is, to follow it.
 */
export const DERIVED: Tokens = {
  "mark-fresh": "var(--dim)",
  "mark-moving": "var(--pick)",
  "mark-done": "var(--held)",
  "mark-gone": "var(--quiet)",
  control: "var(--panel)",
  "control-fg": "var(--fg)",
  "control-line": "color-mix(in srgb, var(--dim) 70%, var(--line))",
  surface: "var(--bg)",
  chosen: "var(--panel)",
  "chosen-fg": "var(--fg)",
};

/** Colours by night. */
export const DARK: Tokens = {
  ...OWN.dark,
  held: "#56d39b",
  failed: "#ef6b63",
  quiet: "#77746d",
  write: "#eda04a",
  fire: "#4cc27e",
  owner: "#c58af9",
  learned: "#e8b04a",
  schema: "#8c9bb0",
  harness: "#e0896a",
  ...huesOn(Object.values(HUE).map(String), String(OWN.dark.bg)),
};

/** How raised and how see-through things are: flat and solid, until a theme says otherwise. */
export const LOOK: Tokens = { shadow: "none", glass: "none" };

export const TYPE: Tokens = {
  font: '"IBM Plex Sans", "Segoe UI Variable Text", "Segoe UI", ui-sans-serif, system-ui, sans-serif',
  mono: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
  "text-xs": "11px",
  "text-s": "12px",
  "text-m": "13px",
  text: "15px",
  "text-l": "20px",
  leading: "1.5",
  bold: "600",
};

export const SPACE: Tokens = {
  "space-1": "4px",
  "space-2": "6px",
  "space-3": "8px",
  "space-4": "12px",
  "space-5": "20px",
  radius: "10px",
  "radius-control": "10px",
  "frame-left": "260px",
  "frame-right": "360px",
};

/** Each shape at each side: hollow, half, full, and full again (a later closed status is told by its colour). */
const DRAWN: Record<(typeof MARK_SHAPES)[number], string[]> = {
  square: ["□", "◧", "■", "■"],
  diamond: ["◇", "◈", "◆", "◆"],
  circle: ["○", "◐", "●", "●"],
  triangle: ["△", "◭", "▲", "▲"],
  // Edition 10. No half pentagon or hexagon is a letter: half is drawn full, its colour (mark-moving) tells it.
  pentagon: ["⬠", "⬟", "⬟", "⬟"],
  hexagon: ["⬡", "⬢", "⬢", "⬢"],
};

export const MARKS: Tokens = {
  ...Object.fromEntries(MARK_SHAPES.flatMap((s) => SIDES.map((side, i) => [markGlyph(s, side), `"${DRAWN[s][i]}"`]))),
  [verdictGlyph("held")]: '"✓"',
  [verdictGlyph("failed")]: '"✕"',
  [verdictGlyph("quiet")]: '"○"',
  [verdictGlyph("none")]: '"·"',
};

/**
 * The brand's typeface, IBM Plex Sans, shipped with the style (fonts/, SIL
 * Open Font License): regular, medium and semibold, and regular italic, in
 * Latin and Latin Extended. Read from this server, never from the network;
 * shown in the system's font until it has loaded.
 */
const LATIN = "U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD";
const LATIN_EXT = "U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF";
/** The faces shipped: regular, medium and semibold in both subsets, and regular italic in Latin. */
export const FACES: Face[] = [
  ...[400, 500, 600].flatMap((weight) => [
    { file: `ibm-plex-sans-latin-${weight}-normal.woff2`, weight, range: LATIN },
    { file: `ibm-plex-sans-latin-ext-${weight}-normal.woff2`, weight, range: LATIN_EXT },
  ]),
  { file: "ibm-plex-sans-latin-400-italic.woff2", weight: 400, style: "italic", range: LATIN },
];
/** The brand's faces as CSS, read from `at` (this server). */
export const fonts = (at = "/plugins/style/fonts"): string => faces("IBM Plex Sans", at, FACES);

const block = (t: Tokens) =>
  Object.entries(t)
    .map(([k, val]) => `--${k}:${val};`)
    .join(" ");

/**
 * The tokens as a style sheet: the root's properties, night's over them
 * when the system is dark, and either scheme on any element that asks for
 * it with `data-scheme`.
 */
export function css(): string {
  const day = block({ ...LIGHT, ...DERIVED });
  const night = block({ ...LIGHT, ...DARK, ...DERIVED });
  return [
    `:root { color-scheme:light dark; ${block({ ...TYPE, ...SPACE, ...LOOK, ...MARKS })} ${day} }`,
    `@media (prefers-color-scheme: dark) { :root { ${night} } }`,
    `[data-scheme="light"] { color-scheme:light; ${day} }`,
    `[data-scheme="dark"] { color-scheme:dark; ${night} }`,
    fonts(),
    "",
  ].join("\n");
}
