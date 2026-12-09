import assert from "node:assert/strict";
import { test } from "node:test";
import type { ActionInvoke, ActionList, ActionRegister } from "../spec/action.ts";
import type { Fact } from "../spec/changeset.ts";
import type { Json } from "../spec/common.ts";
import type { GraphRead, Link } from "../spec/graph.ts";
import type { TypesDefine } from "../spec/types.ts";
import { Runtime, type Plugin } from "../runtime/core.ts";
import { Loader, type Entry } from "../runtime/loader.ts";
import action from "../plugins/action/index.ts";
import { check } from "../plugins/action/input.ts";
import actor from "../plugins/actor/index.ts";
import graph from "../plugins/graph/index.ts";
import history from "../plugins/history/index.ts";
import { called, steps as stepsOf } from "../plugins/history/then.ts";
import { BATCH_MAX } from "../plugins/items/batch.ts";
import items, { newId } from "../plugins/items/index.ts";
import links from "../plugins/links/index.ts";
import question from "../plugins/question/index.ts";
import record from "../plugins/record/index.ts";
import schema from "../plugins/schema/index.ts";
import types from "../plugins/types/index.ts";
import work from "../plugins/work/index.ts";

const BASE = "mem:/plugins/";
const probe: Plugin = { id: "probe", inject: ["action.invoke", "action.list", "graph.read"], apply() {} };
/** A flavour and a link with fields of their own: a name in one is the value it looks like (types edition 28). */
const kinds: Plugin = {
  id: "kinds",
  inject: ["types.define", "action.register"],
  apply(ctx) {
    const define = ctx.get<TypesDefine>("types.define");
    define.flavour({ name: "errand", base: "work", fields: { near: { kind: "text" }, extra: { kind: "json" } } });
    define.link({ name: "seen_by", fields: { via: { kind: "json" } } });
    // Another plugin's action that makes a batch part of its own change.
    ctx.get<ActionRegister>("action.register").register({
      name: "kinds.twice",
      title: "Two batches in one change",
      input: { type: "object" },
      async run(_input, call) {
        for (const title of ["One", "Two"]) await call.call("items.batch", { steps: [{ create: { type: "work", title } }] });
        return null;
      },
    });
  },
};
const modules: Record<string, Plugin> = { graph, action, types, work, question, record, actor, links, kinds, schema, history, items, probe };
const ALL = ["graph", "action", "types", "work", "question", "record", "actor", "links", "kinds", "schema", "history", "items", "probe"];

interface Out {
  steps: { do: string; id: string; as?: string }[];
}
interface Refused {
  code: string;
  message: string;
  detail: { step: number; path: string; detail?: Json };
}

async function setup(without: string[] = []) {
  const rt = new Runtime();
  const errors: unknown[] = [];
  rt.onError = (_f, e) => errors.push(e);
  const loader = new Loader(rt, { base: BASE, import: async (url) => ({ default: modules[url.slice(BASE.length, -3)] }) });
  await loader.apply(ALL.filter((id) => !without.includes(id)).map((id): Entry => ({ id, plugin: `${id}.ts` })));
  await rt.settle();
  assert.deepEqual(errors, []);
  const ctx = () => loader.fiber("probe")!.ctx.intercept({ actor: { id: "person:owner", kind: "person" } });
  const invoke = (a: string, input: unknown) =>
    ctx().get<ActionInvoke>("action.invoke").invoke({ action: a, input: input as never, authority: { of: "human", basis: "test" }, reason: "test" });
  const ok = async (a: string, input: unknown) => {
    const r = await invoke(a, input);
    assert.ok(r.ok, JSON.stringify(r));
    return r as Extract<typeof r, { ok: true }>;
  };
  const read = () => ctx().get<GraphRead>("graph.read");
  const batch = async (steps: unknown[]) => {
    const r = await ok("items.batch", { steps });
    return { change: r.change, committed: r.committed, steps: (r.output as unknown as Out).steps, ids: (r.output as unknown as Out).steps.map((s) => s.id) };
  };
  /** A batch that is refused, writing nothing and holding nothing. */
  const no = async (steps: unknown[]): Promise<Refused> => {
    const before = await read().now();
    const r = await invoke("items.batch", { steps });
    assert.ok(!r.ok, JSON.stringify(r));
    assert.equal(await read().now(), before, "a refusal writes nothing");
    if (!without.includes("schema")) assert.deepEqual((await ok("schema.quarantined", {})).output, { items: [] });
    return r.refused as unknown as Refused;
  };
  return {
    invoke,
    ok,
    batch,
    no,
    now: () => read().now(),
    get: async (id: string) => (await read().get([id]))[0],
    linksAt: async (id: string) => (await read().links(id, { dir: "both" }, { limit: 50 })).items as Link[],
    make: async (type: string, title: string) => ((await ok("items.create", { type, title })).output as { id: string }).id,
    declared: () => ctx().get<ActionList>("action.list").list().find((a) => a.name === "items.batch")!,
    stop: () => loader.apply([]),
  };
}

test("items.batch: all four kinds of step in one change set, each step's id answered in order, and one undo", async () => {
  const m = await setup();
  const hub = await m.make("work", "Hub");
  const old = await m.make("work", "Old");
  const cut = ((await m.ok("items.link", { type: "part_of", from: old, to: hub })).output as { id: string }).id;
  const before = Number(await m.now());

  const r = await m.batch([
    { create: { as: "plan", type: "work", title: "Plan", part_of: hub } },
    { create: { as: "task", type: "work", title: "Task", fields: { priority: "high" }, part_of: { new: "plan" } } },
    { link: { type: "depends_on", from: { new: "task" }, to: old } },
    { set: { id: old, fields: { status: "done" } } },
    { unlink: { id: cut } },
  ]);
  assert.equal(Number(await m.now()), before + 1, "one change set");
  assert.equal(r.committed!.header.action, "items.batch");
  assert.deepEqual(r.steps.map((s) => [s.do, s.as]), [["create", "plan"], ["create", "task"], ["link", undefined], ["set", undefined], ["unlink", undefined]]);
  const [plan, task, link] = r.ids as [string, string, string];
  assert.deepEqual(r.ids.slice(3), [old, cut]);
  assert.equal(check(m.declared().output!, { steps: r.steps } as unknown as Json), undefined, "the answer fits its declared output");

  assert.deepEqual((await m.get(task))!.fields, { status: "todo", priority: "high", title: "Task" });
  assert.equal((await m.get(old))!.fields.status, "done");
  assert.equal(await m.get(cut), null);
  assert.deepEqual((await m.linksAt(task)).map((l) => [l.type, l.from, l.to]).sort(), [["depends_on", task, old], ["part_of", task, plan]]);
  assert.equal((await m.get(link))!.type, "depends_on");
  assert.deepEqual((await m.linksAt(hub)).map((l) => [l.type, l.from]), [["part_of", plan]]);

  await m.ok("history.undo", { change: r.change });
  for (const id of [plan, task, link]) assert.equal(await m.get(id), null);
  assert.equal((await m.get(old))!.fields.status, "todo");
  assert.deepEqual((await m.linksAt(hub)).map((l) => [l.id, l.from, l.to]), [[cut, old, hub]]);
  assert.equal(((await m.ok("history.verify", {})).output as { differ: number }).differ, 0);
  await m.stop();
});

test("items.batch: a step sees what earlier ones did: repeated sets, sets of a new item, of a link, and a title set back", async () => {
  const m = await setup();
  const a = await m.make("work", "A");
  const pat = await m.make("actor", "Pat");
  const wait = ((await m.ok("items.link", { type: "waits_on", from: a, to: pat, fields: { for: "a reply" } })).output as { id: string }).id;

  const r = await m.batch([
    { set: { id: a, fields: { title: "B", note: "first" } } },
    { set: { id: a, fields: { title: "C", note: null } } },
    { set: { id: a, fields: { title: "A" } } },
    { create: { as: "n", type: "work", title: "New" } },
    { set: { id: { new: "n" }, fields: { status: "doing", note: "started" } } },
    { set: { id: { new: "n" }, fields: { status: "done", note: null, title: "Newer" } } },
    { set: { id: wait, fields: { for: "the file" } } },
    { set: { id: wait, fields: { for: "the key" } } },
  ]);
  assert.deepEqual((await m.get(a))!.fields, { status: "todo", title: "A" });
  assert.deepEqual((await m.get(r.ids[3]!))!.fields, { status: "done", title: "Newer" });
  assert.equal((await m.get(wait))!.fields.for, "the key");

  // Each retraction names the value the fact before it left, so the set replays and its inverse is exact.
  const held = new Map<string, Json>();
  const start = new Map<string, Json>();
  for (const [op, id, field, value] of r.committed!.facts as Fact[]) {
    const k = `${id} ${field}`;
    if (op === "-") {
      if (held.has(k)) assert.deepEqual(held.get(k), value);
      else start.set(k, value);
      held.delete(k);
    } else {
      assert.ok(!held.has(k), `${k} is set over a value still there`);
      held.set(k, value);
    }
  }
  assert.deepEqual([start.get(`${a} title`), start.get(`${wait} for`)], ["A", "a reply"]);
  await m.ok("history.undo", { change: r.change });
  assert.deepEqual((await m.get(a))!.fields, { status: "todo", title: "A" });
  assert.equal(await m.get(r.ids[3]!), null);
  assert.equal((await m.get(wait))!.fields.for, "a reply");
  await m.stop();
});

test("items.batch: a name goes where an item's id goes, a step's own and a link's ends; in a field it is the value it looks like", async () => {
  const m = await setup();
  const r = await m.batch([
    { create: { as: "a", type: "work", title: "A" } },
    { create: { as: "e", type: "errand", title: "E", fields: { extra: { new: "a" } } } },
    { set: { id: { new: "a" }, fields: { note: "a" } } },
    { link: { type: "seen_by", from: { new: "e" }, to: { new: "a" }, fields: { via: { new: "e" } } } },
    { set: { id: { new: "e" }, fields: { extra: { new: "e" } } } },
  ]);
  const [a, e, , l] = r.ids as [string, string, string, string];
  assert.deepEqual((await m.get(e))!.fields.extra, { new: "e" });
  assert.deepEqual([(await m.get(l))!.fields.from, (await m.get(l))!.fields.to, (await m.get(l))!.fields.via], [e, a, { new: "e" }]);
  assert.equal((await m.get(a))!.fields.note, "a");
  // Nor in a text field: a name there is no text, and is refused as any wrong value is.
  const wrong = await m.no([{ create: { as: "x", type: "work", title: "X" } }, { create: { type: "errand", title: "E", fields: { near: { new: "x" } } } }]);
  assert.equal(wrong.detail.step, 2);
  await m.stop();
});

test("items.batch: a name is never taken for an id, nor an id for a name", async () => {
  const m = await setup();
  const real = await m.make("work", "Real");
  // A name spelled as a real item's id is still the new item, and the id still the real one.
  const r = await m.batch([
    { create: { as: real, type: "work", title: "New" } },
    { set: { id: { new: real }, fields: { note: "new" } } },
    { set: { id: real, fields: { note: "real" } } },
  ]);
  assert.deepEqual([(await m.get(r.ids[0]!))!.fields.note, (await m.get(real))!.fields.note], ["new", "real"]);
  // A name given as a string is looked for on the map.
  const bare = await m.no([{ create: { as: "n", type: "work", title: "N" } }, { link: { type: "part_of", from: "n", to: real } }]);
  assert.deepEqual([bare.code, bare.detail.step], ["items.missing", 2]);
  assert.match(bare.message, /There is no item n .*\{ "new": "<name>" \}.*"n"/);
  // An id given as a name isn't.
  assert.equal((await m.no([{ set: { id: { new: real }, fields: { note: "x" } } }])).code, "items.batch_name_unknown");
  await m.stop();
});

test("items.batch refuses a name nobody gives, one given twice, an empty one, and one used too early, naming the step", async () => {
  const m = await setup();
  const make = (as: string) => ({ create: { as, type: "work", title: "T" } });
  const unknown = await m.no([make("a"), { set: { id: { new: "b" }, fields: {} } }]);
  assert.deepEqual([unknown.code, unknown.detail], ["items.batch_name_unknown", { step: 2, path: "/steps/1" }]);
  assert.match(unknown.message, /^Step 2 of 2 \(set\): No step gives the name "b"\. Names given by then: "a"\. Nothing was written\.$/);
  const twice = await m.no([make("a"), make("b"), make("a")]);
  assert.deepEqual([twice.code, twice.detail.step], ["items.batch_name_twice", 3]);
  assert.match(twice.message, /Step 1 already gives the name "a"/);
  const early = await m.no([{ set: { id: { new: "a" }, fields: {} } }, make("a")]);
  assert.deepEqual([early.code, early.detail.step], ["items.batch_name_early", 1]);
  assert.match(early.message, /made by step 2, after this one: move that step before this one/);
  const self = await m.no([{ create: { as: "a", type: "work", title: "T", part_of: { new: "a" } } }]);
  assert.deepEqual([self.code, self.detail.step], ["items.batch_name_early", 1]);
  assert.equal((await m.no([make(" ")])).code, "items.batch_name");
  for (const odd of ["__proto__", "constructor"]) assert.equal((await m.no([{ set: { id: { new: odd }, fields: {} } }])).code, "items.batch_name_unknown");
  await m.batch([make("__proto__"), { set: { id: { new: "__proto__" }, fields: { note: "fine" } } }]);
  await m.stop();
});

test("items.batch: a late refusal writes nothing, keeps the single action's code, and says which step and what would pass", async () => {
  const m = await setup();
  const a = await m.make("work", "A");
  const b = await m.make("work", "B");
  const l = ((await m.ok("items.link", { type: "part_of", from: a, to: b })).output as { id: string }).id;
  const good = [{ create: { as: "n", type: "work", title: "N" } }, { set: { id: a, fields: { status: "done" } } }];
  for (const [step, code, says] of [
    [{ set: { id: a, fields: { status: "lost" } } }, "items.status", /statuses are todo, doing/],
    [{ set: { id: a, fields: { colour: "red" } } }, "items.field_unknown", /It has: .*title/],
    [{ create: { type: "thing", title: "T" } }, "items.type_unknown", /Known: .*work/],
    [{ create: { type: "work", title: " " } }, "items.title", /can't be empty/],
    [{ link: { type: "likes", from: a, to: b } }, "items.link_unknown", /Known: .*part_of/],
    [{ link: { type: "waits_on", from: a, to: { new: "n" } } }, "items.link_end", /goes to actor, not work/],
    [{ link: { type: "part_of", from: { new: "n" }, to: { new: "n" } } }, "items.link_self", /itself/],
    [{ link: { type: "part_of", from: a, to: l } }, "items.missing", /There is no item/],
    [{ unlink: { id: a } }, "items.not_a_link", /drop it by its status/],
    [{ set: { id: "i_nothing", fields: {} } }, "items.missing", /Give the id of one on the map/],
  ] as const) {
    const r = await m.no([...good, step]);
    assert.deepEqual([r.code, r.detail.step, r.detail.path], [code, 3, "/steps/2"], JSON.stringify(step));
    assert.match(r.message, /^Step 3 of 3 \((create|set|link|unlink)\): .* Nothing was written\.$/);
    assert.match(r.message, says);
  }
  assert.equal((await m.get(a))!.fields.status, "todo");

  // A link an earlier step took away is gone for the ones after it.
  for (const step of [{ unlink: { id: l } }, { set: { id: l, fields: {} } }]) {
    const r = await m.no([{ unlink: { id: l } }, step]);
    assert.deepEqual([r.code, r.detail.step], ["items.missing", 2]);
    assert.match(r.message, /Step 1 took it away/);
  }
  assert.ok(await m.get(l));
  await m.stop();
});

test("items.batch: what only the schema checks is refused by its step too, and nothing is held", async () => {
  const m = await setup();
  const old = await m.make("record", "Old");
  // A loop over supersedes, closed by step 4, though step 5 is fine. The new items are called by their names.
  const loop = await m.no([
    { create: { as: "mid", type: "record", title: "Mid" } },
    { link: { type: "supersedes", from: { new: "mid" }, to: old } },
    { create: { as: "top", type: "record", title: "Top" } },
    { link: { type: "supersedes", from: old, to: { new: "mid" } } },
    { set: { id: { new: "top" }, fields: { note: "x" } } },
  ]);
  assert.deepEqual([loop.code, loop.detail.step], ["items.batch_misfit", 4]);
  assert.match(loop.message, /^Step 4 of 5 \(link\): supersedes is held acyclic.*\{ "new": "mid" \}/);
  assert.equal((loop.detail.detail as { code: string }[])[0]!.code, "schema.cycle");
  // The first step that stays wrong is named, not the last.
  const other = await m.make("record", "Other");
  const kept = ((await m.ok("items.link", { type: "supersedes", from: other, to: old })).output as { id: string }).id;
  const stays = await m.no([
    { create: { type: "work", title: "W" } },
    { link: { type: "supersedes", from: old, to: other } },
    { create: { as: "third", type: "record", title: "Third" } },
    { link: { type: "supersedes", from: { new: "third" }, to: other } },
    { link: { type: "supersedes", from: other, to: { new: "third" } } },
  ]);
  assert.deepEqual([stays.code, stays.detail.step], ["items.batch_misfit", 2]);
  // What a later step puts right is no misfit: only the whole is judged.
  const r = await m.batch([
    { link: { type: "supersedes", from: old, to: other } },
    { unlink: { id: kept } },
  ]);
  assert.equal((await m.get(r.ids[0]!))!.fields.to, other);
  assert.equal(await m.get(kept), null);
  await m.stop();
});

test("items.batch works without the schema plugin, and inside another action's change", async () => {
  const bare = await setup(["schema"]);
  assert.equal((await bare.batch([{ create: { type: "work", title: "W" } }])).steps.length, 1);
  await bare.stop();
  const m = await setup();
  const before = Number(await m.now());
  const r = await m.ok("kinds.twice", {});
  assert.equal(Number(await m.now()), before + 1);
  assert.equal(r.committed!.header.action, "kinds.twice");
  assert.equal(r.committed!.facts.filter(([op, , f]) => op === "+" && f === "title").length, 2);
  await m.stop();
});

test("items.batch: 1 to BATCH_MAX steps, each exactly one kind, and its declared input says where one is wrong", async () => {
  const m = await setup();
  const step = { create: { type: "work", title: "T" } };
  const many = (n: number) => Array.from({ length: n }, () => step);
  for (const n of [0, BATCH_MAX + 1]) {
    const r = await m.no(many(n));
    assert.equal(r.code, "items.batch_size");
    assert.match(r.message, new RegExp(`1 to ${BATCH_MAX} steps, not ${n}`));
  }
  const full = await m.batch(many(BATCH_MAX));
  assert.equal(new Set(full.ids).size, BATCH_MAX);
  assert.deepEqual((await m.batch([{ set: { id: full.ids[0], fields: { title: "T" } } }])).change, undefined, "nothing to change is no change set");

  const two = await m.no([step, { ...step, unlink: { id: "l" } }]);
  assert.deepEqual([two.code, two.detail.step], ["items.batch_step", 2]);
  assert.equal((await m.no([{}])).code, "items.batch_step");

  const { input } = m.declared();
  const wrong = (steps: unknown[]) => check(input, { steps } as Json)!.fix.map((f) => f.path);
  assert.deepEqual(wrong([step, { link: { type: "part_of", from: { new: "a" } } }]), ["/steps/1/link/to"]);
  assert.deepEqual(wrong([{ link: { as: "l", type: "part_of", from: "a", to: "b" } }]), ["/steps/0/link/as"]);
  assert.deepEqual(wrong([{ move: {} }]), ["/steps/0/move"]);
  assert.deepEqual(wrong([{ set: { id: { old: "a" }, fields: {} } }]), ["/steps/0/set/id/new", "/steps/0/set/id/old"]);
  assert.equal((await m.no([{ set: { fields: {} } }])).code, "action.input");
  await m.stop();
});

test("newId never gives the same id twice in a run of them", () => {
  const random = Math.random;
  let n = 0;
  // Every second draw repeats the one before.
  Math.random = () => 0.1 + Math.floor(n++ / 2) / 1000;
  try {
    const ids = Array.from({ length: 50 }, () => newId());
    assert.equal(new Set(ids).size, 50);
  } finally {
    Math.random = random;
  }
});

test("a change set reads as its steps, in the order they were made, and so does its undo", async () => {
  const m = await setup();
  const hub = await m.make("work", "Hub");
  const cut = ((await m.ok("items.link", { type: "depends_on", from: hub, to: await m.make("work", "Old") })).output as { id: string }).id;
  const r = await m.batch([
    { create: { as: "n", type: "work", title: "New" } },
    { set: { id: { new: "n" }, fields: { status: "doing" } } },
    { set: { id: { new: "n" }, fields: { status: "done", note: "a" } } },
    { link: { type: "part_of", from: { new: "n" }, to: hub } },
    { set: { id: hub, fields: { title: "Hub 2" } } },
    { unlink: { id: cut } },
  ]);
  const n = r.ids[0]!;
  const read = stepsOf(r.committed!.facts);
  assert.deepEqual(
    read.map((s) => [s.kind, s.id]),
    [["made", n], ["set", n], ["set", n], ["linked", r.ids[3]], ["set", hub], ["unlinked", cut]],
  );
  assert.deepEqual([read[0]!.title, read[0]!.type], ["New", "work"]);
  assert.deepEqual(read[1]!.fields, [{ field: "status", before: "todo", after: "doing" }]);
  assert.deepEqual(read[2]!.fields, [{ field: "status", before: "doing", after: "done" }, { field: "note", after: "a" }]);
  assert.deepEqual([read[3]!.type, read[3]!.from, read[3]!.to], ["part_of", n, hub]);
  assert.deepEqual([read[5]!.type, read[5]!.from], ["depends_on", hub]);
  const names = called(read);
  assert.deepEqual([names.get(n), names.get(hub)], ["New", "Hub 2"]);

  const undo = await m.ok("history.undo", { change: r.change });
  assert.deepEqual(stepsOf(undo.committed!.facts).map((s) => s.kind), ["linked", "set", "unlinked", "set", "set", "gone"]);
  await m.stop();
});

test("steps of other sets: a value said again is nothing done, an end moved is a set", () => {
  assert.deepEqual(stepsOf([["-", "k", "type", "work"], ["+", "k", "type", "work"]]), []);
  assert.deepEqual(stepsOf([["-", "l", "to", "a"], ["+", "l", "to", "b"]]), [{ kind: "set", id: "l", fields: [{ field: "to", before: "a", after: "b" }] }]);
  assert.deepEqual(stepsOf([["-", "a", "note", "x"], ["+", "b", "note", "y"], ["+", "a", "note", "z"]]).map((s) => [s.id, s.fields]), [
    ["a", [{ field: "note", before: "x" }]],
    ["b", [{ field: "note", after: "y" }]],
    ["a", [{ field: "note", after: "z" }]],
  ]);
});
