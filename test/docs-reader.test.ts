import assert from "node:assert/strict";
import { test } from "node:test";

test("the reader's way on stays within a chapter's part", async () => {
  const { around } = await import("../plugins/docs/reader.ts");
  const parts = [
    { title: "The path", entries: [{ key: "a", label: "A" }, { key: "b", label: "B" }] },
    { title: "Plugins", entries: [{ key: "c", label: "C" }] },
  ];
  assert.deepEqual(around(parts, "a"), { prev: undefined, next: { key: "b", label: "B" } });
  assert.deepEqual(around(parts, "b"), { prev: { key: "a", label: "A" }, next: undefined });
  assert.deepEqual(around(parts, "c"), { prev: undefined, next: undefined });
  assert.deepEqual(around(parts, "x"), {});
});
