/**
 * sdk/ui.ts: the parts views are built from. They draw only with the
 * style's tokens, and say a status in words with a mark, never by colour
 * alone (guide/ui.md).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { TOKENS } from "../spec/style.ts";
import { ahead, Row, Status, toggled, UI_CSS, type Tone } from "../sdk/ui.ts";

/** Every string in a vnode tree, in order. */
function text(node: unknown): string {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(text).join("");
  const v = node as { type: unknown; props: { children?: unknown } };
  if (typeof v.type === "function") return text((v.type as (p: unknown) => unknown)(v.props));
  return text(v.props?.children);
}

test("ui: the sheet uses only the style's tokens, and no colour of its own", () => {
  const used = [...UI_CSS.matchAll(/var\(--([a-z0-9-]+)\)/g)].map((m) => m[1]!);
  assert.ok(used.length > 20);
  for (const name of used) assert.ok(name in TOKENS, `--${name} is not a style token`);
  assert.doesNotMatch(UI_CSS, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
});

/** Whether a vnode tree draws an svg. */
function draws(node: unknown): boolean {
  if (node == null || typeof node !== "object") return false;
  if (Array.isArray(node)) return node.some(draws);
  const v = node as { type: unknown; props: { children?: unknown } };
  if (v.type === "svg") return true;
  if (typeof v.type === "function") return draws((v.type as (p: unknown) => unknown)(v.props));
  return draws(v.props?.children);
}

test("ui: a status says itself in words with a drawn mark, whatever its tone", () => {
  for (const tone of ["todo", "check", "done", "bad", "off"] as Tone[]) {
    const tag = Status({ tone, children: "Needs you" });
    assert.equal(text(tag), "Needs you", tone);
    assert.ok(draws(tag), `${tone}: no drawn mark`);
  }
});

test("ui: a row shows what was chosen, and leaves the column empty when nothing was", () => {
  const answered = text(Row({ status: "Answered", title: "Example vendor", answer: "Business · software", aside: "$1.00" }));
  assert.match(answered, /Example vendor.*Business · software.*\$1\.00/);
  const open = text(Row({ status: "Needs you", title: "Example vendor", aside: "$1.00" }));
  assert.doesNotMatch(open, /not answered/i);
});

test("ui: a row reads as a task list does: what it is, what was chosen, then its status", () => {
  const row = text(Row({ status: "Needs you", title: "Example vendor", answer: "Business · software", aside: "$1.00" }));
  assert.match(row, /Example vendor.*Business · software.*Needs you.*\$1\.00/);
});

test("ui: opening a row leaves the others open, as most lists do", () => {
  const one = toggled(new Set(), "a");
  const two = toggled(one, "b");
  assert.deepEqual([...two].sort(), ["a", "b"]);
  assert.deepEqual([...toggled(two, "a")], ["b"]);
});

test("ui: a field's label sits above its control, and the parts include a toast", () => {
  assert.match(UI_CSS, /\.ui-field \{ display:grid; grid-template-columns:minmax\(0, 28rem\);/);
  assert.match(UI_CSS, /\.ui-toast \{ position:fixed; left:/);
});

test("ui: a view built from the parts keeps no colours of its own", () => {
  for (const dir of readdirSync("plugins")) {
    const file = `plugins/${dir}/view.ts`;
    if (!existsSync(file)) continue;
    const src = readFileSync(file, "utf8");
    if (!src.includes("sdk/ui.ts")) continue;
    assert.doesNotMatch(src, /#[0-9a-f]{3,8}\b(?![-\w])|rgba?\(/i, `${file} has a colour of its own`);
  }
});

test("ui: what was chosen still shows under the title in a wide row or a narrow column", () => {
  const row = Row({ status: "Out", title: "Tripod 1", answer: "With Pat Lee", aside: "Dec 17", wide: true });
  assert.match(text(row), /Tripod 1With Pat Lee/);
  assert.match(UI_CSS, /\.ui-row\.wide \.ui-row-said \{ display:block;/);
  assert.match(UI_CSS, /\.ui-row\.wide > \.ui-row-head \{ grid-template-columns:minmax\(0, 1fr\) 9rem 10rem 1rem; \}/, "statuses line up from row to row");
});

test("ui: a change is drawn before it is saved, until the map catches up or it is taken back", () => {
  assert.equal(ahead("out", { from: "out", value: "returned" }), "returned", "drawn at once");
  assert.equal(ahead("returned", { from: "out", value: "returned" }), "returned", "the map caught up");
  assert.equal(ahead("lost", { from: "out", value: "returned" }), "lost", "the map says otherwise: it wins");
  assert.equal(ahead("out", undefined), "out");
});
