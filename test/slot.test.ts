import assert from "node:assert/strict";
import { test } from "node:test";
import type { HereSet } from "../spec/here.ts";
import type { SlotArrange, SlotDeclare, SlotFill, SlotRead } from "../spec/slot.ts";
import { REGIONS } from "../spec/slot.ts";
import { Runtime, type Plugin } from "../runtime/core.ts";
import here from "../plugins/here/index.ts";
import renderer from "../plugins/renderer/index.ts";

const View = () => null;
const filler = (id: string, fills: { slot: string; name: string; when?: Record<string, any> }[]): Plugin => ({
  id,
  inject: ["slot.fill"],
  apply(ctx) {
    for (const f of fills) ctx.get<SlotFill>("slot.fill").fill({ ...f, view: View });
  },
});
const names = (read: SlotRead, slot: string) => read.fills(slot).map((f) => `${f.plugin}/${f.name}`);

async function page(arrange?: Record<string, string>) {
  const rt = new Runtime();
  rt.root.plugin(here);
  rt.root.plugin(renderer, { arrange });
  rt.root.plugin(filler("a", [{ slot: "left", name: "tree", when: { "here.view": "a/run" } }, { slot: "center", name: "run" }, { slot: "right", name: "page", when: { "here.item": true } }]));
  rt.root.plugin(filler("b", [{ slot: "left", name: "today" }, { slot: "center", name: "map" }]));
  await rt.settle();
  return { rt, read: rt.root.get<SlotRead>("slot.read"), set: rt.root.get<HereSet>("here.set") };
}

test("the six regions are there from the start, and no plugin may declare one", async () => {
  const { rt, read } = await page();
  for (const r of REGIONS) assert.ok(read.slots().some((s) => s.name === r && s.merge === "many"), r);
  assert.throws(() => rt.root.get<SlotDeclare>("slot.declare").declare({ name: "left", merge: "many" }));
});

test("a fill with when shows only while here matches", async () => {
  const { read, set } = await page();
  assert.deepEqual(names(read, "left"), ["b/today"]);
  assert.deepEqual(names(read, "right"), []);
  let heard = 0;
  read.watch("left", () => heard++);
  set.set("here.view", "a/run");
  assert.deepEqual(names(read, "left"), ["a/tree", "b/today"], "in config order");
  assert.ok(heard > 0, "the region heard the change");
  set.set("here.item", "i_1");
  assert.deepEqual(names(read, "right"), ["a/page"]);
});

test("arrange moves a fill to another region, or hides it", async () => {
  const { read } = await page({ "b/today": "right", "a/run": "off" });
  assert.deepEqual(names(read, "left"), []);
  assert.deepEqual(names(read, "right"), ["b/today"]);
  assert.deepEqual(names(read, "center"), ["b/map"]);
});

test("slot.arrange lays an arrange over config while held: later wins, disposing takes it back", async () => {
  const { rt, read } = await page({ "b/today": "bottom" });
  const lay = rt.root.get<SlotArrange>("slot.arrange");
  let heard = 0;
  read.watch("right", () => heard++);
  assert.deepEqual(names(read, "bottom"), ["b/today"]);
  const one = lay.lay({ "b/today": "right" });
  const two = lay.lay({ "b/today": "off" });
  assert.deepEqual([...names(read, "right"), ...names(read, "bottom")], []);
  await two();
  assert.deepEqual(names(read, "right"), ["b/today"]);
  assert.ok(heard > 0, "the region heard the change");
  await one();
  assert.deepEqual(names(read, "bottom"), ["b/today"], "back to config");
});

test("a plugin that reloads keeps its fills drawn until it is back, the new one in the old one's place; what it doesn't fill again goes then", async () => {
  const rt = new Runtime();
  const errors: unknown[] = [];
  rt.onError = (_f, e) => errors.push(e);
  rt.root.plugin(here);
  rt.root.plugin(renderer);
  rt.root.plugin(filler("a", [{ slot: "center", name: "first" }]));
  // Its apply waits for the gate, as a plugin loading its parts does.
  let open = () => {};
  const First = () => null;
  const Second = () => null;
  const slow: Plugin<{ views: { name: string; view: () => null }[]; fail?: boolean }> = {
    id: "b",
    inject: ["slot.fill"],
    async apply(ctx, config) {
      await new Promise<void>((ok) => (open = ok));
      if (config.fail) throw new Error("this version doesn't load");
      for (const v of config.views) ctx.get<SlotFill>("slot.fill").fill({ slot: "center", ...v });
    },
  };
  const b = rt.root.plugin(slow, { views: [{ name: "map", view: First }, { name: "list", view: First }] });
  await new Promise((r) => setTimeout(r));
  open();
  await rt.settle();
  const read = rt.root.get<SlotRead>("slot.read");
  const center = () => read.fills("center").map((f) => `${f.plugin}/${f.name}${f.view === Second ? " (new)" : ""}`);
  assert.deepEqual(center(), ["a/first", "b/map", "b/list"]);

  // Every time the region is drawn while it reloads, the old views are there.
  const drawn: string[][] = [];
  read.watch("center", () => drawn.push(center()));
  const reloaded = b.update({ views: [{ name: "map", view: Second }] });
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(center(), ["a/first", "b/map", "b/list"], "still drawn while it loads");
  open();
  await reloaded;
  assert.deepEqual(center(), ["a/first", "b/map (new)"], "the new one in the old one's place; the one it didn't fill again is gone");
  for (const d of drawn) assert.ok(d.includes("b/map") || d.includes("b/map (new)"), `drawn without it: ${JSON.stringify(drawn)}`);

  // A version that fails to load: its old views go with it.
  const failed = b.update({ views: [], fail: true });
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(center(), ["a/first", "b/map (new)"]);
  open();
  await failed;
  assert.equal(b.state, "failed");
  assert.equal(errors.length, 1);
  assert.deepEqual(center(), ["a/first"]);

  // Turned off, a plugin's views go.
  const c = rt.root.plugin(filler("c", [{ slot: "center", name: "notes" }]));
  await rt.settle();
  assert.deepEqual(center(), ["a/first", "c/notes"]);
  await c.setDisabled(true);
  assert.deepEqual(center(), ["a/first"]);
});
