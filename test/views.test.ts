import assert from "node:assert/strict";
import { test } from "node:test";
import type { ActionInvoke } from "../spec/action.ts";
import type { GraphRead } from "../spec/graph.ts";
import type { HereDeclare, HereRead, HereSet } from "../spec/here.ts";
import type { SlotArrange, SlotFill, SlotRead } from "../spec/slot.ts";
import { Runtime, type Plugin } from "../runtime/core.ts";
import { Loader } from "../runtime/loader.ts";
import { unloadAfter } from "./unload.ts";
import action from "../plugins/action/index.ts";
import graph from "../plugins/graph/index.ts";
import types from "../plugins/types/index.ts";
import record from "../plugins/record/index.ts";
import items from "../plugins/items/index.ts";
import here from "../plugins/here/index.ts";
import renderer from "../plugins/renderer/index.ts";
import views from "../plugins/views/index.ts";
import { SHOWN, shower } from "../plugins/views/apply.ts";
import { byHash, byUrl, firstView, groups, hashStep, plainName, search, sections, sources, views as list, type Kind, type Row } from "../plugins/views/pick.ts";

const KINDS: Kind[] = [
  { plugin: "harness", name: "view", title: "Context interface" },
  { plugin: "map", name: "map", title: "Map" },
  { plugin: "views", name: "home", title: "Home" },
  { plugin: "docs", name: "view", title: "Plugins" },
  { plugin: "two", name: "a", title: "A" },
  { plugin: "two", name: "b", title: "B" },
];
const view = (id: string, fields: Record<string, unknown>): Row => ({ id, type: "view", fields: { title: id, ...fields } as any });
const hubs: Record<string, { id: string; title: string }> = { i_b: { id: "i_hub", title: "Release" } };
const none = () => undefined;

test("each kind of center fill is a view; a plugin with two is named plugin/name; home is the configured kind, first", () => {
  const all = list(KINDS, [], none, { home: "map", pinned: ["views"] });
  assert.deepEqual(
    all.map((v) => v.id),
    ["map", "views", "two/a", "two/b", "harness", "docs"], "home, the pinned, then by title",
  );
  assert.equal(all[0]!.home, true);
  assert.equal(all[0]!.center, "map/map");
});

test("a view item holds its center, settings and arrange; one whose center isn't loaded is left out", () => {
  const all = list(KINDS, [view("i_a", { center: "map/map", here: { "find.query": "in:i_hub" }, arrange: { "item/page": "left" } }), view("i_x", { center: "gone/x" })], none);
  const a = all.find((v) => v.id === "i_a")!;
  assert.deepEqual(a.here, { "find.query": "in:i_hub" });
  assert.deepEqual(a.arrange, { "item/page": "left" });
  assert.equal(a.kind, false);
  assert.ok(!all.some((v) => v.id === "i_x"));
});

test("the newest item tagged home is home, over the kind; pinned items come next", () => {
  const all = list(KINDS, [view("i_1", { center: "map/map", tags: "home" }), view("i_2", { center: "views/home", tags: "home pinned" }), view("i_3", { center: "map/map", tags: "pinned" })], none, { home: "map" });
  assert.equal(all[0]!.id, "i_2");
  assert.equal(all.filter((v) => v.home).length, 1, "one home");
  assert.deepEqual(all.slice(0, 2).map((v) => v.id), ["i_2", "i_3"]);
});

test("sections by part_of, search over titles and sections", () => {
  const all = list(KINDS, [view("i_b", { center: "map/map", title: "Wave 1" }), view("i_c", { center: "map/map", title: "Loose" })], (id) => hubs[id]);
  const s = sections(all);
  assert.equal(s[0]!.title, "", "home, kinds and loose views first");
  assert.ok(s[0]!.views.some((v) => v.id === "i_c"));
  assert.deepEqual(s.find((x) => x.title === "Release")!.views.map((v) => v.id), ["i_b"]);
  assert.deepEqual(search(all, "release").map((v) => v.id), ["i_b"]);
  assert.deepEqual(search(all, "hom").map((v) => v.id), ["views"]);
});

test("a hash names a view by id, or a kind by its center fill", () => {
  const all = list(KINDS, [view("i_b", { center: "map/map" })], none);
  assert.equal(byHash(all, "#i_b")!.id, "i_b");
  assert.equal(byHash(all, "#map/map")!.id, "map");
  assert.equal(byHash(all, "#two/b")!.id, "two/b");
  assert.equal(byHash(all, ""), undefined);
});

test("each view chosen is a history entry, so Back and Forward step through them; home on its own clears the hash in place", () => {
  assert.equal(hashStep("", "harness", true, false), "push", "a view chosen from home");
  assert.equal(hashStep("#map", "harness", true, false), "push", "from another view");
  assert.equal(hashStep("#harness", "harness", true, false), undefined, "already named: Back or Forward brought it, or a reload");
  assert.equal(hashStep("#harness", "home", false, false), "clear", "home on its own: no entry");
  assert.equal(hashStep("#harness", "home", false, true), undefined, "home standing in keeps the hash");
  assert.equal(hashStep("", "home", false, false), undefined);
});

test("Back or Forward shows the view the hash names, and home for a bare URL", () => {
  const all = list(KINDS, [], none, { home: "map" });
  assert.equal(byUrl(all, "#harness")!.id, "harness");
  assert.equal(byUrl(all, "")!.id, "map");
  assert.equal(byUrl(all, "#")!.id, "map");
  assert.equal(byUrl(all, "#gone"), undefined, "a view not there yet: nothing changes");
});

test("the page opens on the hash's view once it is there; home stands in late and holds the hash, never drops it", () => {
  const all = list(KINDS, [], none);
  const without = all.filter((v) => v.id !== "harness");
  const at = { ready: true, waited: false };
  // Its plugin has loaded: open it.
  assert.deepEqual(firstView(all, "#harness", at), { pick: all.find((v) => v.id === "harness"), chosen: true });
  // Its plugin hasn't loaded yet, though home has and the map is read: wait for it.
  assert.equal(firstView(without, "#harness", at), undefined);
  // Still not there after the wait: home stands in, and the hash's view is held to come back to.
  const late = firstView(without, "#harness", { ready: true, waited: true })!;
  assert.equal(late.pick.id, "views");
  assert.equal(late.chosen, false);
  assert.equal(late.held, "harness");
  // No hash: home, once home itself is there.
  assert.equal(firstView(all.filter((v) => v.id !== "views"), "", at), undefined);
  assert.deepEqual(firstView(all, "", at), { pick: all.find((v) => v.home), chosen: false });
});

const filler: Plugin = {
  id: "item",
  inject: ["slot.fill", "here.declare"],
  apply(ctx) {
    const fill = ctx.get<SlotFill>("slot.fill");
    fill.fill({ slot: "right", name: "page", view: () => null });
    fill.fill({ slot: "center", name: "map", view: () => null });
    ctx.get<HereDeclare>("here.declare").declare({ key: "item.q", scope: "page" });
  },
};

test("showing a view sets here.view and its settings, lays its arrange; the next takes both back", async () => {
  const rt = new Runtime();
  rt.root.plugin(here);
  rt.root.plugin(renderer);
  rt.root.plugin(filler);
  await rt.settle();
  const read = rt.root.get<SlotRead>("slot.read");
  const h = rt.root.get<HereRead>("here.read");
  const set = rt.root.get<HereSet>("here.set");
  const declared: string[] = []; // the views plugin declares views.view; here nobody does
  const s = shower(h, set, rt.root.get<SlotArrange>("slot.arrange"), (e) => declared.push(String(e)));
  const [a] = list([{ plugin: "item", name: "map" }], [view("i_a", { center: "item/map", here: { "item.q": "in:x" }, arrange: { "item/page": "left" } })], none).filter((v) => v.id === "i_a");
  s.show(a!);
  assert.equal(h.get("here.view"), "item/map");
  assert.equal(h.get("item.q"), "in:x");
  assert.deepEqual(read.fills("left").map((f) => f.name), ["page"]);
  assert.deepEqual(read.fills("right"), []);
  const [kind] = list([{ plugin: "item", name: "map" }], [], none);
  s.show(kind!);
  assert.equal(h.get("item.q"), undefined, "its settings cleared");
  assert.deepEqual(read.fills("right").map((f) => f.name), ["page"], "its arrange taken back");
  assert.ok(declared.some((e) => e.includes(SHOWN)), "views.view isn't declared here: reported, not thrown");
});

test("the flavour view: an agent makes a view with items.create", async () => {
  const rt = new Runtime();
  const modules: Record<string, Plugin> = { graph, action, types, record, items, views };
  const loader = unloadAfter(new Loader(rt, { base: "mem:/", import: async (url) => ({ default: modules[url.slice(5, -3)] }) }));
  await loader.apply(Object.keys(modules).map((id) => ({ id, plugin: `${id}.ts` })));
  const invoke = rt.root.get<ActionInvoke>("action.invoke");
  const out: any = await invoke.invoke({
    action: "items.create",
    input: { type: "view", title: "Wave 1", fields: { center: "map/map", here: { "find.query": "in:i_x" }, tags: "pinned" } },
    authority: { of: "agent", basis: "a test" },
    reason: "a view for the wave",
  } as any);
  const g = rt.root.get<GraphRead>("graph.read");
  const page = await g.of("view", { limit: 5 });
  assert.equal(page.items.length, 1, JSON.stringify(out));
  assert.equal(page.items[0]!.fields.center, "map/map");
});

test("views: a picked view fades through the page's ground: cover in, the view changes and lays out, cover out; with none, or switch_ms 0, at once", async () => {
  const { faded } = await import("../plugins/views/fade.ts");
  const seen: string[] = [];
  const cover = { show: (ms: number) => seen.push(`show ${ms}`), hide: (ms: number) => seen.push(`hide ${ms}`), done: () => seen.push("done") };
  const wait = async (ms: number) => void seen.push(`wait ${ms}`);
  assert.equal(faded(() => seen.push("now"), {}, undefined, wait), false);
  assert.equal(faded(() => seen.push("off"), { switch_ms: 0 }, cover, wait), false);
  assert.deepEqual(seen.splice(0), ["now", "done", "off"], "no fade: the cover goes, the view changes at once");
  assert.equal(faded(() => seen.push("view"), { switch_ms: 400, switch_wait_ms: 120 }, cover, wait), true);
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(seen, ["show 200", "wait 200", "view", "wait 120", "hide 200", "wait 200", "done"], "never the old view and the new drawn together");
});

// Where views came from: built in, or added by a plugin (a folder's page entry, or a box), and which.
const TREE = [
  { id: "map", plugin: "plugins/map/view.ts" },
  {
    id: "extra",
    children: [
      { id: "notes", plugin: "/ext/field-notes/index.ts" },
      { id: "box-job-search", plugin: "plugins/box/host.ts", config: { plugin: "job-search", repo: "acme/job-search", boxes: [{ name: "jobs", slot: "center", src: "box/jobs.html" }] } },
      { id: "box-probe", plugin: "plugins/box/host.ts", config: { plugin: "probe", boxes: [{ name: "probe", slot: "center", src: "box/probe.html" }] } },
    ],
  },
];
const STATUS = [
  { id: "map", plugin: "map" },
  { id: "notes", plugin: "field-notes" },
  { id: "box-job-search", plugin: "box" },
  { id: "box-probe", plugin: "box" },
];
const ADDED: Kind[] = [
  { plugin: "map", name: "map", title: "Map" },
  { plugin: "views", name: "home", title: "Home" },
  { plugin: "field-notes", name: "notes", title: "Field notes" },
  { plugin: "field-notes", name: "sketches", title: "Sketches" },
  { plugin: "box", name: "jobs", title: "Job search" },
  { plugin: "box", name: "probe", title: "Probe" },
];

test("sources: a folder's plugin is that folder's, a box is its plugin's with the repo given, the rest built in", () => {
  const from = sources(TREE, STATUS);
  assert.equal(from({ plugin: "map", name: "map" }), undefined);
  assert.equal(from({ plugin: "home", name: "home" }), undefined, "not in the tree as a folder's: built in");
  assert.deepEqual(from({ plugin: "field-notes", name: "sketches" }), { name: "field-notes" });
  assert.deepEqual(from({ plugin: "box", name: "jobs" }), { name: "job-search", repo: "acme/job-search" });
  assert.deepEqual(from({ plugin: "box", name: "probe" }), { name: "probe" }, "a box host with no repo");
  assert.equal(from({ plugin: "box", name: "other" }), undefined, "a box no host names");
  // A box that declares `wasm` (spec/box.md, edition 25): its view says it runs WebAssembly.
  const typst = sources([{ id: "box-typst", plugin: "plugins/box/host.ts", config: { plugin: "typst", boxes: [{ name: "doc", slot: "center", src: "box/doc.html", wasm: true }, { name: "list", slot: "center", src: "box/list.html" }] } }], [{ id: "box-typst", plugin: "box" }]);
  assert.deepEqual(typst({ plugin: "box", name: "doc" }), { name: "typst", wasm: true });
  // One that declares `download` (edition 27): its view says it can save files.
  const pdf = sources([{ id: "box-pdf", plugin: "plugins/box/host.ts", config: { plugin: "pdf", boxes: [{ name: "doc", slot: "center", src: "box/doc.html", wasm: true, download: true }] } }], [{ id: "box-pdf", plugin: "box" }]);
  assert.deepEqual(pdf({ plugin: "box", name: "doc" }), { name: "pdf", wasm: true, download: true });
  assert.deepEqual(typst({ plugin: "box", name: "list" }), { name: "typst" });
});

test("groups: built in first, then one group per plugin that added views, each named in words", () => {
  const all = list(ADDED, [view("i_v", { center: "box/jobs" })], () => undefined, { home: "map" }, sources(TREE, STATUS));
  const g = groups(all);
  assert.deepEqual(
    g.map((x) => [x.title, x.from?.repo, x.views.map((v) => v.title)]),
    [
      ["Built in", undefined, ["Map", "Home"]],
      ["Field notes", undefined, ["Field notes", "Sketches"]],
      ["Job search", "acme/job-search", ["i_v", "Job search"]],
      ["Probe", undefined, ["Probe"]],
    ],
  );
  assert.deepEqual(all.find((v) => v.id === "i_v")!.from, { name: "job-search", repo: "acme/job-search" }, "a saved view is its center fill's");
  assert.equal(plainName("job-search"), "Job search");
  assert.equal(plainName("field_notes.v2"), "Field notes v2");
});

test("groups: home's group leads, even when a plugin added home", () => {
  const all = list(ADDED, [], () => undefined, { home: "box/probe" }, sources(TREE, STATUS));
  assert.deepEqual(groups(all).map((g) => g.title), ["Probe", "Built in", "Field notes", "Job search"]);
});

test("search finds an added view by its plugin's name or repo", () => {
  const all = list(ADDED, [], () => undefined, { home: "map" }, sources(TREE, STATUS));
  assert.deepEqual(search(all, "acme").map((v) => v.title), ["Job search"]);
  assert.deepEqual(search(all, "field notes").map((v) => v.title), ["Field notes", "Sketches"]);
});

test("Home's cards: a view's summary is the views.card fill its own plugin made, under its center's name", async () => {
  const { cardFor } = await import("../plugins/views/pick.ts");
  const fills = [
    { plugin: "books-view", name: "books" },
    { plugin: "other", name: "business" },
  ];
  assert.equal(cardFor({ center: "books-view/books" }, fills), fills[0]);
  assert.equal(cardFor({ center: "books-dashboard/business" }, fills), undefined, "another plugin can't speak for it");
  assert.equal(cardFor({ center: "plants/plants" }, []), undefined, "none: the card shows the plugin's about");
});
