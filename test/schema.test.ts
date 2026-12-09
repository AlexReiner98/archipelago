import assert from "node:assert/strict";
import { test } from "node:test";
import type { ActionContext, ActionInvoke, ActionRegister, Outcome } from "../spec/action.ts";
import type { Fact } from "../spec/changeset.ts";
import type { Json, Page } from "../spec/common.ts";
import type { GraphRead } from "../spec/graph.ts";
import { COMMON, type LinkInfo, type TypeInfo, type TypesAcyclic, type TypesRead } from "../spec/types.ts";
import { Runtime, type Plugin } from "../runtime/core.ts";
import { Loader, type Entry as TreeEntry } from "../runtime/loader.ts";
import action from "../plugins/action/index.ts";
import graph from "../plugins/graph/index.ts";
import history from "../plugins/history/index.ts";
import schema from "../plugins/schema/index.ts";
import type { Held } from "../plugins/schema/quarantine.ts";
import type { Entry } from "../plugins/history/journal.ts";

const BASE = "mem:/plugins/";

const work: TypeInfo = {
  name: "work",
  base: "work",
  statuses: { open: ["todo", "doing"], closed: ["done"] },
  fields: { ...COMMON, due: { kind: "date" }, owner: { kind: "text" } },
  trial: false,
  plugin: "types",
};
const bug: TypeInfo = { ...work, name: "bug", fields: { ...work.fields, severity: { kind: "choice", values: ["low", "high"] } }, trial: true };
const question: TypeInfo = { ...work, name: "question", base: "question", statuses: { open: ["open"], closed: ["decided"] }, fields: { ...COMMON } };
const dependsOn: LinkInfo = { name: "depends_on", from: ["work"], to: ["work"], plugin: "types" };

/** Stands in for the types broker: what it holds can change while the test runs. */
const defined = new Map<string, TypeInfo | LinkInfo>();
/** Kinds of link held acyclic (types.acyclic), as the broker would answer. */
const acyclic = new Set<string>();
/** Who hears the stand-in broker change: `retyped()` tells them, as the broker would when a plugin defines or takes back. */
const typeWatchers = new Set<() => void>();
const retyped = () => typeWatchers.forEach((on) => on());
const types: Plugin = {
  id: "types",
  apply(ctx) {
    ctx.provide<TypesRead>("types.read", () => ({
      all: () => ({ types: [...defined.values()].filter((t): t is TypeInfo => "statuses" in t), links: [...defined.values()].filter((t): t is LinkInfo => !("statuses" in t)) }),
      get: (name) => defined.get(name),
      watch: (on) => (typeWatchers.add(on), () => void typeWatchers.delete(on)),
    }));
    ctx.provide<TypesAcyclic>("types.acyclic", () => ({
      hold: (link) => (acyclic.add(link), () => void acyclic.delete(link)),
      held: () => [...acyclic],
      watch: () => () => {},
    }));
  },
};

const probe: Plugin = {
  id: "probe",
  inject: ["action.invoke", "action.register", "graph.read"],
  apply(ctx) {
    ctx.get<ActionRegister>("action.register").register({
      name: "probe.write",
      title: "Write facts",
      input: { type: "object", required: ["facts"] },
      async run(input: { facts: Fact[] }, call: ActionContext) {
        call.write(input.facts);
        return null;
      },
    });
    // Undoes a change and writes facts of its own, in one change set: an undo inside another action.
    ctx.get<ActionRegister>("action.register").register({
      name: "probe.undo_and_write",
      title: "Undo a change, and write facts",
      input: { type: "object", required: ["change", "facts"] },
      async run(input: { change: string; facts: Fact[] }, call: ActionContext) {
        await call.call("history.undo", { change: input.change });
        call.write(input.facts);
        return null;
      },
    });
  },
};

async function setup(strict = false) {
  defined.clear();
  acyclic.clear();
  for (const t of [work, bug, question, dependsOn]) defined.set(t.name, t);
  const rt = new Runtime();
  const errors: unknown[] = [];
  rt.onError = (_f, e) => errors.push(e);
  const modules: Record<string, Plugin> = { "graph.ts": graph, "action.ts": action, "types.ts": types, "schema.ts": schema, "history.ts": history, "probe.ts": probe };
  const loader = new Loader(rt, { base: BASE, import: async (url) => ({ default: modules[url.slice(BASE.length)] }) });
  const tree: TreeEntry[] = [
    { id: "graph", plugin: "graph.ts" },
    { id: "action", plugin: "action.ts" },
    { id: "types", plugin: "types.ts" },
    { id: "schema", plugin: "schema.ts", config: { strict } },
    { id: "history", plugin: "history.ts" },
    { id: "probe", plugin: "probe.ts" },
  ];
  await loader.apply(tree);
  const ctx = loader.fiber("probe")!.ctx.intercept({ actor: { id: "agent:test", kind: "agent" }, run: "r1" });
  const invoke = ctx.get<ActionInvoke>("action.invoke");
  const read = ctx.get<GraphRead>("graph.read");
  const call = <O extends Json = Json>(name: string, input: Json, reason = "a test"): Promise<Outcome<O>> =>
    invoke.invoke<O>({ action: name, input, authority: { of: "agent", basis: "test" }, reason });
  const write = (...facts: Fact[]) => call("probe.write", { facts } as unknown as Json);
  const ok = async <O extends Json>(p: Promise<Outcome<O>>) => {
    const o = await p;
    if (!o.ok) assert.fail(`refused: ${o.refused.code} ${o.refused.message}`);
    return o;
  };
  const refused = async (p: Promise<Outcome>) => {
    const o = await p;
    if (o.ok) assert.fail("applied, but should have been refused");
    return o.refused;
  };
  const held = async (state?: string) => ((await ok(call<Json>("schema.quarantined", state ? { state } : {}))).output as unknown as Page<Held>).items;
  const journal = async () => ((await ok(call<Json>("history.list", {}))).output as unknown as Page<Entry>).items;
  return { loader, errors, call, write, ok, refused, held, journal, read, stop: () => loader.apply([]) };
}

const task = (id: string, extra: Fact[] = []): Fact[] => [["+", id, "type", "work"], ["+", id, "title", id.toUpperCase()], ["+", id, "status", "todo"], ...extra];

test("a set that fits applies and is journalled; flavours take their base's statuses", async () => {
  const s = await setup();
  try {
    await s.ok(s.write(...task("a"), ...task("b"), ["+", "l1", "type", "depends_on"], ["+", "l1", "from", "a"], ["+", "l1", "to", "b"]));
    await s.ok(s.write(["+", "c", "type", "bug"], ["+", "c", "status", "done"], ["+", "c", "severity", "high"], ["+", "c", "owner", "a"], ["+", "c", "due", "2026-12-01"]));
    assert.equal((await s.read.get(["c"]))[0]?.fields.severity, "high");
    assert.equal((await s.journal()).length, 2);
    assert.deepEqual(await s.held(), []);
  } finally {
    await s.stop();
  }
});

test("a set that doesn't fit is quarantined: refused whole, kept with what was wrong, not journalled", async () => {
  const s = await setup();
  try {
    await s.ok(s.write(...task("a"), ["+", "q", "type", "question"], ["+", "q", "status", "open"]));
    const cases: [Fact[], string][] = [
      [[["+", "x", "type", "work"], ["+", "x", "colour", "red"]], "schema.field_unknown"],
      [[["+", "x", "type", "work"], ["+", "x", "status", "decided"]], "schema.status"],
      [[["+", "x", "type", "work"], ["+", "x", "title", 7]], "schema.field_kind"],
      [[["+", "x", "type", "bug"], ["+", "x", "severity", "mild"]], "schema.field_kind"],
      [[["+", "l", "type", "depends_on"], ["+", "l", "from", "a"], ["+", "l", "to", "nobody"]], "schema.link_end"],
      [[["+", "l", "type", "depends_on"], ["+", "l", "from", "a"], ["+", "l", "to", "q"]], "schema.link_end"],
      [[["+", "l", "type", "depends_on"], ["+", "l", "from", "a"]], "schema.link_end"],
      [[["+", "x", "type", "work"], ["+", "x", "from", "a"], ["+", "x", "to", "a"]], "schema.not_a_link"],
      [[["+", "x", "title", "no type"]], "schema.type_missing"],
    ];
    for (const [facts, code] of cases) {
      const r = await s.refused(s.write(...facts));
      assert.equal(r.code, "schema.quarantined", JSON.stringify(facts));
      const problems = (r.detail as { problems: { code: string }[] }).problems;
      assert.ok(problems.some((p) => p.code === code), `${code} for ${JSON.stringify(facts)}: ${r.message}`);
    }
    // Refused whole: the fitting half of a set isn't applied either.
    await s.refused(s.write(...task("y"), ["+", "a", "colour", "red"]));
    assert.deepEqual(await s.read.get(["x", "l", "y"]), [null, null, null]);
    assert.equal((await s.journal()).length, 1);
    const held = await s.held("held");
    assert.equal(held.length, cases.length + 1);
    assert.equal(held[0]!.change.header.actor.id, "agent:test");
    assert.ok(held[0]!.problems.length);
  } finally {
    await s.stop();
  }
});

test("only what a set says is checked on an item already there", async () => {
  const s = await setup();
  try {
    // Written before its type was defined: no check then, and its odd field stays.
    defined.delete("work");
    await s.ok(s.write(...task("a"), ["+", "a", "colour", "red"]));
    defined.set("work", work);
    await s.ok(s.write(["-", "a", "status", "todo"], ["+", "a", "status", "doing"]));
    await s.refused(s.write(["+", "a", "size", 3]));
    // Given a new type, it is checked whole.
    await s.refused(s.write(["-", "a", "type", "work"], ["+", "a", "type", "bug"]));
  } finally {
    await s.stop();
  }
});

test("types nobody defines pass, unless strict", async () => {
  let s = await setup();
  try {
    await s.ok(s.write(["+", "e1", "type", "event"], ["+", "e1", "anything", 1]));
  } finally {
    await s.stop();
  }
  s = await setup(true);
  try {
    const r = await s.refused(s.write(["+", "e1", "type", "event"]));
    assert.match(r.message, /No plugin defines the type event/);
  } finally {
    await s.stop();
  }
});

test("release sends a held set again: applied once it fits, and marked; still held if not", async () => {
  const s = await setup(true);
  try {
    const r = await s.refused(s.write(["+", "e1", "type", "event"], ["+", "e1", "title", "Launch"]));
    const q = (r.detail as { quarantine: string }).quarantine;
    const again = await s.refused(s.call("schema.release", { quarantine: q }));
    assert.equal(again.code, "schema.misfit");
    assert.equal((await s.held("held")).length, 1, "a failed release holds nothing new");

    defined.set("event", { ...question, name: "event", base: "question" });
    const out = await s.ok(s.call("schema.release", { quarantine: q }, "event is defined now"));
    assert.equal(out.committed!.header.action, "schema.release");
    assert.equal((await s.read.get(["e1"]))[0]?.fields.title, "Launch");
    const [rel] = await s.held("released");
    assert.equal(rel!.id, q);
    assert.equal(rel!.released, out.change);
    const twice = await s.refused(s.call("schema.release", { quarantine: q }));
    assert.equal(twice.code, "schema.not_held");
  } finally {
    await s.stop();
  }
});

test("drop stops holding a set and keeps the record; check says whether facts fit without writing", async () => {
  const s = await setup();
  try {
    const r = await s.refused(s.write(["+", "x", "type", "work"], ["+", "x", "colour", "red"]));
    const q = (r.detail as { quarantine: string }).quarantine;
    await s.ok(s.call("schema.drop", { quarantine: q }, "a typo"));
    assert.deepEqual(await s.held("held"), []);
    const [d] = await s.held("dropped");
    assert.deepEqual(d!.dropped, { reason: "a typo", by: "agent:test" });

    const fits = (await s.ok(s.call<Json>("schema.check", { facts: task("n") as unknown as Json }))).output as { fits: boolean };
    assert.equal(fits.fits, true);
    const not = (await s.ok(s.call<Json>("schema.check", { facts: [["+", "n", "type", "work"], ["+", "n", "status", "maybe"]] }))).output as { fits: boolean; problems: { code: string }[] };
    assert.equal(not.fits, false);
    assert.equal(not.problems[0]!.code, "schema.status");
    assert.deepEqual(await s.read.get(["n"]), [null]);
  } finally {
    await s.stop();
  }
});

test("each type's record: what is made of it and the misses it causes, trial flavours marked", async () => {
  const s = await setup();
  try {
    await s.ok(s.write(...task("a"), ...task("b")));
    await s.ok(s.write(["+", "c", "type", "bug"], ["+", "c", "severity", "low"]));
    await s.ok(s.write(["-", "a", "status", "todo"], ["+", "a", "status", "done"]));
    await s.refused(s.write(["+", "d", "type", "bug"], ["+", "d", "severity", "mild"], ["+", "e", "type", "bug"], ["+", "e", "colour", "red"]));
    await s.ok(s.write(["+", "u", "type", "event"]));
    const rec = (await s.ok(s.call<Json>("schema.record", {}))).output as unknown as { type: string; made: number; misses: number; trial?: boolean; base?: string; defined?: boolean; lastMiss?: string }[];
    const of = (t: string) => rec.find((r) => r.type === t)!;
    assert.deepEqual([of("work").made, of("work").misses, of("work").trial], [2, 0, false]);
    assert.deepEqual([of("bug").made, of("bug").misses, of("bug").trial, of("bug").base], [1, 1, true, "work"], "one held set is one miss");
    assert.ok(of("bug").lastMiss);
    assert.deepEqual([of("question").made, of("question").misses], [0, 0], "a defined type with nothing made shows, at zero");
    assert.deepEqual([of("event").made, of("event").defined], [1, false]);
    const one = (await s.ok(s.call<Json>("schema.record", { type: "bug" }))).output as unknown as unknown[];
    assert.equal(one.length, 1);
  } finally {
    await s.stop();
  }
});

test("untyped: items whose type went with its plugin stay, and say whose it was", async () => {
  const s = await setup();
  try {
    await s.ok(s.write(...task("a"), ...task("b"), ["+", "c", "type", "bug"], ["+", "c", "title", "C"], ["+", "l1", "type", "depends_on"], ["+", "l1", "from", "a"], ["+", "l1", "to", "b"]));
    await s.ok(s.write(["+", "e1", "type", "event"]));
    type Out = { types: { type: string; plugin?: string; base?: string; items: number; more?: boolean }[] };
    const untyped = async () => ((await s.ok(s.call<Json>("schema.untyped", {}))).output as unknown as Out).types;
    assert.deepEqual(await untyped(), [{ type: "event", items: 1 }], "never defined: no plugin to name");

    // The plugin that defined work, bug and depends_on is turned off: their definitions go, the items stay.
    for (const t of ["work", "bug", "depends_on"]) defined.delete(t);
    retyped();
    const gone = await untyped();
    assert.deepEqual(
      gone.map((t) => [t.type, t.plugin, t.base, t.items]),
      [
        ["work", "types", "work", 2],
        ["bug", "types", "work", 1],
        ["depends_on", "types", "link", 1],
        ["event", undefined, undefined, 1],
      ],
      "whose it was first, most items first",
    );
    assert.equal((await s.read.get(["a"]))[0]?.fields.title, "A", "the item is unchanged");

    const page = (await s.ok(s.call<Json>("schema.untyped", { type: "work", limit: 1 }))).output as unknown as { items: { id: string; title?: string; status?: string }[]; next?: string };
    assert.deepEqual(page.items, [{ id: "a", title: "A", status: "todo" }]);
    const rest = (await s.ok(s.call<Json>("schema.untyped", { type: "work", after: page.next! } as unknown as Json))).output as unknown as { items: { id: string }[]; next?: string };
    assert.deepEqual(rest.items.map((i) => i.id), ["b"]);
    assert.equal(rest.next, undefined);

    // Turned back on: nothing is left without its type, and nothing about the items changed.
    for (const t of [work, bug, dependsOn]) defined.set(t.name, t);
    retyped();
    assert.deepEqual((await untyped()).map((t) => t.type), ["event"]);
    assert.equal((await s.refused(s.call("schema.untyped", { type: "work" }))).code, "schema.defined");
  } finally {
    await s.stop();
  }
});

test("unloading the schema plugin takes its stage: writes are no longer checked", async () => {
  const s = await setup();
  try {
    await s.refused(s.write(["+", "x", "type", "work"], ["+", "x", "colour", "red"]));
    await s.loader.edit((t) => t.filter((e) => e.id !== "schema"));
    await s.ok(s.write(["+", "x", "type", "work"], ["+", "x", "colour", "red"]));
    assert.deepEqual(s.errors, []);
  } finally {
    await s.stop();
  }
});

test("a link given a new type is checked with the ends it already had, which exist", async () => {
  const s = await setup();
  try {
    defined.set("tie", { name: "tie", plugin: "types" });
    await s.ok(s.write(["+", "n1", "type", "note"], ["+", "n1", "title", "Undeclared"], ...task("t1")));
    await s.ok(s.write(["+", "l1", "type", "old_tie"], ["+", "l1", "from", "n1"], ["+", "l1", "to", "t1"]));
    await s.ok(s.write(["-", "l1", "type", "old_tie"], ["+", "l1", "type", "tie"]));
    const [l1] = await s.read.get(["l1"]);
    assert.equal(l1?.type, "tie");
    assert.deepEqual(await s.held(), []);
  } finally {
    await s.stop();
  }
});

const link = (id: string, from: string, to: string, type = "depends_on"): Fact[] => [["+", id, "type", type], ["+", id, "from", from], ["+", id, "to", to]];

test("an undo always applies, even of what the types defined now no longer allow; an undo inside another action is checked (#177)", async () => {
  const s = await setup();
  try {
    // Work has a field `old`, and an item holds a value in it.
    defined.set("work", { ...work, fields: { ...work.fields, old: { kind: "text" } } });
    await s.ok(s.write(...task("a", [["+", "a", "old", "kept then"]])));
    // The field goes from the type, and the old value is cleared (a retraction fits any type).
    defined.set("work", work);
    retyped();
    const cleared = await s.ok(s.write(["-", "a", "old", "kept then"]));
    // Written now, the field doesn't fit.
    assert.equal((await s.refused(s.write(["+", "a", "old", "again"]))).code, "schema.quarantined");
    assert.equal((await s.held("held")).length, 1);

    // Undone, the value comes back: what the map held before, held back by nothing.
    const undo = await s.ok(s.call("history.undo", { change: cleared.change! }));
    assert.equal((await s.read.get(["a"]))[0]!.fields.old, "kept then");
    assert.equal((await s.held("held")).length, 1, "nothing more held");
    // Undoing the undo clears it again, and that applies too.
    await s.ok(s.call("history.undo", { change: undo.change! }));
    assert.equal((await s.read.get(["a"]))[0]!.fields.old, undefined);

    // An undo inside another action's change is checked whole: that action may write what doesn't fit.
    const again = await s.ok(s.write(["+", "a", "note", "n"]));
    const mixed = await s.refused(s.call("probe.undo_and_write", { change: again.change!, facts: [["+", "a", "colour", "red"]] } as unknown as Json));
    assert.equal(mixed.code, "schema.quarantined");
    assert.equal((await s.read.get(["a"]))[0]!.fields.note, "n", "nothing of it applied");
    // With facts that fit, it applies.
    await s.ok(s.call("probe.undo_and_write", { change: again.change!, facts: [["+", "a", "due", "2026-12-01"]] } as unknown as Json));
    assert.deepEqual([(await s.read.get(["a"]))[0]!.fields.note, (await s.read.get(["a"]))[0]!.fields.due], [undefined, "2026-12-01"]);
  } finally {
    await s.stop();
  }
});

test("a kind of link held acyclic refuses a set that would close a loop, wherever the loop runs", async () => {
  const s = await setup();
  try {
    await s.ok(s.write(...task("a"), ...task("b"), ...task("c"), ...link("ab", "a", "b"), ...link("bc", "b", "c")));
    // Not held: a loop is just links.
    await s.ok(s.write(...link("ca0", "c", "a")));
    await s.ok(s.write(["-", "ca0", "type", "depends_on"], ["-", "ca0", "from", "c"], ["-", "ca0", "to", "a"]));
    acyclic.add("depends_on");
    const problems = async (facts: Fact[]) => ((await s.refused(s.write(...facts))).detail as { problems: { code: string; message: string }[] }).problems;

    // Through the graph: c → a closes a → b → c.
    const p = await problems(link("ca", "c", "a"));
    assert.equal(p[0]!.code, "schema.cycle");
    assert.match(p[0]!.message, /c → a → b → c/);
    // Onto itself, and through two links of one set.
    assert.equal((await problems(link("aa", "a", "a")))[0]!.code, "schema.cycle");
    assert.equal((await problems([...task("d"), ...link("cd", "c", "d"), ...link("da", "d", "a")]))[0]!.code, "schema.cycle");
    // Moving a link's end so it closes a loop.
    assert.equal((await problems([["-", "bc", "to", "c"], ["+", "bc", "to", "a"]]))[0]!.code, "schema.cycle");

    // What doesn't close a loop applies: a diamond, and a link whose loop the same set breaks.
    await s.ok(s.write(...task("d"), ...link("ad", "a", "d"), ...link("dc", "d", "c")));
    await s.ok(s.write(["-", "bc", "type", "depends_on"], ["-", "bc", "from", "b"], ["-", "bc", "to", "c"], ...link("cb", "c", "b")));
    // Another kind of link is not held.
    defined.set("about", { name: "about", plugin: "types" });
    await s.ok(s.write(...link("x", "c", "a", "about")));
  } finally {
    await s.stop();
  }
});

test("past its limit the walk stops, and the set is refused as unchecked", async () => {
  const { cycles } = await import("../plugins/schema/cycle.ts");
  const chain = async (id: string) => (id.length < 30 ? [{ id: `l${id}`, from: id, to: `${id}n` }] : []);
  const after = new Map([["new", { type: "depends_on", from: "z", to: "a" }]]);
  const p = await cycles(after, new Set(["depends_on"]), chain, 5);
  assert.equal(p[0]!.code, "schema.cycle_unchecked");
  assert.deepEqual(await cycles(after, new Set(["depends_on"]), chain), []);
  assert.deepEqual(await cycles(after, new Set(), chain), []);
});

test("the quarantine is in the map's database: a held set comes back after a restart, and settles once when two servers act on it", async () => {
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { Quarantine } = await import("../plugins/schema/quarantine.ts");
  const dir = mkdtempSync(join(tmpdir(), "schema-"));
  try {
    const where = { dir: join(dir, "postgres") };
    const first = await Quarantine.open(where);
    const held = await first.hold({ header: { action: "t", reason: "test", actor: { id: "person:me", kind: "person" } }, facts: [["+", "x", "type", "bug"], ["+", "y", "type", "bug"]] } as never, []);
    await first.close();
    const one = await Quarantine.open(where);
    assert.equal((await one.get(held.id))?.state, "held");
    const rows = await one.sql.query<{ item: string; items: string[] }>(`SELECT item, items FROM ${one.sql.t("quarantine")}`);
    assert.deepEqual(rows, [{ item: "x", items: ["x", "y"] }]);
    const [a, b] = await Promise.all([one.dropped(held.id, "not wanted", "person:me"), one.released(held.id, "c9")]);
    assert.equal(Number(a) + Number(b), 1);
    await one.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the old SQLite key is refused with words, not run on an empty quarantine", async () => {
  await assert.rejects(async () => schema.apply({} as never, { db: "schema.sqlite" } as never), /config\.db was the SQLite file/);
});

test("an old quarantine moves in from SQLite: sets keep their numbers, the next is numbered after, and the records come too", async () => {
  const { openStore } = await import("../runtime/sqlite.ts");
  const { openStore: openPg } = await import("../runtime/store.ts");
  const { fromSqlite } = await import("../plugins/schema/move.ts");
  const { Quarantine } = await import("../plugins/schema/quarantine.ts");
  const old = openStore(":memory:");
  old.exec(`CREATE TABLE quarantine (n INTEGER PRIMARY KEY AUTOINCREMENT, state TEXT NOT NULL, body TEXT NOT NULL);
    CREATE TABLE record (type TEXT PRIMARY KEY, made INTEGER NOT NULL DEFAULT 0, misses INTEGER NOT NULL DEFAULT 0, last_made TEXT, last_miss TEXT);
    CREATE TABLE known (type TEXT PRIMARY KEY, plugin TEXT NOT NULL, base TEXT, at TEXT NOT NULL);`);
  const body = (state: string) => JSON.stringify({ at: "2026-12-01T09:00:00Z", state, change: { header: {}, facts: [["+", "x", "type", "bug"]] }, problems: [] });
  old.prepare("INSERT INTO quarantine (n, state, body) VALUES (?, ?, ?)").run(4, "dropped", body("dropped"));
  old.prepare("INSERT INTO quarantine (n, state, body) VALUES (?, ?, ?)").run(7, "held", body("held"));
  old.prepare("INSERT INTO record (type, made, misses) VALUES ('bug', 3, 1)").run();
  old.prepare("INSERT INTO known (type, plugin, base, at) VALUES ('bug', 'work', 'work', '2026-12-01T09:00:00Z')").run();
  const sql = await openPg("schema");
  try {
    await fromSqlite(old, sql);
    const q = await Quarantine.open(sql);
    assert.deepEqual((await q.list(undefined)).items.map((h) => [h.id, h.state]), [["q7", "held"], ["q4", "dropped"]]);
    assert.equal((await q.hold({ header: {}, facts: [] } as never, [])).id, "q8");
    assert.deepEqual((await q.record()).map((r) => [r.type, r.made, r.misses]), [["bug", 3, 1]]);
    assert.deepEqual((await q.known()).map((k) => k.plugin), ["work"]);
    await assert.rejects(fromSqlite(old, sql), /already holds sets/);
  } finally {
    old.close();
    await sql.close();
  }
});
