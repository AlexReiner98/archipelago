/**
 * The style's colour and type sums, apart from the style's tokens and from
 * the theme plugin, so tokens.ts and theme.ts both read them and neither
 * reads the other at load: seeds into a palette in OKLCH, contrast, and a
 * typeface's faces as `@font-face` rules. Pure.
 */
import type { Tokens } from "./tokens.ts";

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
