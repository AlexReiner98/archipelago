/**
 * sdk/ui.ts: the parts views are built from. They draw only with the
 * style's tokens, and say a status in words with a mark, never by colour
 * alone (guide/ui.md).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { TOKENS } from "../spec/style.ts";
import { Row, Status, UI_CSS, type Tone } from "../sdk/ui.ts";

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

test("ui: a view built from the parts keeps no colours of its own", () => {
  for (const dir of readdirSync("plugins")) {
    const file = `plugins/${dir}/view.ts`;
    if (!existsSync(file)) continue;
    const src = readFileSync(file, "utf8");
    if (!src.includes("sdk/ui.ts")) continue;
    assert.doesNotMatch(src, /#[0-9a-f]{3,8}\b(?![-\w])|rgba?\(/i, `${file} has a colour of its own`);
  }
});
