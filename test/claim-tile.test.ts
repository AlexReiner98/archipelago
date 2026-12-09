/**
 * The Agents now tile's summary (plugins/claim/now.ts): the shared plan in,
 * how many agents hold files, how many files, and each agent with its
 * current intent, newest first, out.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { planNow } from "../plugins/claim/now.ts";
import type { Hold, PlanState, Wait } from "../plugins/claim/plan.ts";

const SCOPE = "repo:example.org/me/app";
const hold = (run: string, file: string, intent: string, since: string, more: Partial<Hold> = {}): Hold => ({ scope: SCOPE, file, run, title: `agent ${run}`, intent, how: "claimed", since, ...more });
const wait = (run: string, intent: string, since: string): Wait => ({ scope: SCOPE, run, title: `agent ${run}`, files: ["src/a.ts"], intent, since });
const plan = (holds: Hold[], waits: Wait[] = [], plans = 1): PlanState => ({
  plans: Array.from({ length: plans }, (_, i) => ({ id: `p${i}`, scope: SCOPE, title: "Shared plan: me/app", intents: [] })),
  holds,
  waits,
  turned: [],
  prevented: 0,
});

test("no plan at all: none, nothing held", () => {
  assert.deepEqual(planNow(undefined), { none: true, agents: 0, files: 0, rows: [] });
  assert.deepEqual(planNow(plan([], [], 0)), { none: true, agents: 0, files: 0, rows: [] });
});

test("a plan with nothing held now: not none, no rows", () => {
  const now = planNow(plan([]));
  assert.equal(now.none, false);
  assert.equal(now.agents, 0);
  assert.equal(now.rows.length, 0);
});

test("agents and files counted; each agent once, with its latest intent; newest first", () => {
  const now = planNow(
    plan([
      hold("a", "src/a.ts", "rename greet", "2026-12-03T10:00:00Z"),
      hold("a", "src/b.ts", "add tests", "2026-12-03T10:05:00Z", { branch: "a-branch" }),
      hold("b", "src/c.ts", "fix the docs", "2026-12-03T10:02:00Z"),
    ]),
  );
  assert.equal(now.agents, 2);
  assert.equal(now.files, 3);
  assert.deepEqual(
    now.rows.map((r) => [r.run, r.intent, r.files, r.branch]),
    [
      ["a", "add tests", 2, "a-branch"],
      ["b", "fix the docs", 1, undefined],
    ],
  );
});

test("a file two runs name (on its first write and claimed) counts once", () => {
  const now = planNow(plan([hold("a", "src/a.ts", "x", "2026-12-03T10:00:00Z"), hold("b", "src/a.ts", "y", "2026-12-03T10:01:00Z", { how: "on_write" })]));
  assert.equal(now.files, 1);
  assert.equal(now.agents, 2);
});

test("a run waiting is listed, marked, and not counted as a holder", () => {
  const now = planNow(plan([hold("a", "src/a.ts", "rename greet", "2026-12-03T10:00:00Z")], [wait("b", "add farewell", "2026-12-03T10:03:00Z"), wait("a", "more", "2026-12-03T10:04:00Z")]));
  assert.equal(now.agents, 1);
  assert.deepEqual(
    now.rows.map((r) => [r.run, r.intent, r.waiting ?? false]),
    [
      ["b", "add farewell", true],
      ["a", "rename greet", false],
    ],
    "a holder that also waits stays a holder",
  );
});

test("unheard only while every hold of the run is unheard", () => {
  const one = planNow(plan([hold("a", "x", "i", "2026-12-03T10:00:00Z", { unheard: true })]));
  assert.equal(one.rows[0]!.unheard, true);
  const mixed = planNow(plan([hold("a", "x", "i", "2026-12-03T10:00:00Z", { unheard: true }), hold("a", "y", "i", "2026-12-03T10:01:00Z")]));
  assert.equal(mixed.rows[0]!.unheard, undefined);
});
