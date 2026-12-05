/**
 * Themes: a page's colours made from a few seeds, as a plugin of their own.
 *
 * A theme names a hue for its accent and one for its greys; `palette`
 * works out the colour tokens (spec/style.md) for day and night from them,
 * in OKLCH, so every theme keeps the same lightness steps and so the same
 * contrast. `theme()` makes the plugin: it lays its colours over the style
 * plugin's while it is on, and takes them away when it is off. Type, space,
 * marks, the verdicts' colours and the plugins' hues stay the style's.
 *
 * A theme may also set any token itself (edition 16): exact colours by day
 * and by night, and the look (`surface`, `shadow`, `glass`, rounding,
 * type) for both. What it names wins over what its seeds work out.
 *
 * Two themes on at once: the later in the config tree wins, as with slots.
 * Node can read this file; only `apply` touches the page.
 */
import { CHANGED } from "../../spec/style.ts";
import type { Context, Plugin } from "../../runtime/core.ts";
import { DERIVED, LOOK, SPACE, TYPE, type Tokens } from "./tokens.ts";

export type Seeds = {
  /** The accent's hue, in degrees: picked things, links, the primary button. */
  accent: number;
  /** The greys' hue, in degrees. Default: the accent's. */
  tint?: number;
  /** How strong the accent is, in OKLCH chroma. Default 0.16. */
  chroma?: number;
  /** How tinted the greys are. Default 0.012; 0 is neutral grey. */
  grey?: number;
  /** The second accent's hue. Default: the accent's, turned 150°. */
  second?: number;
  /** Tokens set by day, over the seeds' colours. */
  light?: Tokens;
  /** Tokens set by night, over the seeds' colours. */
  dark?: Tokens;
  /** Tokens set by day and by night: the look, rounding, type. */
  both?: Tokens;
  /**
   * Typefaces the theme carries, in its own folder: each family's faces,
   * read from `at` (the folder's address, `new URL("./fonts/", import.meta.url)`).
   * Name the family first in `both.font` to use it.
   */
  fonts?: { family: string; at: string | URL; faces: Face[] }[];
};

/** One file of a typeface: its weight, its style, and the characters it holds (`unicode-range`). */
export interface Face {
  file: string;
  weight: number | string;
  style?: "normal" | "italic";
  range?: string;
}

/** A family's faces as `@font-face` rules, one per file, shown in the fallback font until loaded. */
export function faces(family: string, at: string | URL, list: Face[]): string {
  const base = String(at).replace(/\/?$/, "/");
  return list
    .map(
      (f) =>
        `@font-face { font-family:${JSON.stringify(family)}; font-style:${f.style ?? "normal"}; font-weight:${f.weight}; font-display:swap; src:url(${JSON.stringify(base + f.file)}) format("woff2");${f.range ? ` unicode-range:${f.range};` : ""} }`,
    )
    .join(String.fromCharCode(10));
}

/** The colour tokens a theme sets. */
export const THEMED = ["bg", "panel", "line", "fg", "dim", "lit", "pick", "say", "pick-fg", "accent-2", "surface", "chosen", "chosen-fg"] as const;

/**
 * What a theme writes under its own: the style's type, space, look and the
 * tokens made of others (controls, surface, chosen), so two themes on at
 * once never mix. Whatever the later one leaves out is the style's, not the
 * other theme's. Read when a sheet is made: tokens.ts reads this file too.
 */
export const plain = (): Tokens => ({ ...TYPE, ...SPACE, ...LOOK, ...DERIVED });

const lin = (c: number) => (c >= 0.0031308 ? 1.055 * Math.pow(c, 1 / 2.4) - 0.055 : 12.92 * c);

/** OKLCH to linear sRGB (Björn Ottosson's matrices). */
function toLinear(l: number, c: number, h: number): [number, number, number] {
  const a = c * Math.cos((h * Math.PI) / 180);
  const b = c * Math.sin((h * Math.PI) / 180);
  const l_ = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m_ = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s_ = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l_ - 3.3077115913 * m_ + 0.2309699292 * s_,
    -1.2684380046 * l_ + 2.6097574011 * m_ - 0.3413193965 * s_,
    -0.0041960863 * l_ - 0.7034186147 * m_ + 1.707614701 * s_,
  ];
}

/** An OKLCH colour as hex, its chroma lowered until it fits in sRGB. */
export function oklch(l: number, c: number, h: number): string {
  let rgb = toLinear(l, c, h);
  while (c > 0 && rgb.some((x) => x < 0 || x > 1)) rgb = toLinear(l, (c = Math.max(0, c - 0.005)), h);
  return "#" + rgb.map((x) => Math.round(Math.min(1, Math.max(0, lin(x))) * 255).toString(16).padStart(2, "0")).join("");
}

/** A colour's relative luminance (WCAG). */
export function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

/** The contrast of two colours (WCAG), 1 to 21. */
export function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x! + 0.05) / (y! + 0.05);
}

/** A theme's colour tokens by day and by night. */
export function palette({ accent, tint = accent, chroma = 0.16, grey = 0.012, second = accent + 150 }: Seeds): { light: Tokens; dark: Tokens } {
  const g = (l: number, k = 1) => oklch(l, grey * k, tint);
  const a = (l: number, k = 1) => oklch(l, chroma * k, accent);
  const b = (l: number) => oklch(l, chroma, second % 360);
  const light: Tokens = { bg: g(0.982, 0.5), panel: "#ffffff", line: g(0.925), fg: g(0.24, 1.5), dim: g(0.5, 1.6), lit: a(0.93, 0.35), pick: a(0.53), say: a(0.53), "pick-fg": "#ffffff", "accent-2": b(0.6), surface: "var(--bg)", chosen: "var(--panel)", "chosen-fg": "var(--fg)" };
  const dark: Tokens = { bg: g(0.17), panel: g(0.205, 1.2), line: g(0.29, 1.3), fg: g(0.94, 0.6), dim: g(0.7, 1.4), lit: a(0.36, 0.4), pick: a(0.72), say: a(0.72), "pick-fg": g(0.17), "accent-2": b(0.75), surface: "var(--bg)", chosen: "var(--panel)", "chosen-fg": "var(--fg)" };
  return { light, dark };
}

const block = (t: Tokens) =>
  Object.entries(t)
    .map(([k, val]) => `--${k}:${val};`)
    .join(" ");

/** A theme's sheet: its day colours on the root, night's when the system is dark, and either on an element that asks. */
export function themeCss(seeds: Seeds): string {
  const made = palette(seeds);
  const light = { ...made.light, ...seeds.light };
  const dark = { ...made.dark, ...seeds.dark };
  return [
    `:root { ${block({ ...plain(), ...seeds.both, ...light })} }`,
    `@media (prefers-color-scheme: dark) { :root { ${block(dark)} } }`,
    `[data-scheme="light"] { ${block(light)} }`,
    `[data-scheme="dark"] { ${block(dark)} }`,
    "",
  ].join("\n");
}

/** A theme as a plugin: its colours over the style's while it is on. */
export function theme(id: string, about: string, seeds: Seeds): Plugin {
  return {
    id,
    about,
    apply(ctx: Context) {
      if (typeof document === "undefined") return;
      ctx.effect(() => {
        const el = document.createElement("style");
        el.dataset.plugin = id;
        el.textContent = [...(seeds.fonts ?? []).map((f) => faces(f.family, f.at, f.faces)), themeCss(seeds)].join(String.fromCharCode(10));
        document.head.append(el);
        document.dispatchEvent(new Event(CHANGED));
        return () => {
          el.remove();
          document.dispatchEvent(new Event(CHANGED));
        };
      });
    },
  };
}
