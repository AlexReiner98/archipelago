/**
 * The Map tile's numbers (plugins/find/shares.ts): the types and a count
 * per `type:` query in; each type's own count, and the biggest types first
 * with their shares, out.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { ownCounts, shares } from "../plugins/find/shares.ts";

test("own counts: a base's is its type: count less its flavours'", () => {
  const types = [
    { name: "work", base: "work" },
    { name: "intent", base: "work" },
    { name: "plan", base: "work" },
    { name: "note", base: "note" },
  ];
  // type:work finds work, intent and plan items (query.ts).
  const found: Record<string, number> = { work: 10, intent: 3, plan: 2, note: 4 };
  assert.deepEqual(ownCounts(types, (t) => found[t]!), [
    { type: "work", count: 5 },
    { type: "intent", count: 3 },
    { type: "plan", count: 2 },
    { type: "note", count: 4 },
  ]);
});

test("own counts never go below nothing", () => {
  assert.deepEqual(ownCounts([{ name: "work", base: "work" }, { name: "intent", base: "work" }], (t) => (t === "work" ? 1 : 3)), [
    { type: "work", count: 0 },
    { type: "intent", count: 3 },
  ]);
});

test("shares: biggest first, ties by name, empty types left out, the rest summed", () => {
  const s = shares(
    [
      { type: "note", count: 2 },
      { type: "work", count: 6 },
      { type: "empty", count: 0 },
      { type: "idea", count: 2 },
    ],
    2,
  );
  assert.equal(s.total, 10);
  assert.deepEqual(s.rows, [
    { type: "work", count: 6, share: 0.6 },
    { type: "idea", count: 2, share: 0.2 },
  ]);
  assert.deepEqual(s.rest, { types: 1, count: 2 });
});

test("shares: nothing on the map", () => {
  assert.deepEqual(shares([{ type: "work", count: 0 }], 4), { total: 0, rows: [], rest: { types: 0, count: 0 } });
  assert.deepEqual(shares([], 4), { total: 0, rows: [], rest: { types: 0, count: 0 } });
});

test("shares: a bad shown is none shown", () => {
  const s = shares([{ type: "work", count: 1 }], -2);
  assert.deepEqual(s.rows, []);
  assert.deepEqual(s.rest, { types: 1, count: 1 });
});
