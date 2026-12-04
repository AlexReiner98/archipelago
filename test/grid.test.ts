/**
 * The grid's layout (plugins/grid/layout.ts): the tiles' order and sizes
 * from its config and the room there is. Input in, the tiles out.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { columnsFor, layout, ROWS_MAX } from "../plugins/grid/layout.ts";

test("columns: as many as fit, at least one, at most the config's", () => {
  assert.equal(columnsFor(0), 1);
  assert.equal(columnsFor(259), 1);
  assert.equal(columnsFor(800), 3);
  assert.equal(columnsFor(5000), 4, "default most is 4");
  assert.equal(columnsFor(5000, { columns: 6 }), 6);
  assert.equal(columnsFor(800, { min: 100 }), 4);
  assert.equal(columnsFor(800, { min: -1 }), 3, "a bad min is the default");
});

test("order: the tree's, with the config's order first; unknown keys passed over", () => {
  const keys = ["a/x", "b/y", "c/z"];
  assert.deepEqual(layout(keys, {}, 4).map((t) => t.key), keys);
  assert.deepEqual(layout(keys, { order: ["c/z", "gone/q", "c/z"] }, 4).map((t) => t.key), ["c/z", "a/x", "b/y"]);
});

test("sizes: 1 by 1 unless named; whole cells, fitted to the columns and the tallest", () => {
  const cfg = { sizes: { "a/x": { w: 2, h: 2 }, "b/y": { w: 9, h: 99 }, "c/z": { w: 1.7, h: 0 } } };
  const out = layout(["a/x", "b/y", "c/z", "d/q"], cfg, 3);
  assert.deepEqual(out, [
    { key: "a/x", w: 2, h: 2 },
    { key: "b/y", w: 3, h: ROWS_MAX },
    { key: "c/z", w: 1, h: 1 },
    { key: "d/q", w: 1, h: 1 },
  ]);
  assert.equal(layout(["a/x"], cfg, 1)[0]?.w, 1, "one column: every tile is one wide");
});
