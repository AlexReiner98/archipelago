import assert from "node:assert/strict";
import { test } from "node:test";
import type { Id } from "../spec/common.ts";
import type { HereRead, HereSet } from "../spec/here.ts";
import type { FillDef, SlotFill } from "../spec/slot.ts";
import type { TypeInfo } from "../spec/types.ts";
import { COMMON } from "../spec/types.ts";
import { Runtime, type Plugin } from "../runtime/core.ts";
import { Loader } from "../runtime/loader.ts";
import here from "../plugins/here/index.ts";
import find from "../plugins/find/index.ts";
import { parse, run, type Row, type Wire } from "../plugins/find/query.ts";

const base = (name: string, open: string[], closed: string[]): TypeInfo => ({ name, base: name, statuses: { open, closed }, fields: COMMON, trial: false, plugin: name });
const TYPES = new Map([
  ["work", base("work", ["todo", "doing"], ["done", "dropped"])],
  ["question", base("question", ["open"], ["decided", "dropped"])],
  ["bug", { ...base("work", ["todo", "doing"], ["done", "dropped"]), name: "bug" }],
]);
const ITEMS: [string, string, string, string][] = [
  ["hub", "work", "Track 3", "doing"],
  ["a", "work", "Base types", "done"],
  ["b", "work", "Map UI", "doing"],
  ["c", "bug", "Canvas fit is off", "todo"],
  ["q", "question", "Where is the map's edge?", "decided"],
];
const LINKS: [string, string, string][] = [
  ["part_of", "a", "hub"],
  ["part_of", "b", "hub"],
  ["depends_on", "b", "q"],
];
const IX = {
  items: new Map<string, Row>(ITEMS.map(([id, type, title, status]) => [id, { id, type, fields: { title, status } }])),
  links: new Map<string, Wire>(LINKS.map(([type, from, to], i) => [`l${i}`, { id: `l${i}`, type, from, to, fields: {} }])),
  type: (n: string) => TYPES.get(n),
};

/** The find plugin in a runtime, with the graph and slots as stubs. */
/** What the stub graph holds beyond ITEMS (read by get), and the watcher find set, to hand it a change. */
const WHOLE = new Map<string, { id: string; type: string; fields: Record<string, unknown> }>();
let watcher: ((c: { facts: [string, string, string, unknown][] }) => void) | undefined;

async function boot() {
  /** The graph watches open now, and find's watches of the types: each its effect, as the bridge makes them. */
  const watching = new Set<object>();
  const typesOn = new Set<() => void>();
  /** What each read of the graph waits for, by the read's name. */
  const wait: { now?: Promise<void>; of?: Promise<void> } = {};
  const g = globalThis as Record<string, unknown>;
  g.document ??= { createElement: () => ({ remove() {} }), head: { append() {} } };
  const fills: FillDef<unknown>[] = [];
  const all = { types: [...TYPES.values()], links: [{ name: "part_of", plugin: "x" }, { name: "depends_on", plugin: "x" }] };
  const host: Plugin = {
    id: "host",
    apply(ctx) {
      const of = async (type: string) => {
        await wait.of;
        return {
          items: [
            ...ITEMS.filter((i) => i[1] === type).map(([id, , title, status]) => ({ id, type, fields: { title, status } })),
            ...LINKS.map(([t, from, to], i) => ({ id: `l${i}`, type: t, fields: { from, to } })).filter((l) => l.type === type),
          ],
        };
      };
      const now = async () => {
        await wait.now;
        return "0";
      };
      ctx.provide("graph.read", () => ({ of, now, get: async (ids: string[]) => ids.map((id) => WHOLE.get(id) ?? null) }) as any);
      ctx.provide("graph.watch", (_c, from) => ({
        watch: (_f: unknown, on: typeof watcher) =>
          from.effect(() => {
            const w = {};
            watcher = on;
            watching.add(w);
            return () => watching.delete(w);
          }),
      }));
      ctx.provide("types.read", (_c, from) => ({
        all: () => all,
        get: () => undefined,
        watch: (on: () => void) =>
          from.effect(() => {
            typesOn.add(on);
            return () => typesOn.delete(on);
          }),
      }));
      ctx.provide("types.mark", () => ({ marks: () => ({ work: "square" }), mark: () => () => {}, watch: () => () => {} }));
      ctx.provide<SlotFill>("slot.fill", () => ({ fill: (def) => (fills.push(def as FillDef<unknown>), () => {}) }));
    },
  };
  const rt = new Runtime();
  rt.onError = (_f, e) => {
    throw e;
  };
  const modules: Record<string, Plugin> = { host, here, find };
  const loader = new Loader(rt, { base: "mem:/", import: async (url) => ({ default: modules[url.slice(5)]! }) });
  await loader.apply(["host", "here", "find"].map((id) => ({ id, plugin: id })));
  for (let i = 0; i < 20 && !rt.root.get<unknown>("find.index"); i++) await new Promise((r) => setTimeout(r, 5));
  return { fiber: loader.fiber("find")!, all, watching, typesOn, wait, index: rt.root.get<{ item(id: string): { fields: Record<string, unknown> } | undefined }>("find.index"), read: rt.root.get<HereRead>("here.read"), set: rt.root.get<HereSet>("here.set"), fills };
}

test("an item find didn't hold, given a type it shows, is read whole: a moved node keeps its title", async () => {
  const { index } = await boot();
  WHOLE.set("n1", { id: "n1", type: "work", fields: { title: "Moved rule", status: "todo", note: "Its words" } });
  watcher!({ facts: [["-", "n1", "type", "node"], ["+", "n1", "type", "work"], ["+", "n1", "status", "todo"]] });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(index.item("n1")?.fields.title, "Moved rule");
});

test("a share, membership or lending given or taken away makes the page read its copy again: it now sees what the map gives it", async () => {
  const { index } = await boot();
  assert.equal(index.item("s1"), undefined);
  ITEMS.push(["s1", "work", "Shared with me", "todo"]);
  try {
    watcher!({ facts: [["+", "l9", "type", "shared_with"], ["+", "l9", "from", "s1"], ["+", "l9", "to", "person:pat"]] });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(index.item("s1")?.fields.title, "Shared with me", "read again, the item now seen is in the copy");
  } finally {
    ITEMS.pop();
  }
});

test("an item taken out of a whole is dropped when the map no longer gives it, and kept when it does", async () => {
  const { index } = await boot();
  WHOLE.set("b", { id: "b", type: "work", fields: { title: "Map UI", status: "doing" } });
  assert.ok(index.item("a") && index.item("b"));
  watcher!({ facts: [["-", "l0", "type", "part_of"], ["-", "l0", "from", "a"], ["-", "l0", "to", "hub"], ["-", "l1", "type", "part_of"], ["-", "l1", "from", "b"], ["-", "l1", "to", "hub"]] });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(index.item("a"), undefined, "a left the reader's sight with its whole");
  assert.equal(index.item("b")?.fields.title, "Map UI", "b is still seen");
  WHOLE.delete("b");
});

test("near: and in: take an item's title as well as its id (underscores for spaces, any case)", async () => {
  const { itemRef, run } = await import("../plugins/find/query.ts");
  const items = new Map([
    ["i_f", { id: "i_f", type: "context_filter", fields: { title: "Frontend" } }],
    ["i_r", { id: "i_r", type: "record", fields: { title: "Semantic HTML" } }],
    ["i_x", { id: "i_x", type: "record", fields: { title: "Elsewhere" } }],
  ]);
  const links = new Map([["l1", { id: "l1", type: "in_context_filter", from: "i_r", to: "i_f", fields: { at: ["file:*.html"] } }]]);
  const index = { items, links, type: () => undefined, linksOf: () => [], marks: () => ({}), closed: () => false } as never;
  assert.equal(itemRef(index, "i_f"), "i_f");
  assert.equal(itemRef(index, "frontend"), "i_f");
  assert.equal(itemRef(index, "Semantic_HTML"), "i_r");
  assert.equal(itemRef(index, "nothing"), "nothing", "unknown stays as given: it finds nothing");
  assert.deepEqual(run(index, "near:Frontend").items.map((r) => r.id).sort(), ["i_f", "i_r"]);
});

/** A plan with a hub, its parts, what they depend on, and one item apart. */
function queryIndex(items: [string, string, string, string][], links: [string, string, string][]) {
  return {
    items: new Map<string, Row>(items.map(([id, type, title, status]) => [id, { id, type, fields: { title, status } }])),
    links: new Map<string, Wire>(links.map(([type, from, to], i) => [`l${i}`, { id: `l${i}`, type, from, to, fields: {} }])),
    type: (n: string) => TYPES.get(n),
  };
}

const QIX = queryIndex(
  [
    ["hub", "work", "Track 3", "doing"],
    ["a", "work", "Base types", "done"],
    ["b", "work", "Map UI", "doing"],
    ["c", "bug", "Canvas fit is off", "todo"],
    ["q", "question", "Where is the edge?", "decided"],
    ["x", "work", "Something else", "todo"],
  ],
  [
    ["part_of", "a", "hub"],
    ["part_of", "b", "hub"],
    ["part_of", "c", "b"],
    ["depends_on", "b", "a"],
    ["depends_on", "b", "q"],
  ],
);

test("find parses a line into words and terms; empty is is:open", () => {
  assert.deepEqual(parse(""), { words: [], is: "open" });
  assert.deepEqual(parse("Map  ui type:work in:hub"), { words: ["map", "ui"], type: "work", in: "hub" });
  assert.deepEqual(parse("is:closed status:done"), { words: [], is: "closed", status: "done" });
});

test("find runs a query: words, sides, a type or its base, in: at any depth, near:", () => {
  const ids = (q: string) => run(QIX, q).items.map((r) => r.id);
  assert.deepEqual(ids(""), ["hub", "b", "c", "x"]);
  assert.deepEqual(ids("is:closed"), ["a", "q"]);
  assert.deepEqual(ids("map"), ["b"]);
  assert.deepEqual(ids("type:work is:open"), ["hub", "b", "c", "x"], "a flavour matches its base");
  assert.deepEqual(ids("type:bug"), ["c"]);
  assert.deepEqual(ids("in:hub").sort(), ["a", "b", "c", "hub"]);
  assert.deepEqual(ids("near:b").sort(), ["a", "b", "c", "hub", "q"]);
  assert.deepEqual(ids("id:q"), ["q"]);
  const r = run(QIX, "in:hub");
  assert.equal(r.links.length, 4, "only the links among the items drawn");
  const capped = run(QIX, "is:open", 2);
  assert.equal(capped.items.length, 2);
  assert.equal(capped.more, 2);
});

test("as_of:<date> keeps records true in the world then: as_of on or before it, valid_to absent or after", async () => {
  const { RECORD } = await import("../plugins/record/index.ts");
  assert.equal(RECORD.fields.valid_to?.kind, "date", "the record base has valid_to beside as_of");
  const at = (id: string, title: string, as_of?: string, valid_to?: string): Row => ({
    id,
    type: "record",
    fields: { title, status: "current", ...(as_of ? { as_of } : {}), ...(valid_to ? { valid_to } : {}) },
  });
  const rows = [
    at("old", "Pat works at Acme", "2019-03-01", "2021-01-15"),
    at("now", "Pat works at Globex", "2021-02-01"),
    at("past", "Pat studies", "2015-09-01", "2019-03-01"),
    at("none", "Pat likes tea"),
  ];
  const index = { items: new Map(rows.map((r) => [r.id, r])), links: new Map<string, Wire>(), type: () => undefined };
  const ids = (q: string) => run(index, q).items.map((r) => r.id);
  assert.deepEqual(parse("as_of:2021-06-01 pat"), { words: ["pat"], as_of: "2021-06-01" });
  assert.deepEqual(parse("as_of:2021-06-01"), { words: [], as_of: "2021-06-01" }, "a term of its own: not is:open");
  assert.deepEqual(ids("as_of:2020-06-01"), ["old"]);
  assert.deepEqual(ids("as_of:2021-06-01"), ["now"]);
  assert.deepEqual(ids("as_of:2019-03-01"), ["old"], "valid_to is the first day it is no longer so");
  assert.deepEqual(ids("as_of:2021-01-15 works"), [], "between jobs, neither");
  assert.ok(!ids("as_of:2030-01-01").includes("none"), "no as_of fails the term");
  assert.deepEqual(run(index, "as_of:2010-01-01").empty_by, "as_of:2010-01-01", "the term that left nothing is named");
  assert.deepEqual(ids("as_of:someday"), [], "not a date: nothing");
});

for (const read of ["now", "of"] as const) {
  // A read that fails here is a rejection nothing handles, which fails the test.
  const begin = async () => {
    const b = await boot();
    let release!: () => void;
    b.wait[read] = new Promise<void>((ok) => (release = ok));
    for (const on of [...b.typesOn]) on();
    await new Promise((r) => setTimeout(r, 5));
    delete b.wait[read];
    return { ...b, release };
  };

  test(`find unloaded while it reads the map again (graph.${read}) watches nothing after, and nothing fails`, async () => {
    const { fiber, watching, release } = await begin();
    assert.equal(watching.size, 1);
    await fiber.setDisabled(true);
    release();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(watching.size, 0);
  });

  test(`find reloaded while it reads the map again (graph.${read}) has only the new load's watch`, async () => {
    const { fiber, watching, release } = await begin();
    await fiber.update({});
    const now = [...watching];
    assert.equal(now.length, 1);
    release();
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(watching.size === 1 && watching.has(now[0]!), `one watch, the new load's: ${watching.size}`);
  });
}

test("types that change several times at once leave find one watch", async () => {
  const { watching, typesOn } = await boot();
  for (let round = 0; round < 3; round++) {
    for (let i = 0; i < 5; i++) for (const on of [...typesOn]) on();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(watching.size, 1);
  }
});

test("types that change while find reads the map are in its copy once it is done", async () => {
  const { all, wait, typesOn, watching, index } = await boot();
  const types = all.types;
  let release!: () => void;
  wait.of = new Promise<void>((ok) => (release = ok));
  all.types = types.filter((t) => t.name !== "question");
  for (const on of [...typesOn]) on();
  await new Promise((r) => setTimeout(r, 5));
  delete wait.of;
  all.types = types;
  for (const on of [...typesOn]) on();
  await new Promise((r) => setTimeout(r, 5));
  release();
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(index.item("q"), "the earlier read's types didn't replace the later ones");
  assert.equal(watching.size, 1);
});
