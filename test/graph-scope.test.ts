/**
 * graph-scope: reads of granted types only (graph.scoped), the record of
 * them (graph.reads), what reaches the page, and what its views say.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Header, Proposed } from "../spec/changeset.ts";
import { META, Refused, type Actor } from "../spec/common.ts";
import { LIMIT_MAX, TYPE_NOT_GRANTED, type GraphCommit, type GraphRead, type GraphReads, type GraphScoped, type ReadRecord } from "../spec/graph.ts";
import { Runtime, type Plugin } from "../runtime/core.ts";
import { Loader, type Entry } from "../runtime/loader.ts";
import { serverTree } from "../app/tree.ts";
import bridge, { INJECT, KEYS, SERVE } from "../plugins/bridge/server.ts";
import { byFolder } from "../plugins/docs/cards.ts";
import type { PluginDoc } from "../plugins/docs/read.ts";
import graph from "../plugins/graph/index.ts";
import { accessOf, idsOf, newest, outcome, summary, typesOf } from "../plugins/graph-scope/access.ts";
import scope, { grantsOf, KEEP, STATE, TYPE_MAX, type GraphScopeConfig, type ScopeState } from "../plugins/graph-scope/index.ts";
import { ReadLog } from "../plugins/graph-scope/log.ts";
import serve from "../plugins/graph-scope/serve.ts";

const header: Header = {
  actor: { id: "person:test", kind: "person" },
  authority: { of: "agent" },
  plugin: { id: "test" },
  action: "test.write",
  reason: "a test",
  time: "2026-11-20T00:00:00.000Z",
};
const set = (...facts: Proposed["facts"]): Proposed => ({ header, facts });

/** The graph with a few items and links, graph-scope with these grants, and plugins that read through it. */
async function start(config: GraphScopeConfig = {}, graphPlugin: Plugin = graph) {
  const reader = (id: string): Plugin => ({ id, inject: ["graph.scoped"], apply() {} });
  const probe: Plugin = { id: "probe", inject: ["graph.reads", STATE], apply() {} };
  const writer: Plugin = { id: "writer", inject: ["graph.commit"], apply() {} };
  const modules: Record<string, Plugin> = { graph: graphPlugin, scope: scope as Plugin, probe, writer, summary: reader("summary"), other: reader("other"), constructor: reader("constructor") };
  const rt = new Runtime();
  const errors: unknown[] = [];
  rt.onError = (_f, e) => errors.push(e);
  const loader = new Loader(rt, { base: "mem:/", import: async (url) => ({ default: modules[url.slice(5)]! }) });
  const tree = (c: GraphScopeConfig): Entry[] => [
    { id: "graph", plugin: "graph" },
    { id: "scope", plugin: "scope", config: c },
    ...["probe", "writer", "summary", "other", "constructor"].map((id) => ({ id, plugin: id })),
  ];
  await loader.apply(tree(config));
  if (graphPlugin === graph) {
    await loader.fiber("writer")!.ctx.get<GraphCommit>("graph.commit").commit(
      set(
        ["+", "w1", "type", "work"], ["+", "w1", "title", "Secret title"],
        ["+", "w2", "type", "work"],
        ["+", "b1", "type", "branch"],
        ["+", "n1", "type", "note"],
        ["+", "p1", "type", "part_of"], ["+", "p1", "from", "w1"], ["+", "p1", "to", "n1"],
        ["+", "a1", "type", "about"], ["+", "a1", "from", "w1"], ["+", "a1", "to", "n1"],
      ),
    );
  }
  const ctx = (id: string) => loader.fiber(id)!.ctx;
  return {
    rt, loader, errors, tree, ctx,
    scoped: (id = "summary") => ctx(id).get<GraphScoped>("graph.scoped"),
    reads: () => ctx("probe").get<GraphReads>("graph.reads"),
    state: () => ctx("probe").get<ScopeState>(STATE).state(),
    newest: async () => (await ctx("probe").get<GraphReads>("graph.reads").list({}, { limit: 1 })).items[0]!,
    stop: () => loader.apply([]),
  };
}

/** Refused with the spec's code; its message. */
async function refusal(p: Promise<unknown>): Promise<string> {
  let message = "";
  await assert.rejects(p, (err) => {
    assert.ok(err instanceof Refused);
    assert.equal(err.refusal.code, TYPE_NOT_GRANTED);
    assert.equal(err.refusal.by.plugin, "graph-scope");
    message = err.message;
    return true;
  });
  return message;
}

test("only granted types are read, exactly, and every read leaves one record", async () => {
  const g = await start({ grants: { summary: ["work", "part_of"] } });
  try {
    const s = g.scoped();
    assert.deepEqual((await s.of("work")).items.map((i) => i.id), ["w1", "w2"]);
    assert.deepEqual((await s.links("w1", { type: "part_of", dir: "out" })).items.map((l) => l.id), ["p1"]);
    assert.deepEqual((await s.get(["w2", "gone", "p1"])).map((i) => i?.id ?? null), ["w2", null, "p1"]);
    // A page goes on as graph.read's does.
    const first = await s.of("work", { limit: 1 });
    assert.deepEqual((await s.of("work", { limit: 1, after: first.next })).items.map((i) => i.id), ["w2"]);
    // A type not granted, a link type not granted, and an item of one: the whole read.
    assert.match(await refusal(s.of("branch")), /summary isn't granted the type branch/);
    assert.match(await refusal(s.links("w1", { type: "about", dir: "out" })), /the type about/);
    const told = await refusal(s.get(["w1", "n1"]));
    assert.doesNotMatch(told, /n1|w1|note/, "neither the item nor its type is named");
    const { items } = await g.reads().list();
    assert.deepEqual(items.map((r) => [r.method, r.types, r.count, r.ok]), [
      ["get", [], 0, false],
      ["links", ["about"], 0, false],
      ["of", ["branch"], 0, false],
      ["of", ["work"], 1, true],
      ["of", ["work"], 1, true],
      ["get", ["part_of", "work"], 2, true],
      ["links", ["part_of"], 1, true],
      ["of", ["work"], 2, true],
    ]);
    assert.equal(new Set(items.map((r) => r.id)).size, items.length);
    // Never an item's id or contents; and reading the record leaves none.
    assert.doesNotMatch(JSON.stringify(items.map(({ id: _id, ...r }) => r)), /"(w1|w2|n1|p1|b1|gone)"|Secret/);
    assert.equal((await g.reads().list()).items.length, items.length);
    assert.deepEqual(g.errors, []);
  } finally {
    await g.stop();
  }
});

test("with no grant every read is refused and recorded, before the graph is read", async () => {
  let asked = 0;
  const watched: Plugin = {
    id: "graph",
    apply: (ctx) => void ctx.provide("graph.read", () => ({ get: async () => (asked++, []), of: async () => (asked++, { items: [] }), links: async () => (asked++, { items: [] }) })),
  };
  // A name every object has isn't a grant.
  const g = await start({ grants: { summary: [] } }, watched);
  try {
    for (const id of ["summary", "other", "constructor"]) {
      const s = g.scoped(id);
      assert.match(await refusal(s.get([])), new RegExp(`${id} isn't granted any type`));
      await refusal(s.of("work"));
      await refusal(s.links("w1", { type: "part_of", dir: "both" }));
    }
    assert.equal(asked, 0);
    const { items } = await g.reads().list();
    assert.equal(items.length, 9);
    assert.ok(items.every((r) => !r.ok && r.count === 0));
  } finally {
    await g.stop();
  }
});

test("a link read that names no type is refused: graph.read would take it as every type", async () => {
  const g = await start({ grants: { summary: ["part_of", "null", "undefined"] } });
  try {
    const s = g.scoped();
    for (const type of [undefined, null, "", ["part_of"], { toString: () => "part_of" }]) {
      await refusal(s.links("w1", { type, dir: "both" } as never));
      await refusal(s.of(type as never));
    }
    await refusal(s.links("w1", undefined as never));
    // A type that changes between the check and the read: what was checked is what is asked for.
    let n = 0;
    const turning = { get type() { return n++ ? undefined : "part_of"; }, dir: "both" };
    assert.deepEqual((await s.links("w1", turning as never)).items.map((l) => l.id), ["p1"]);
    assert.equal(n, 1);
  } finally {
    await g.stop();
  }
});

test("what comes back is checked, the ids are bounded, and an allowed read that fails is recorded as allowed", async () => {
  let given = 0;
  let fail = false;
  const loose: Plugin = {
    id: "graph",
    apply: (ctx) =>
      void ctx.provide("graph.read", () => ({
        get: async (ids: string[]) => ((given = ids.length), ids.map(() => null)),
        of: async () => {
          if (fail) throw new Error("the disk is full");
          return { items: [{ id: "x", type: "note", fields: {} }] };
        },
      }) as unknown as GraphRead),
  };
  const g = await start({ grants: { summary: ["work"] } }, loose);
  try {
    const s = g.scoped();
    await refusal(s.of("work"));
    assert.equal((await g.newest()).ok, false);
    await s.get(Array.from({ length: LIMIT_MAX + 50 }, (_, i) => `i${i}`));
    assert.equal(given, LIMIT_MAX);
    fail = true;
    await assert.rejects(s.of("work"), /the disk is full/);
    const { method, types, count, ok } = await g.newest();
    assert.deepEqual({ method, types, count, ok }, { method: "of", types: ["work"], count: 0, ok: true });
    // A type of any length is cut, in the record and in what is said.
    const said = await refusal(s.of("x".repeat(TYPE_MAX * 50)));
    assert.ok(said.length < TYPE_MAX * 3);
    assert.equal((await g.newest()).types[0]!.length, TYPE_MAX + 1);
  } finally {
    await g.stop();
  }
});

test("who read is the calling context's as the read begins: its plugin, and its actor and run when it has them", async () => {
  const g = await start({ grants: { summary: ["work"] } });
  try {
    await g.scoped().of("work");
    const own = await g.newest();
    assert.equal(own.plugin, "summary");
    assert.ok(!("run" in own) && !("actor" in own), "a background read has neither");
    const actor: Actor = { id: "agent:one", kind: "agent" };
    const inRun = g.ctx("summary").intercept({ [META.actor]: actor, [META.run]: "r1" });
    const s = inRun.get<GraphScoped>("graph.scoped");
    const heard: ReadRecord[] = [];
    const stop = g.reads().watch({ run: "r1" }, (r) => heard.push(r));
    // The context changes while the read is on its way.
    const reading = s.of("work");
    inRun.meta.all[META.run] = "r2";
    await reading;
    inRun.meta.all[META.run] = "r1";
    await refusal(s.of("note"));
    await g.scoped("other").of("work").catch(() => {});
    assert.deepEqual(heard.map((r) => [r.plugin, r.run, r.actor, r.ok]), [["summary", "r1", actor, true], ["summary", "r1", actor, false]]);
    // By run, by plugin, and by both.
    assert.equal((await g.reads().list({ run: "r1" })).items.length, 2);
    assert.equal((await g.reads().list({ plugin: "summary" })).items.length, 3);
    assert.equal((await g.reads().list({ plugin: "other", run: "r1" })).items.length, 0);
    await stop();
    await s.of("work");
    assert.equal(heard.length, 2);
    // What is handed out can't change the record.
    assert.throws(() => heard[0]!.types.push("note"));
    assert.throws(() => (heard[0]!.actor!.id = "agent:two"));
  } finally {
    await g.stop();
  }
});

test("a watcher goes with its plugin, and one that throws never fails the read", async () => {
  const g = await start({ grants: { summary: ["work"] } });
  try {
    let n = 0;
    g.reads().watch({}, () => {
      n++;
      throw new Error("a bad watcher");
    });
    assert.equal((await g.scoped().of("work")).items.length, 2);
    assert.equal(n, 1);
    assert.match(String(g.errors[0]), /a bad watcher/);
    await g.loader.apply(g.loader.tree.map((e) => (e.id === "probe" ? { ...e, disabled: true } : e)));
    await g.scoped().of("work");
    assert.equal(n, 1);
  } finally {
    await g.stop();
  }
});

test("grants are config: a change takes effect and starts the record again; a wrong shape stops the plugin", async () => {
  const g = await start();
  try {
    assert.deepEqual((await g.state()).grants, []);
    assert.equal((await g.state()).keep, KEEP);
    await refusal(g.scoped().of("work"));
    await refusal(g.scoped().of("work"));
    const old = (await g.reads().list({}, { limit: 1 })).next!;
    await g.loader.apply(g.tree({ grants: { summary: ["work", "part_of"], other: [] }, keep: 5 }));
    const state = await g.state();
    assert.deepEqual([state.grants, state.keep, state.kept], [[{ plugin: "other", types: [] }, { plugin: "summary", types: ["part_of", "work"] }], 5, 0]);
    for (let i = 0; i < 7; i++) await g.scoped().of("work");
    assert.equal((await g.state()).kept, 5);
    // A cursor from the record before finds nothing, never newer records.
    assert.deepEqual(await g.reads().list({}, { after: old }), { items: [] });
  } finally {
    await g.stop();
  }
  for (const grants of [null, [], "work", { summary: "work" }, { summary: [1] }, { summary: [""] }, { summary: null }]) assert.throws(() => grantsOf(grants), /graph-scope: grants/);
  const bad = await start({ grants: { summary: "work" as never } });
  assert.match(bad.errors.map(String).join(), /grants for summary is a list of types/);
  assert.throws(() => bad.scoped(), /not provided/);
  await bad.stop();
  const none = await start({ keep: 0 });
  assert.match(none.errors.map(String).join(), /keep is a whole number/);
  await none.stop();
});

test("the record: newest first, pages that go on to older ones whatever was added, and an empty last page", () => {
  const log = new ReadLog(10);
  const add = (n: number, plugin = "a") => {
    for (let i = 0; i < n; i++) log.add({ plugin, method: "of", types: ["work"], count: log.size, ok: true });
  };
  assert.deepEqual(log.list(), { items: [] });
  add(6);
  const all = log.list().items.map((r) => r.id);
  const one = log.list({}, { limit: 2 });
  assert.deepEqual(one.items.map((r) => r.id), all.slice(0, 2));
  add(3, "b");
  const two = log.list({}, { limit: 2, after: one.next });
  assert.deepEqual(two.items.map((r) => r.id), all.slice(2, 4));
  // The last page says so, when it is just full too.
  const three = log.list({}, { limit: 2, after: two.next });
  assert.deepEqual([three.items.map((r) => r.id), three.next], [all.slice(4, 6), undefined]);
  // Filtered, only matching older records make a next page.
  assert.equal(log.list({ plugin: "b" }, { limit: 3 }).next, undefined);
  assert.ok(log.list({ plugin: "b" }, { limit: 2 }).next);
  // What the cursor goes on to has been let go.
  add(10);
  assert.equal(log.size, 10);
  assert.deepEqual(log.list({}, { after: two.next }), { items: [] });
  // Half of it has: the rest comes, once.
  const half = log.list({}, { limit: 4 });
  add(3);
  assert.equal(log.list({}, { after: half.next }).items.length, 3);
  for (const after of ["", "7", "x.7", "nonsense", `${"x".repeat(50)}.1`]) assert.deepEqual(log.list({}, { after }), { items: [] });
  // Any limit a page over the bridge could send.
  const big = new ReadLog(LIMIT_MAX + 20);
  for (let i = 0; i < LIMIT_MAX + 10; i++) big.add({ plugin: "a", method: "of", types: [], count: 0, ok: true });
  assert.deepEqual([9999, undefined, null, "5", NaN, 0, -3, 2.7].map((limit) => big.list(null, { limit } as never).items.length), [LIMIT_MAX, 100, 100, 100, 100, 1, 1, 2]);
});

test("the page is given the record and the grants, and never graph.scoped", async () => {
  assert.ok(!(KEYS as readonly string[]).includes("graph.scoped"));
  const stub: Plugin = { id: "stub", apply: (ctx) => INJECT.forEach((k) => ctx.provide(k, () => ({}))) };
  // Its graph.read is the stub's: the reads here are all refused before it is asked.
  const reader: Plugin = { id: "summary", inject: ["graph.scoped"], apply() {} };
  const modules: Record<string, Plugin> = { stub, scope: scope as Plugin, serve, bridge: bridge as Plugin, reader };
  let port = 0;
  const rt = new Runtime();
  const loader = new Loader(rt, { base: "mem:/", import: async (u) => ({ default: modules[u.slice(5)]! }) });
  const tree = (on: boolean): Entry[] => [
    { id: "stub", plugin: "stub" },
    { id: "scope", plugin: "scope", config: { grants: { other: ["work"] } }, disabled: !on },
    { id: "bridge", plugin: "bridge", config: { port: 0, onListen: (p: number) => (port = p) } },
    { id: "serve", plugin: "serve" },
    { id: "reader", plugin: "reader" },
  ];
  const caps = async () => ((await (await fetch(`http://127.0.0.1:${port}/caps`)).json()) as { keys: string[] }).keys;
  const call = async (key: string, method: string, ...args: unknown[]) =>
    (await (await fetch(`http://127.0.0.1:${port}/call`, { method: "POST", body: JSON.stringify({ key, method, args }) })).json()) as { value?: any; error?: string };
  try {
    await loader.apply(tree(true));
    await rt.settle();
    const keys = await caps();
    assert.ok(keys.includes("graph.reads") && keys.includes(STATE));
    assert.ok(!keys.includes("graph.scoped"));
    await refusal(loader.fiber("reader")!.ctx.get<GraphScoped>("graph.scoped").of("work"));
    assert.deepEqual((await call("graph.reads", "list", { plugin: "summary" }, { limit: 5 })).value.items.map((r: ReadRecord) => [r.plugin, r.ok]), [["summary", false]]);
    assert.deepEqual((await call(STATE, "state")).value.grants, [{ plugin: "other", types: ["work"] }]);
    assert.match((await call("graph.scoped", "of", "work")).error ?? "", /not served/);
    // Turned off, its keys go, and the bridge stays for the rest of the page.
    await loader.apply(tree(false));
    await rt.settle();
    assert.deepEqual(await caps(), [...KEYS]);
  } finally {
    await loader.apply([]);
  }
  // As the server loads it: nothing granted, and the bridge doesn't wait for it.
  const entries = serverTree({ data: "/home/me/data", port: 5180, write: false });
  assert.deepEqual(entries.find((e) => e.id === "graph-scope"), { id: "graph-scope", plugin: "plugins/graph-scope/index.ts" });
  assert.ok(entries.some((e) => e.id === "graph-scope-serve"));
  assert.ok(serve.inject!.includes(SERVE) && !serve.inject!.includes("graph.scoped"));
});

test("the views' words: how a plugin reads the map, whose reads a card shows, and a run's reads in one line", () => {
  const doc = (over: Partial<PluginDoc>, ...keys: string[]): PluginDoc => ({ id: "p", side: "server", state: "active", position: [0], inject: keys.map((key) => ({ key })), provides: [], actions: [], places: [], ...over });
  const said = (d: PluginDoc) => accessOf(d).join(" ");
  assert.match(said(doc({}, "graph.read", "graph.watch")), /every kind of item, through graph\.read, graph\.watch\. Those reads aren't limited or noted/);
  assert.match(said(doc({}, "graph.stage")), /every kind of item, through graph\.stage/);
  const only = said(doc({}, "graph.scoped"));
  assert.match(only, /limited to the kinds of item it was given/);
  assert.match(only, /may still see items/);
  assert.doesNotMatch(only, /every kind/);
  // Both: the scoped reads' limit isn't the plugin's.
  assert.match(said(doc({}, "graph.scoped", "graph.read")), /every kind of item, through graph\.read.*doesn't limit its other reads/);
  assert.match(said(doc({}, "slot.fill")), /doesn't read the map directly.*may still see/);
  assert.match(said(doc({ effectsUnread: true, state: "failed" })), /is unknown/);
  assert.match(said(doc({ effectsUnread: true }, "graph.scoped")), /there may be more/);

  // A record names a plugin. A card is named for its folder, which may be none of its plugins.
  const [one, many] = byFolder([
    doc({ id: "summary", folder: "words-and-more", parts: ["summary-part"] }),
    doc({ id: "a", folder: "two" }),
    doc({ id: "b", folder: "two", side: "page" }),
  ]);
  assert.deepEqual([one!.id, idsOf(one!)], ["words-and-more", ["summary", "summary-part"]]);
  assert.deepEqual([many!.id, idsOf(many!)], ["two", ["a", "b"]]);
  assert.deepEqual(idsOf(doc({})), ["p"]);

  const read = (time: string, ok = true, types = ["work"]): ReadRecord => ({ id: time, time, plugin: "p", method: "of", types, count: ok ? 3 : 0, ok });
  assert.equal(summary([]), undefined);
  assert.equal(summary([read("1")]), "1 scoped read");
  assert.equal(summary([read("1"), read("2", false)]), "2 scoped reads, 1 refused");
  assert.equal(summary([read("1", false)], true), "1+ scoped reads, 1+ refused");
  assert.deepEqual([outcome(read("1")), outcome(read("1", false)), typesOf(read("1", true, [])), typesOf(read("1"))], ["3 returned", "refused", "no types recorded", "work"]);
  assert.deepEqual(newest([[read("3"), read("1")], [read("2")]], 2).map((r) => r.id), ["3", "2"]);
});
