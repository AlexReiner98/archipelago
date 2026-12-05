import assert from "node:assert/strict";
import { test } from "node:test";
import { COMMON, type TypeInfo } from "../spec/types.ts";
import { glyph, read, shape, side, sheet, SHAPES, SIDES, TOKENS, v, VERDICTS, verdictGlyph } from "../spec/style.ts";
import { css, DARK, DERIVED, LIGHT, MARKS, SPACE, TYPE } from "../plugins/style/tokens.ts";
import { contrast, palette, THEMED, theme, themeCss } from "../plugins/style/theme.ts";

const work: TypeInfo = { name: "work", base: "work", statuses: { open: ["todo", "doing"], closed: ["done", "dropped"] }, fields: COMMON, trial: false, plugin: "work" };

test("the style sets every token the spec names, and only those", () => {
  const set = { ...LIGHT, ...DERIVED, ...TYPE, ...SPACE, ...MARKS };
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
      assert.ok(contrast(t.bg!, t.pick!) >= 4.5, `${accent} ${name}: words on a primary button`);
    }
  }
});

test("a theme sets only its colours, by day, by night and on an element that asks", () => {
  const out = themeCss({ accent: 60 });
  const { light, dark } = palette({ accent: 60 });
  assert.ok(out.startsWith(`:root { --bg:${light.bg};`));
  assert.ok(out.includes(`@media (prefers-color-scheme: dark) { :root { --bg:${dark.bg};`));
  assert.ok(out.includes(`[data-scheme="dark"] { --bg:${dark.bg};`));
  assert.doesNotMatch(out, /--text|--space|--held|--glyph/);
  const p = theme("theme-x", "a test theme", { accent: 60 });
  assert.equal(p.id, "theme-x");
});
