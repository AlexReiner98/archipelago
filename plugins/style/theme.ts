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
import { DERIVED, HUE, LOOK, SPACE, TYPE, type Tokens } from "./tokens.ts";
import { faces, huesOn, oklch, palette, type Seeds } from "./colour.ts";

export { apart, contrast, faces, huesOn, luminance, MARK, oklch, palette, readable, toOklch, type Face, type Seeds } from "./colour.ts";

/** The colour tokens a theme sets. */
export const THEMED = ["bg", "panel", "line", "fg", "dim", "lit", "pick", "say", "pick-fg", "accent-2", "surface", "chosen", "chosen-fg"] as const;

/**
 * What a theme writes under its own: the style's type, space, look and the
 * tokens made of others (controls, surface, chosen), so two themes on at
 * once never mix. Whatever the later one leaves out is the style's, not the
 * other theme's. Read when a sheet is made.
 */
export const plain = (): Tokens => ({ ...TYPE, ...SPACE, ...LOOK, ...DERIVED });

/** The colours a theme's six hues start from: its own angles, or the style's six. */
const huesOf = (seeds: Seeds): string[] =>
  seeds.hues ? seeds.hues.angles.slice(0, 6).map((a) => oklch(0.7, seeds.hues!.chroma ?? 0.13, a)) : Object.values(HUE).map(String);

const block = (t: Tokens) =>
  Object.entries(t)
    .map(([k, val]) => `--${k}:${val};`)
    .join(" ");

/** A theme's sheet: its day colours on the root, night's when the system is dark, and either on an element that asks. */
export function themeCss(seeds: Seeds): string {
  const made = palette(seeds);
  const lightBg = String(seeds.light?.bg ?? made.light.bg);
  const darkBg = String(seeds.dark?.bg ?? made.dark.bg);
  // The hues, made readable on this theme's own background in each scheme; a token it names itself wins.
  const light = { ...huesOn(huesOf(seeds), lightBg), ...made.light, ...seeds.light };
  const dark = { ...huesOn(huesOf(seeds), darkBg), ...made.dark, ...seeds.dark };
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
    category: "look",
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
