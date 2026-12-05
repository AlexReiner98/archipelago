import assert from "node:assert/strict";
import { test } from "node:test";
import { COMMON, type TypeInfo } from "../spec/types.ts";
import { glyph, HUES, read, shape, side, sheet, SHAPES, SIDES, TOKENS, v, VERDICTS, verdictGlyph } from "../spec/style.ts";
import { existsSync } from "node:fs";
import { css, DARK, FACES, DERIVED, LIGHT, LOOK, MARKS, SPACE, TYPE } from "../plugins/style/tokens.ts";
import { apart, contrast, faces, MARK, palette, readable, toOklch, THEMED, theme, themeCss, type Seeds } from "../plugins/style/theme.ts";
import { SEEDS as FROST } from "../plugins/theme-frost/index.ts";
import { SEEDS as LAVENDER } from "../plugins/theme-lavender/index.ts";
import { SEEDS as NIGHT } from "../plugins/theme-night/index.ts";
import { SEEDS as PRISM } from "../plugins/theme-prism/index.ts";

const NL = String.fromCharCode(10);
const work: TypeInfo = { name: "work", base: "work", statuses: { open: ["todo", "doing"], closed: ["done", "dropped"] }, fields: COMMON, trial: false, plugin: "work" };

test("the style sets every token the spec names, and only those", () => {
  const set = { ...LIGHT, ...DERIVED, ...TYPE, ...SPACE, ...LOOK, ...MARKS };
  assert.deepEqual(Object.keys(set).sort(), Object.keys(TOKENS).sort());
  for (const k of Object.keys(DARK)) assert.ok(k in LIGHT, `${k} by night has a day value`);
});

test("every shape has a glyph at every side, and every verdict one", () => {
  for (const s of SHAPES) for (const at of SIDES) assert.match(MARKS[glyph(s, at)]!, /^".+"$/);
  for (const x of VERDICTS) assert.match(MARKS[verdictGlyph(x)]!, /^".+"$/);
});

test("a view's sheet gives each token a plain fallback, and leaves other properties alone", () => {
  assert.equal(sheet(".a { color:var(--fg); width:var(--own); }"), ".a { color:var(--fg, CanvasText); width:var(--own); }");
  assert.equal(v("text-s"), "var(--text-s, 11px)");
});

test("with no page, a token reads as its plain value, quotes gone", () => {
  assert.equal(read("fg"), "CanvasText");
  assert.equal(read(glyph("circle", "done")), "+");
});

test("the mark rule: shape from the base, side from the status", () => {
  assert.deepEqual(["todo", "doing", "done", "dropped"].map((s) => side(work, s)), ["fresh", "moving", "done", "gone"]);
  assert.equal(shape(["question", "work"], work), "diamond");
  assert.equal(shape(["a", "b", "c", "d", "work"], work), "square", "round again past the last shape");
});

test("the sheet sets the root by day, by night when the system is dark, and either on an element that asks", () => {
  const out = css();
  assert.ok(out.startsWith(`:root { color-scheme:light dark;`) && out.split("\n")[0]!.includes(`--fg:${LIGHT.fg};`));
  assert.ok(out.includes(`@media (prefers-color-scheme: dark) { :root {`) && out.split("\n")[1]!.includes(`--fg:${DARK.fg};`));
  assert.match(out, /\[data-scheme="dark"\] \{ color-scheme:dark;.*--mark-done:var\(--held\);/);
});

test("a theme's colours keep their contrast at every hue, by day and by night", () => {
  for (let accent = 0; accent < 360; accent += 15) {
    const { light, dark } = palette({ accent });
    assert.deepEqual(Object.keys(light).sort(), [...THEMED].sort());
    for (const [t, name] of [[light, "day"], [dark, "night"]] as const) {
      assert.ok(contrast(t.fg!, t.bg!) >= 12, `${accent} ${name}: text`);
      assert.ok(contrast(t.dim!, t.panel!) >= 4.5, `${accent} ${name}: dim words on a panel`);
      assert.ok(contrast(t.pick!, t.bg!) >= 4.5, `${accent} ${name}: the accent`);
      assert.ok(contrast(t["pick-fg"]!, t.pick!) >= 4.5, `${accent} ${name}: words on a primary button`);
    }
  }
});

test("a theme sets its colours, its hues and the style's look under its own, by day, by night and on an element that asks; never the verdicts or glyphs", () => {
  const out = themeCss({ accent: 60 });
  const { light, dark } = palette({ accent: 60 });
  const [day = "", night = ""] = out.split(NL);
  assert.ok(day.includes(`--bg:${light.bg};`) && day.includes("--shadow:none;") && day.includes("--bold:600;") && day.includes(`--control:${DERIVED.control};`), "two themes on at once never mix: each names its whole look");
  assert.ok(night.startsWith("@media (prefers-color-scheme: dark) { :root {") && night.includes(`--bg:${dark.bg};`));
  assert.ok(out.includes(`[data-scheme="dark"] {`) && out.split(NL)[3]!.includes(`--bg:${dark.bg};`));
  assert.match(day, /--hue-6:#/);
  assert.match(night, /--hue-1:#/, "by night too, so a theme's day hues never stay on in the dark");
  assert.doesNotMatch(out, /--held:|--glyph-/);
  const p = theme("theme-x", "a test theme", { accent: 60 });
  assert.equal(p.id, "theme-x");
});

/** A sheet's tokens in one block: `--name:value;` pairs. */
const tokensIn = (line: string) => Object.fromEntries([...line.matchAll(/--([a-z0-9-]+):([^;]+);/g)].map((m) => [m[1]!, m[2]!]));

test("the hues: every one readable on its background by day and by night, and no two alike, in the style and in every theme", () => {
  const check = (name: string, scheme: Record<string, string>) => {
    const hues = HUES.map((h) => scheme[h]!);
    for (const [i, h] of hues.entries()) assert.ok(contrast(h, scheme.bg!) >= MARK, `${name}: hue-${i + 1} ${h} on ${scheme.bg} is ${contrast(h, scheme.bg!).toFixed(2)}:1`);
    for (let i = 0; i < 6; i++) for (let j = i + 1; j < 6; j++) assert.ok(apart(hues[i]!, hues[j]!) >= 0.08, `${name}: hue-${i + 1} and hue-${j + 1} look alike`);
  };
  check("the style by day", { ...LIGHT } as Record<string, string>);
  check("the style by night", { ...LIGHT, ...DARK } as Record<string, string>);
  for (const [name, seeds] of Object.entries({ FROST, PRISM, LAVENDER, NIGHT, plain: { accent: 200 } as Seeds })) {
    const [day = "", night = ""] = themeCss(seeds).split(NL);
    check(`${name} by day`, tokensIn(day));
    check(`${name} by night`, { ...tokensIn(day), ...tokensIn(night) });
  }
  // A colour already readable stays as it is; one too faint keeps its hue and moves away from the background.
  assert.equal(readable("#000000", "#ffffff"), "#000000");
  const pale = readable("#e3b65f", "#f7f9fd");
  assert.ok(contrast(pale, "#f7f9fd") >= MARK && Math.abs(toOklch(pale)[2] - toOklch("#e3b65f")[2]) < 6);
});

test("a theme may set any token itself, over its seeds: the look for both, colours by day and by night", () => {
  const out = themeCss({ accent: 60, both: { radius: "16px", glass: "blur(8px)" }, light: { pick: "#111111" }, dark: { surface: "#000000" } });
  const [day, night] = out.split(NL);
  assert.ok(day!.includes("--radius:16px;") && day!.includes("--glass:blur(8px);") && day!.includes("--pick:#111111;"));
  assert.ok(night!.includes("--surface:#000000;") && !night!.includes("--pick:#111111;"));
  assert.ok(out.includes(`[data-scheme="light"] {`) && out.split(NL)[2]!.includes("--pick:#111111;"));
});

test("the four themes that come with it keep their words readable, by day and by night", () => {
  const solid = (c?: string) => !!c && /^#[0-9a-f]{6}$/i.test(c);
  for (const [name, seeds] of [["frost", FROST], ["prism", PRISM], ["lavender", LAVENDER], ["night", NIGHT]] as [string, Seeds][]) {
    for (const scheme of ["light", "dark"] as const) {
      const t = { ...palette(seeds)[scheme], ...seeds[scheme] };
      const at = `${name} ${scheme}`;
      assert.ok(contrast(t.fg!, t.bg!) >= 12, `${at}: text`);
      assert.ok(contrast(t.dim!, t.bg!) >= 4.5, `${at}: dim words`);
      assert.ok(contrast(t.pick!, t.bg!) >= 4.5, `${at}: the accent`);
      assert.ok(contrast(t["pick-fg"]!, t.pick!) >= 4.5, `${at}: words on a primary button`);
      if (solid(t.panel)) assert.ok(contrast(t.dim!, t.panel!) >= 4.5, `${at}: dim words on a panel`);
      if (solid(t.chosen) && solid(t["chosen-fg"])) assert.ok(contrast(t["chosen-fg"]!, t.chosen!) >= 4.5, `${at}: words on the chosen option`);
    }
  }
});

test("the brand's faces are shipped with the style, and its sheet names them first in the font", () => {
  for (const f of FACES) assert.ok(existsSync(new URL(`../plugins/style/fonts/${f.file}`, import.meta.url)), f.file);
  const sheet = css();
  assert.equal(sheet.match(/@font-face/g)?.length, FACES.length);
  assert.match(sheet, /src:url\("\/plugins\/style\/fonts\/ibm-plex-sans-latin-400-normal\.woff2"\)/);
  assert.match(String(TYPE.font), /^"IBM Plex Sans", /);
});

test("faces: one rule per file, read from the folder given, its style and range kept", () => {
  const out = faces("Moss Sans", new URL("https://example.org/plugins/theme-moss/fonts"), [
    { file: "moss-400.woff2", weight: 400 },
    { file: "moss-400-italic.woff2", weight: 400, style: "italic", range: "U+0000-00FF" },
  ]);
  const rules = out.split(String.fromCharCode(10));
  const [one = "", two = ""] = rules;
  assert.equal(rules.length, 2);
  assert.match(one, /font-family:"Moss Sans"; font-style:normal; font-weight:400;/);
  assert.match(one, /src:url\("https:\/\/example\.org\/plugins\/theme-moss\/fonts\/moss-400\.woff2"\)/);
  assert.doesNotMatch(one, /unicode-range/);
  assert.match(two, /font-style:italic; .* unicode-range:U\+0000-00FF; \}$/);
});

test("the style's tokens never import the theme plugin: a theme loaded first would find its sums unset", async () => {
  const { readFile } = await import("node:fs/promises");
  const src = await readFile(new URL("../plugins/style/tokens.ts", import.meta.url), "utf8");
  assert.doesNotMatch(src, /from "\.\/theme\.ts"/);
});
