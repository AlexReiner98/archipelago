/**
 * The glass frame's layout (plugins/glass/layout.ts): which panels take room,
 * and the grid that places them. Fill counts in, regions and tracks out.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { BACKDROP, glassGrid, shownPanels, type Panel } from "../plugins/glass/layout.ts";

const counts = (c: Partial<Record<Panel, number>>) => (r: Panel) => c[r] ?? 0;

test("a panel shows only when it has fills", () => {
  assert.deepEqual([...shownPanels(counts({ top: 1, left: 2 }))].sort(), ["left", "top"]);
  assert.deepEqual([...shownPanels(counts({}))], [], "nothing filled: only the center takes room");
});

test("every panel: the left runs the full height, top and bottom span the center and the right", () => {
  const g = glassGrid(new Set<Panel>(["top", "left", "right", "bottom"]));
  assert.equal(g.columns, "auto minmax(0,1fr) auto");
  assert.equal(g.rows, "auto minmax(0,1fr) auto");
  assert.equal(g.areas, `"left top top" "left center right" "left bottom bottom"`);
});

test("a region with no fills has no track, so no gap is left for it", () => {
  const center = glassGrid(new Set());
  assert.deepEqual(center, { columns: "minmax(0,1fr)", rows: "minmax(0,1fr)", areas: `"center"` });
  const g = glassGrid(new Set<Panel>(["top", "left"]));
  assert.equal(g.columns, "auto minmax(0,1fr)");
  assert.equal(g.rows, "auto minmax(0,1fr)");
  assert.equal(g.areas, `"left top" "left center"`);
  const r = glassGrid(new Set<Panel>(["right", "bottom"]));
  assert.equal(r.areas, `"center right" "bottom bottom"`);
});

test("the backdrop slot is named under the plugin", () => {
  assert.equal(BACKDROP, "glass.backdrop");
});
