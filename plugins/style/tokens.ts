/**
 * The style's tokens as data: colours for light and dark, type, space and
 * marks (spec/style.md). `css()` writes them as custom properties on the
 * page's root; nothing else here touches the page, so Node can read them.
 */
import { MARK_SHAPES, markGlyph, SIDES, verdictGlyph, type Token } from "../../spec/style.ts";
import { palette, type Seeds } from "./theme.ts";

export type Tokens = Partial<Record<Token, string>>;

/**
 * The page's own colours come from seeds, as a theme's do (theme.ts): a
 * violet accent over blue-tinted greys. A theme plugin lays its own over
 * these while it is on.
 */
export const SEEDS: Seeds = { accent: 288, tint: 265 };
const OWN = palette(SEEDS);

/** Colours by day. A token not named in `DARK` is the same by night. */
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
  "hue-1": "#5aa9e6",
  "hue-2": "#e07a5f",
  "hue-3": "#81b29a",
  "hue-4": "#e3b65f",
  "hue-5": "#9d79bc",
  "hue-6": "#4ecdc4",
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
};

/** How raised and how see-through things are: flat and solid, until a theme says otherwise. */
export const LOOK: Tokens = { shadow: "none", glass: "none" };

export const TYPE: Tokens = {
  font: '"Segoe UI Variable Text", "Segoe UI", ui-sans-serif, system-ui, sans-serif',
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
    "",
  ].join("\n");
}
