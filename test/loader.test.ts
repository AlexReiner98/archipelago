import assert from "node:assert/strict";
import { test } from "node:test";
import type { Caller, Dispose } from "../spec/common.ts";
import { byPosition } from "../spec/common.ts";
import { Runtime, type Plugin } from "../runtime/core.ts";
import { Loader, move, type Entry } from "../runtime/loader.ts";
import type { LoaderEntries, LoaderEntry, LoaderTree } from "../spec/loader.ts";

const BASE = "mem:/plugins/";

/** A loader over modules held in memory, keyed by url. */
function setup(modules: Record<string, Plugin>) {
  const rt = new Runtime();
  const errors: unknown[] = [];
  rt.onError = (_f, e) => errors.push(e);
  const loader = new Loader(rt, {
    base: BASE,
    import: async (url) => {
      const m = modules[url.slice(BASE.length)];
      if (!m) throw new Error(`no module ${url}`);
      return { default: m };
    },
  });
  return { rt, loader, errors };
}

interface Words {
  say(word: string): Dispose;
  all(): string[];
}

/** A broker that orders what plugins say by the config tree. */
const words: Plugin = {
  id: "words",
  apply(ctx) {
    const said: { caller: Caller; seq: number; word: string }[] = [];
    let seq = 0;
    ctx.provide<Words>("demo.words", (caller, from) => ({
      say: (word) =>
        from.effect(() => {
          const e = { caller, seq: seq++, word };
          said.push(e);
          return () => said.splice(said.indexOf(e), 1);
        }),
      all: () => [...said].sort((a, b) => byPosition(a.caller, b.caller) || a.seq - b.seq).map((e) => e.word),
    }));
  },
};

const speaker: Plugin<{ words: string[] }> = {
  id: "speaker",
  inject: ["demo.words"],
  apply(ctx, config) {
    const w = ctx.get<Words>("demo.words");
    for (const word of config.words) w.say(word);
  },
};

const all = (rt: Runtime) => rt.root.get<Words>("demo.words").all();

test("the config tree loads, disables, reconfigures and unloads entries", async () => {
  const { rt, loader } = setup({ "words.ts": words, "speaker.ts": speaker });
  const tree: Entry[] = [
    { id: "a", plugin: "speaker.ts", config: { words: ["a"] } },
    { id: "words", plugin: "words.ts" },
    { id: "b", plugin: "speaker.ts", config: { words: ["b"] } },
  ];
  await loader.apply(tree);
  assert.deepEqual(all(rt), ["a", "b"]);

  await loader.edit((t) => (t[0]!.disabled = true, t));
  assert.deepEqual(all(rt), ["b"]);
  assert.equal(loader.status()[0]!.state, "off");

  await loader.edit((t) => (delete t[0]!.disabled, (t[2]!.config = { words: ["b2", "b3"] }), t));
  assert.deepEqual(all(rt), ["a", "b2", "b3"]);

  await loader.edit((t) => t.filter((e) => e.id !== "a"));
  assert.deepEqual(all(rt), ["b2", "b3"]);

  await loader.apply([]);
  assert.equal(rt.fibers.size, 0, "nothing is left");
});

test("moving an entry reorders what it contributed, without reloading", async () => {
  const { rt, loader } = setup({ "words.ts": words, "speaker.ts": speaker });
  await loader.apply([
    { id: "words", plugin: "words.ts" },
    { id: "a", plugin: "speaker.ts", config: { words: ["a"] } },
    { id: "g", children: [{ id: "b", plugin: "speaker.ts", config: { words: ["b"] } }] },
  ]);
  assert.deepEqual(all(rt), ["a", "b"]);
  const fa = loader.fiber("a");
  await loader.edit((t) => move(t, "a", "g", 1));
  assert.deepEqual(all(rt), ["b", "a"]);
  assert.equal(loader.fiber("a"), fa, "same fiber");
  assert.deepEqual(fa!.position(), [1, 1], "a now sits second in g");
});

test("a disabled group turns off everything in it", async () => {
  const { rt, loader } = setup({ "words.ts": words, "speaker.ts": speaker });
  await loader.apply([
    { id: "words", plugin: "words.ts" },
    { id: "g", disabled: true, children: [{ id: "a", plugin: "speaker.ts", config: { words: ["a"] } }] },
  ]);
  assert.deepEqual(all(rt), []);
  await loader.edit((t) => (delete t[1]!.disabled, t));
  assert.deepEqual(all(rt), ["a"]);
});

test("the first provider in the tree is the one bound; moving it switches", async () => {
  const named = (name: string): Plugin => ({
    id: name,
    apply: (ctx) => void ctx.provide("demo.name", () => name),
  });
  const reader: Plugin = { id: "reader", inject: ["demo.name"], apply() {} };
  const { rt, loader } = setup({ "one.ts": named("one"), "two.ts": named("two"), "reader.ts": reader });
  await loader.apply([
    { id: "one", plugin: "one.ts" },
    { id: "two", plugin: "two.ts" },
    { id: "r", plugin: "reader.ts" },
  ]);
  assert.equal(loader.fiber("r")!.ctx.get("demo.name"), "one");
  await loader.edit((t) => move(t, "two", null, 0));
  assert.equal(loader.fiber("r")!.ctx.get("demo.name"), "two", "rebound to the new first");
  await loader.edit((t) => t.filter((e) => e.id !== "two"));
  assert.equal(loader.fiber("r")!.ctx.get("demo.name"), "one");
  assert.equal(rt.root.get("demo.name"), "one");
});

test("an entry's intercept reaches providers as the actor and run, updated in place", async () => {
  const seen: Caller[] = [];
  const who: Plugin = {
    id: "who",
    apply: (ctx) => void ctx.provide("demo.who", (caller) => ({ ask: () => seen.push({ ...caller, position: caller.position }) })),
  };
  let applies = 0;
  const asker: Plugin = {
    id: "asker",
    inject: ["demo.who"],
    apply(ctx) {
      applies++;
      (globalThis as { ask?: () => void }).ask = () => ctx.get<{ ask(): void }>("demo.who").ask();
    },
  };
  const { loader } = setup({ "who.ts": who, "asker.ts": asker });
  const actor = { id: "e_owner", kind: "person" };
  await loader.apply([
    { id: "who", plugin: "who.ts" },
    { id: "page", intercept: { actor }, children: [{ id: "asker", plugin: "asker.ts" }] },
  ]);
  const ask = () => (globalThis as { ask?: () => void }).ask!();
  ask();
  await loader.edit((t) => ((t[1]!.intercept = { actor, run: "e_run2" }), t));
  ask();
  assert.equal(applies, 1, "no reload for a new intercept");
  assert.deepEqual(seen, [
    { plugin: "asker", actor, run: undefined, for: undefined, as: "e_owner", position: [1, 0] },
    { plugin: "asker", actor, run: "e_run2", for: undefined, as: "e_owner", position: [1, 0] },
  ]);
});

test("a module that fails to import is reported and the rest still load", async () => {
  const { rt, loader, errors } = setup({ "words.ts": words });
  await loader.apply([
    { id: "words", plugin: "words.ts" },
    { id: "gone", plugin: "missing.ts" },
  ]);
  assert.equal(errors.length, 1);
  assert.deepEqual(
    loader.status().map((s) => [s.id, s.state]),
    [
      ["words", "active"],
      ["gone", "failed"],
    ],
  );
  assert.deepEqual(rt.keys(), ["loader.tree", "loader.entries", "demo.words"], "the loader's own keys, and the plugin's");
});

test("loader.tree: a plugin reads the tree and the template, edits it, and hears each change", async () => {
  const { rt, loader } = setup({ "words.ts": words, "speaker.ts": speaker });
  await loader.apply([
    { id: "words", plugin: "words.ts" },
    { id: "a", plugin: "speaker.ts", config: { words: ["a"] } },
  ]);
  const lt = rt.root.get<LoaderTree>("loader.tree");
  let heard = 0;
  lt.watch(() => heard++);
  await lt.edit((t) => (t.find((e) => e.id === "a")!.disabled = true, t));
  assert.equal(heard, 1);
  assert.equal(lt.tree().find((e) => e.id === "a")!.disabled, true);
  assert.equal(lt.base().find((e) => e.id === "a")!.disabled, undefined, "the template is as the host started it");
  assert.deepEqual(lt.status().map((s) => [s.id, s.state]), [["words", "active"], ["a", "off"]]);
});

test("status says off for a disabled entry, and waiting with what it misses", async () => {
  const { loader } = setup({ "words.ts": words, "speaker.ts": speaker });
  await loader.apply([
    { id: "a", plugin: "speaker.ts", config: { words: ["a"] } },
    { id: "b", plugin: "speaker.ts", config: { words: ["b"] }, disabled: true },
  ]);
  const state = () => loader.status().map(({ id, state, missing }) => ({ id, state, missing }));
  assert.deepEqual(state(), [
    { id: "a", state: "waiting", missing: ["demo.words"] },
    { id: "b", state: "off", missing: undefined },
  ]);
  await loader.edit((t) => [{ id: "words", plugin: "words.ts" }, ...t]);
  assert.deepEqual(state(), [
    { id: "words", state: "active", missing: undefined },
    { id: "a", state: "active", missing: undefined },
    { id: "b", state: "off", missing: undefined },
  ]);
});

// ---------- loader.entries: a swap changes a group of entries or none of them ----------

/** What each test plugin did, in order. */
let world: string[] = [];
/** A plugin that says when it starts and unloads, and provides `key`. */
const part = (id: string, v: string, more: { key?: string; inject?: string[]; apply?: () => unknown; undo?: () => unknown } = {}): Plugin => ({
  id,
  inject: more.inject,
  apply(ctx) {
    ctx.effect(() => {
      world.push(`+${id} ${v}`);
      return () => (world.push(`-${id} ${v}`), more.undo?.());
    });
    if (more.key) ctx.provide(more.key, () => v);
    return more.apply?.();
  },
});
const put = (entry: LoaderEntry, now: LoaderEntry = entry) => ({ template: entry, now });
const states = (loader: Loader) => Object.fromEntries(loader.status().map((s) => [s.id, s.state]));
/** A provider `p`, `user` of it, `other` that uses neither; `p` may be swapped for any of `versions`. */
async function swapping(versions: Record<string, Plugin>, more: { user?: Plugin; old?: Plugin; tree?: Entry[] } = {}) {
  world = [];
  const s = setup({
    "p1.ts": more.old ?? part("p", "1", { key: "demo.p" }),
    "user.ts": more.user ?? part("user", "1", { inject: ["demo.p"] }),
    "other.ts": part("other", "1"),
    ...versions,
  });
  s.rt.teardownLimit = 30;
  await s.loader.apply(more.tree ?? [{ id: "p", plugin: "p1.ts" }, { id: "user", plugin: "user.ts" }, { id: "other", plugin: "other.ts" }]);
  const other = s.loader.fiber("other")?.committed;
  const entries = s.rt.root.get<LoaderEntries>("loader.entries");
  world = [];
  return { ...s, entries, untouched: () => assert.equal(s.loader.fiber("other")?.committed, other, "the unrelated plugin isn't reloaded") };
}

test("swap: the new version replaces the old, its users reload, and nothing else does", async () => {
  const { rt, loader, entries, untouched, errors } = await swapping({ "p2.ts": part("p", "2", { key: "demo.p" }) });
  let heard = 0;
  let trees = 0;
  entries.watch(() => heard++);
  rt.root.get<LoaderTree>("loader.tree").watch(() => trees++);
  const out = await entries.swap({ put: [put({ id: "p", plugin: "p2.ts" })] }, async () => {
    assert.equal(rt.root.get("demo.p"), "2", "keep runs while the new one does");
    assert.equal(loader.tree[0]!.plugin, "p1.ts", "the tree changes once keep has finished");
    assert.equal(heard, 0);
  });
  assert.deepEqual(out, { ok: true, reloaded: ["p", "user"] });
  assert.deepEqual(world, ["-user 1", "-p 1", "+p 2", "+user 1"]);
  assert.equal(entries.template()[0]!.plugin, "p2.ts");
  assert.equal(rt.root.get<LoaderTree>("loader.tree").base()[0]!.plugin, "p1.ts", "base() keeps its meaning");
  assert.deepEqual([heard, trees], [1, 1]);
  untouched();
  assert.deepEqual(errors, []);

  world = [];
  assert.deepEqual(await entries.swap({ put: [put({ id: "p", plugin: "p2.ts" })] }), { ok: true, reloaded: [] });
  assert.deepEqual(world, [], "an entry put as it already runs isn't touched");
});

test("swap: an added entry is in the template, loads as `now` says, and is taken out whole", async () => {
  const { loader, entries, untouched } = await swapping({ "new.ts": part("new", "1"), "more.ts": part("more", "1") });
  const out = await entries.swap({ put: [put({ id: "new", plugin: "new.ts" }, { id: "new", plugin: "new.ts", disabled: true }), put({ id: "more", plugin: "more.ts" })] });
  assert.deepEqual(out, { ok: true, reloaded: ["more"] });
  assert.equal(states(loader).new, "off");
  assert.equal(entries.template().find((e) => e.id === "new")!.disabled, undefined);
  assert.equal(loader.tree.find((e) => e.id === "new")!.disabled, true);
  assert.ok((await entries.swap({ remove: ["new", "more"] })).ok);
  assert.deepEqual(Object.keys(states(loader)), ["p", "user", "other"]);
  assert.deepEqual(entries.template().map((e) => e.id), ["p", "user", "other"]);
  assert.deepEqual(world, ["+more 1", "-more 1"]);
  untouched();
});

test("swap: a group changes together, so one that won't import changes none of them", async () => {
  const { rt, loader, entries, untouched } = await swapping({ "p2.ts": part("p", "2", { key: "demo.p" }) });
  const out = await entries.swap({ put: [put({ id: "p", plugin: "p2.ts" }), put({ id: "user", plugin: "gone.ts" })] });
  assert.ok(!out.ok && out.at === "import" && /user didn't import: no module/.test(out.message), JSON.stringify(out));
  assert.deepEqual(world, [], "nothing unloaded");
  assert.equal(rt.root.get("demo.p"), "1");
  assert.equal(loader.tree[0]!.plugin, "p1.ts");
  assert.deepEqual([...rt.swaps].map(([id, n]) => [id, n.stuck]), [["p", false], ["user", false]], "each says what ran before was kept");
  untouched();

  assert.ok((await entries.swap({ put: [put({ id: "p", plugin: "p2.ts" })] })).ok);
  assert.deepEqual([...rt.swaps.keys()], ["user"], "a change that works clears it");
});

test("swap: what ran before comes back when the new one throws, waits, drops what others use, or keep throws", async () => {
  const cases: [string, Plugin, RegExp, (() => Promise<void>)?][] = [
    ["apply", part("p", "2", { key: "demo.p", apply: () => { throw new Error("no start"); } }), /p failed: no start/],
    ["apply", part("p", "2", { key: "demo.p", apply: async () => { throw new Error("late"); } }), /p failed: late/],
    ["apply", part("p", "2", { key: "demo.p", inject: ["demo.none"] }), /p would wait for demo.none/],
    ["apply", part("p", "2"), /user would wait for demo.p/],
    ["keep", part("p", "2", { key: "demo.p" }), /disk full/, async () => { throw new Error("disk full"); }],
  ];
  for (const [at, next, why, keep] of cases) {
    const { rt, loader, entries, untouched } = await swapping({ "p2.ts": next });
    const out = await entries.swap({ put: [put({ id: "p", plugin: "p2.ts" })] }, keep);
    assert.ok(!out.ok && out.at === at && why.test(out.message), JSON.stringify(out));
    assert.deepEqual(out.ok ? [] : out.stuck, []);
    assert.equal(rt.root.get("demo.p"), "1", "the old one provides again");
    assert.deepEqual(states(loader), { p: "active", user: "active", other: "active" });
    assert.equal(loader.tree[0]!.plugin, "p1.ts");
    assert.equal(entries.template()[0]!.plugin, "p1.ts");
    assert.equal(rt.swaps.get("p")!.stuck, false);
    assert.equal(world.filter((w) => w.startsWith("+p 1")).length, 1);
    untouched();
  }
});

test("swap: an entry that waited may go on waiting, and one that failed may be replaced", async () => {
  const waits = part("p", "1", { inject: ["demo.none"] });
  const { loader, entries } = await swapping({ "p2.ts": part("p", "2", { inject: ["demo.none"] }) }, { old: waits });
  assert.equal(states(loader).p, "waiting");
  assert.ok((await entries.swap({ put: [put({ id: "p", plugin: "p2.ts" })] })).ok);
  assert.equal(states(loader).p, "waiting");

  const b = await swapping({ "p2.ts": part("p", "2", { key: "demo.p" }) }, { tree: [{ id: "p", plugin: "gone.ts" }, { id: "user", plugin: "user.ts" }] });
  assert.equal(states(b.loader).p, "failed");
  assert.deepEqual(await b.entries.swap({ put: [put({ id: "p", plugin: "p2.ts" })] }), { ok: true, reloaded: ["p", "user"] });
});

test("swap: removing a provider leaves what uses it waiting, however far down", async () => {
  const { loader, entries, untouched } = await swapping(
    { "far.ts": part("far", "1", { inject: ["demo.user"] }) },
    {
      user: part("user", "1", { inject: ["demo.p"], key: "demo.user" }),
      tree: [{ id: "p", plugin: "p1.ts" }, { id: "user", plugin: "user.ts" }, { id: "far", plugin: "far.ts" }, { id: "other", plugin: "other.ts" }],
    },
  );
  assert.deepEqual(await entries.swap({ remove: ["p"] }), { ok: true, reloaded: [] });
  assert.deepEqual(states(loader), { user: "waiting", far: "waiting", other: "active" });
  untouched();
});

test("swap: an old version that doesn't unload is stuck, and neither version starts until the host restarts", async () => {
  const undos: [string, () => unknown][] = [
    ["hangs", () => new Promise(() => {})],
    ["throws", () => { throw new Error("can't"); }],
  ];
  for (const [how, undo] of undos) {
    const { rt, loader, entries, untouched } = await swapping(
      { "p2.ts": part("p", "2", { key: "demo.p" }) },
      { old: part("p", "1", { key: "demo.p", undo }) },
    );
    const change = { put: [put({ id: "p", plugin: "p2.ts" })] };
    const out = await entries.swap(change);
    assert.ok(!out.ok && out.at === "unload", `${how}: ${JSON.stringify(out)}`);
    assert.deepEqual(out.ok ? [] : out.stuck, ["p"]);
    assert.deepEqual(states(loader), { p: "failed", user: "waiting", other: "active" });
    assert.ok(!world.some((w) => w.startsWith("+p")), `${how}: neither version starts`);
    assert.match(loader.status()[0]!.error!, /^Off until a restart/);

    const again = await entries.swap(change);
    assert.ok(!again.ok && again.at === "plan", "another swap is refused");
    assert.deepEqual(again.ok ? [] : again.stuck, ["p"]);
    await loader.edit((t) => ((t[0]!.plugin = "p2.ts"), t));
    await loader.reload([`${BASE}p2.ts`]);
    await loader.edit((t) => ((t[0]!.disabled = true), t));
    await loader.edit((t) => (delete t[0]!.disabled, t));
    assert.equal(loader.tree[0]!.plugin, "p2.ts", "an edit is kept in the tree");
    await loader.edit((t) => t.filter((e) => e.id !== "p"));
    await loader.edit((t) => [{ id: "p", plugin: "p2.ts" }, ...t]);
    assert.ok(!world.some((w) => w.startsWith("+p")), `${how}: an edit, a hot reload, off and on, or out and in start nothing`);
    assert.equal(rt.swaps.get("p")!.stuck, true);
    untouched();
  }
});

test("swap: a part of a plugin that doesn't undo makes the whole plugin stuck", async () => {
  const child: Plugin = { id: "child", apply: (ctx) => void ctx.effect(() => () => { throw new Error("child"); }) };
  const whole: Plugin = { id: "p", apply: (ctx) => void ctx.plugin(child) };
  const { entries, loader } = await swapping({ "p2.ts": part("p", "2") }, { old: whole });
  const out = await entries.swap({ put: [put({ id: "p", plugin: "p2.ts" })] });
  assert.ok(!out.ok && out.at === "unload" && out.stuck.includes("p"), JSON.stringify(out));
  assert.equal(states(loader).p, "failed");
});

test("swap: a user that hangs is stuck with what it holds up, and the rest of the group comes back", async () => {
  const { entries, loader, untouched } = await swapping(
    { "p2.ts": part("p", "2", { key: "demo.p" }), "q1.ts": part("q", "1"), "q2.ts": part("q", "2") },
    {
      user: part("user", "1", { inject: ["demo.p"], undo: () => new Promise(() => {}) }),
      tree: [{ id: "p", plugin: "p1.ts" }, { id: "user", plugin: "user.ts" }, { id: "q", plugin: "q1.ts" }, { id: "other", plugin: "other.ts" }],
    },
  );
  const out = await entries.swap({ put: [put({ id: "p", plugin: "p2.ts" }), put({ id: "q", plugin: "q2.ts" })] });
  assert.ok(!out.ok && out.at === "unload", JSON.stringify(out));
  assert.deepEqual(out.ok ? [] : [...out.stuck].sort(), ["p", "user"]);
  assert.deepEqual(states(loader), { p: "failed", user: "failed", q: "active", other: "active" });
  assert.ok(world.includes("+q 1") && !world.includes("+q 2"));
  untouched();
});

test("swap: a new version that won't unload as it is put back keeps the old one off", async () => {
  const { entries, loader } = await swapping({ "p2.ts": part("p", "2", { key: "demo.p", undo: () => new Promise(() => {}) }) });
  const out = await entries.swap({ put: [put({ id: "p", plugin: "p2.ts" })] }, async () => {
    throw new Error("not kept");
  });
  assert.ok(!out.ok && out.at === "keep", JSON.stringify(out));
  assert.deepEqual(out.ok ? [] : out.stuck, ["p"]);
  assert.ok(!world.includes("+p 1"), "the old one isn't started beside it");
  assert.equal(states(loader).user, "waiting");
});

test("swap: a plugin that didn't undo cleanly when it last reloaded goes on running as it is", async () => {
  let clean = false;
  const { entries, loader, rt } = await swapping(
    { "p2.ts": part("p", "2", { key: "demo.p" }) },
    { old: part("p", "1", { key: "demo.p", undo: () => { if (!clean) throw new Error("once"); } }) },
  );
  await loader.edit((t) => ((t[0]!.config = { n: 1 }), t));
  clean = true;
  world = [];
  const out = await entries.swap({ put: [put({ id: "p", plugin: "p2.ts" })] });
  assert.ok(!out.ok && out.at === "unload" && /restart before changing it/.test(out.message), JSON.stringify(out));
  assert.deepEqual(world, [], "nothing unloaded");
  assert.equal(rt.root.get("demo.p"), "1");
});

test("swap: says so when what ran before can't start again", async () => {
  let starts = 0;
  const once = part("p", "1", { key: "demo.p", apply: () => { if (starts++) throw new Error("only once"); } });
  const { entries, loader } = await swapping({ "p2.ts": part("p", "2", { apply: () => { throw new Error("no"); } }) }, { old: once });
  const out = await entries.swap({ put: [put({ id: "p", plugin: "p2.ts" })] });
  assert.ok(!out.ok && out.at === "restore" && /no\. Then.*only once/.test(out.message), JSON.stringify(out));
  assert.equal(states(loader).p, "failed");
});

test("swap: one that fails to start and can't clean up is stuck, and says why it didn't start", async () => {
  const bad = part("p", "2", { key: "demo.p", apply: () => { throw new Error("no start"); }, undo: () => { throw new Error("no undo"); } });
  const { entries, loader, rt } = await swapping({ "p2.ts": bad });
  const out = await entries.swap({ put: [put({ id: "p", plugin: "p2.ts" })] });
  assert.ok(!out.ok && out.at === "apply" && /no start/.test(out.message), JSON.stringify(out));
  assert.deepEqual(out.ok ? [] : out.stuck, ["p"]);
  assert.ok(!world.includes("+p 1"));
  assert.match(rt.swaps.get("p")!.message, /no undo/);
  assert.equal(states(loader).user, "waiting");
});

test("swap: what ran before is stuck when it can't start again and can't clean up", async () => {
  let starts = 0;
  let broken = false;
  const once = part("p", "1", {
    key: "demo.p",
    apply: () => { if (starts++) throw ((broken = true), new Error("only once")); },
    undo: () => { if (broken) throw new Error("no undo"); },
  });
  const { entries, loader, rt, untouched } = await swapping({ "p2.ts": part("p", "2", { apply: () => { throw new Error("no"); } }) }, { old: once });
  const out = await entries.swap({ put: [put({ id: "p", plugin: "p2.ts" })] });
  assert.ok(!out.ok && out.at === "restore" && /^p failed: no\. Then/.test(out.message), JSON.stringify(out));
  assert.deepEqual(out.ok ? [] : out.stuck, ["p"]);
  assert.equal(rt.swaps.get("p")!.stuck, true);
  assert.equal(loader.fiber("p"), undefined);
  untouched();
});

test("swap: a plugin that moves to a new provider and doesn't unload cleanly fails it, and is stuck", async () => {
  // `first` comes before `p` in the tree, so once it is on, user moves to it.
  const { entries, loader, untouched } = await swapping(
    { "first.ts": part("first", "1", { key: "demo.p" }) },
    {
      user: part("user", "1", { inject: ["demo.p"], undo: () => { throw new Error("no undo"); } }),
      tree: [{ id: "first", plugin: "first.ts", disabled: true }, { id: "p", plugin: "p1.ts" }, { id: "user", plugin: "user.ts" }, { id: "other", plugin: "other.ts" }],
    },
  );
  let kept = false;
  const out = await entries.swap({ put: [put({ id: "first", plugin: "first.ts" })] }, async () => void (kept = true));
  assert.ok(!out.ok && out.at === "unload" && /user didn't unload cleanly/.test(out.message), JSON.stringify(out));
  assert.deepEqual(out.ok ? [] : out.stuck, ["user"]);
  assert.equal(kept, false);
  assert.deepEqual(states(loader), { first: "off", p: "active", user: "failed", other: "active" });
  untouched();
});

test("swap: refused whole before anything is imported", async () => {
  const { rt, loader, entries, errors } = await swapping({ "p2.ts": part("p", "2") });
  await loader.edit((t) => [...t, { id: "g", children: [] }]);
  const p2 = put({ id: "p", plugin: "p2.ts" });
  for (const change of [
    { put: [put({ id: "p", plugin: "p2.ts" }, { id: "p", plugin: "p1.ts" })] },
    { put: [p2, p2] },
    { put: [p2], remove: ["p"] },
    { put: [put({ id: "n" })] },
    { put: [put({ id: "g", plugin: "p2.ts" })] },
    { remove: ["nobody"] },
    { remove: ["g"] },
  ]) {
    const out = await entries.swap(change);
    assert.ok(!out.ok && out.at === "plan", JSON.stringify([change, out]));
  }
  assert.deepEqual([rt.root.get("demo.p"), world, errors], ["1", [], []]);
});

test("swap: an edit and a hot reload wait for its turn, then run", async () => {
  const { rt, loader, entries } = await swapping({ "p2.ts": part("p", "2", { key: "demo.p" }) });
  const order: string[] = [];
  let waiting: Promise<unknown>[] = [];
  const swapped = entries.swap({ put: [put({ id: "p", plugin: "p2.ts" })] }, async () => {
    waiting = [
      loader.edit((t) => (order.push(`edit sees ${t[0]!.plugin}`), t)),
      loader.reload([`${BASE}p2.ts`]).then((ids) => order.push(`reloaded ${ids}`)),
    ];
    await new Promise((r) => setTimeout(r, 20));
    order.push("kept");
  });
  assert.ok((await swapped).ok);
  await Promise.all(waiting);
  assert.deepEqual(order, ["kept", "edit sees p2.ts", "reloaded p"]);
  assert.equal(rt.root.get("demo.p"), "2");
});

test("swap: an entry in a group and a moved one stay where they are in the tree and in the template", async () => {
  const { loader, entries } = await swapping({ "p2.ts": part("p", "2", { key: "demo.p" }) }, {
    tree: [{ id: "g", children: [{ id: "p", plugin: "p1.ts" }, { id: "user", plugin: "user.ts" }] }, { id: "other", plugin: "other.ts" }],
  });
  await loader.edit((t) => move(t, "p", null, 1));
  assert.ok((await entries.swap({ put: [put({ id: "p", plugin: "p2.ts" })] })).ok);
  assert.deepEqual(loader.fiber("p")!.position(), [1]);
  assert.equal(entries.template()[0]!.children![0]!.plugin, "p2.ts");
  assert.ok((await entries.swap({ remove: ["p"] })).ok);
  assert.deepEqual(loader.fiber("other")!.position(), [1]);
});

// ---------- hot reload: what ran before comes back, and one that started too early is tried again ----------

/** Loads `old`, then puts `next` in the place of each module it names, ready to reload. */
async function reloading(old: Record<string, Plugin>, next: Record<string, Plugin> = {}) {
  world = [];
  const modules: Record<string, Plugin> = { ...old };
  const s = setup(modules);
  s.rt.teardownLimit = 30;
  await s.loader.apply(Object.keys(old).map((id) => ({ id, plugin: id })));
  assert.deepEqual(s.errors, []);
  world = [];
  Object.assign(modules, next);
  return { ...s, modules, reload: (...ids: string[]) => s.loader.reload(ids.map((id) => BASE + id)) };
}
const broken = () => {
  throw new Error("no good");
};

test("hot reload: when a new version doesn't start, what ran before comes back, with all that changed with it", async () => {
  const { loader, rt, modules, reload } = await reloading(
    { p: part("p", "1", { key: "demo.p" }), user: part("user", "1", { inject: ["demo.p"] }), beside: part("beside", "1"), other: part("other", "1") },
    { p: part("p", "2", { key: "demo.p", apply: broken }), beside: part("beside", "2") },
  );
  const other = loader.fiber("other")?.committed;
  await assert.rejects(reload("p", "beside"), /p didn't start: no good/);
  assert.deepEqual(states(loader), { p: "active", user: "active", beside: "active", other: "active" });
  assert.equal(rt.root.get("demo.p"), "1");
  assert.deepEqual(world.filter((w) => w.includes("beside")), ["-beside 1", "+beside 2", "-beside 2", "+beside 1"]);
  assert.equal(world.filter((w) => w === "+p 1").length, 1, "the old one starts once");
  assert.equal(loader.fiber("other")?.committed, other, "the unrelated plugin isn't reloaded");
  assert.match(rt.swaps.get("p")!.message, /p didn't start: no good/);
  assert.equal(rt.swaps.get("p")!.stuck, false);

  // The next version starts, and nothing is said of the last one.
  modules.p = part("p", "3", { key: "demo.p" });
  assert.deepEqual(await reload("p", "beside"), ["p", "beside"]);
  assert.equal(rt.root.get("demo.p"), "3");
  assert.equal(rt.swaps.size, 0);
});

/** A list of names, and plugins that each add one, and fail unless the name they need is there. */
const list = new Set<string>();
const names: Plugin = { id: "names", apply: (ctx) => void ctx.provide("demo.names", () => list) };
const adds = (id: string, needs?: string): Plugin => ({
  id,
  inject: ["demo.names"],
  apply(ctx) {
    if (needs && !list.has(needs)) throw new Error(`no ${needs}`);
    ctx.effect(() => {
      list.add(id);
      return () => list.delete(id);
    });
  },
});
const allFour = { names: "active", kind: "active", page: "active", tab: "active" };

test("hot reload: one that started before what it needs is tried again, and so is one that needed it", async () => {
  // As types, record and page: `kind` is rebuilt, so it starts after those that weren't.
  const { loader, reload } = await reloading({ names, kind: adds("kind"), page: adds("page", "kind"), tab: adds("tab", "page") });
  for (const ids of [["names", "kind"], ["names", "kind", "page"], ["names", "kind", "tab"], ["kind", "names"]]) {
    await reload(...ids);
    assert.deepEqual(states(loader), allFour, ids.join());
    assert.deepEqual([...list].sort(), ["kind", "page", "tab"]);
  }
});

test("hot reload: one that started too early is tried again as what ran before comes back, too", async () => {
  const { loader, modules, reload } = await reloading(
    { names, kind: adds("kind"), page: adds("page", "kind"), tab: adds("tab", "page"), extra: part("extra", "1") },
    { extra: part("extra", "2", { apply: broken }) },
  );
  await assert.rejects(reload("names", "kind", "extra"), /extra didn't start: no good$/);
  assert.deepEqual(states(loader), { ...allFour, extra: "active" });
  modules.extra = part("extra", "3");
  await reload("names", "kind", "extra");
  assert.deepEqual(states(loader), { ...allFour, extra: "active" });
});

test("hot reload: the tries end, and a reload that doesn't reach one that failed doesn't try it", async () => {
  let tries = 0;
  let fails = false;
  const odd: Plugin = {
    id: "odd",
    inject: ["demo.names"],
    apply() {
      tries++;
      if (fails) broken();
    },
  };
  const { loader, reload, errors } = await reloading({ names, kind: adds("kind"), page: adds("page", "kind"), odd });
  // It wasn't changed itself, so there is nothing of it to put back: it stays failed.
  fails = true;
  tries = 0;
  await reload("names", "kind");
  assert.deepEqual(states(loader), { names: "active", kind: "active", page: "active", odd: "failed" });
  assert.ok(tries > 1 && tries <= 4, `tried ${tries} times`);
  const said = errors.length;
  tries = 0;
  await reload("page");
  assert.equal(tries, 0);
  assert.equal(errors.length, said);
});

test("hot reload: an old version that didn't undo cleanly never starts beside what is left of it", async () => {
  for (const undo of [() => new Promise(() => {}), broken]) {
    const { loader, rt, reload } = await reloading(
      { p: part("p", "1", { undo }), beside: part("beside", "1") },
      { p: part("p", "2", { apply: broken }), beside: part("beside", "2") },
    );
    await assert.rejects(reload("p", "beside"), /p didn't start: no good; off until a restart: p didn't unload cleanly/);
    assert.deepEqual(states(loader), { p: "failed", beside: "active" });
    assert.ok(!world.includes("+p 1"));
    assert.equal(rt.swaps.get("p")!.stuck, true);
    assert.equal(world.filter((w) => w === "+beside 1").length, 1, "the rest comes back");
    assert.deepEqual(await reload("p"), [], "a fix doesn't start it");
    assert.equal(states(loader).p, "failed");
  }
});

test("hot reload: a new version that fails and doesn't clean up isn't tried again, and keeps the old one off", async () => {
  const { loader, rt, reload } = await reloading({ p: part("p", "1") }, { p: part("p", "2", { apply: broken, undo: broken }) });
  await assert.rejects(reload("p"), /p didn't start: no good; off until a restart: p didn't unload cleanly/);
  assert.deepEqual(states(loader), { p: "failed" });
  assert.deepEqual(world, ["-p 1", "+p 2", "-p 2"]);
  assert.equal(rt.swaps.get("p")!.stuck, true);
});

test("hot reload: one that was failing already keeps its new version, and one turned off stays off", async () => {
  const { loader, modules, reload } = await reloading({ p: part("p", "1"), off: part("off", "1") });
  modules.p = part("p", "1", { apply: broken });
  await loader.edit((t) => t.filter((e) => e.id !== "p"));
  await loader.edit((t) => [{ id: "p", plugin: "p" }, ...t.map((e) => ({ ...e, disabled: true }))]);
  assert.deepEqual(states(loader), { p: "failed", off: "off" });
  modules.p = part("p", "2", { apply: () => { throw new Error("still not"); } });
  assert.deepEqual(await reload("p", "off"), ["p", "off"], "in the tree's order");
  assert.deepEqual(states(loader), { p: "failed", off: "off" });
  assert.equal(loader.status()[0]!.error, "still not");
  modules.p = part("p", "3");
  await reload("p");
  assert.deepEqual(states(loader), { p: "active", off: "off" });
});
