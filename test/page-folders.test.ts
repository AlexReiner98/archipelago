/**
 * An open page follows its plugin folders' entries (app/folders.ts): when the
 * server's `/app/plugins.json` changes, the box views of the entry that
 * changed are there once, never twice or not at all, and the rest stay as
 * they ran.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { BoxDef } from "../spec/box.ts";
import type { SlotRead } from "../spec/slot.ts";
import { Runtime, type Plugin } from "../runtime/core.ts";
import { Loader, type Entry } from "../runtime/loader.ts";
import { followFolders } from "../app/folders.ts";
import here from "../plugins/here/index.ts";
import renderer from "../plugins/renderer/index.ts";
import boxHost from "../plugins/box/host.ts";

// What the box host listens to in a page: nothing here sends any of it. Laid on once the
// renderer has started, which mounts nothing where there is no document.
const g = globalThis as Record<string, unknown>;
const quiet = { addEventListener() {}, removeEventListener() {} };
const listening = () => {
  g.addEventListener ??= quiet.addEventListener;
  g.removeEventListener ??= quiet.removeEventListener;
  g.matchMedia ??= () => quiet;
  g.document ??= quiet;
};

const ORIGIN = "http://127.0.0.1:5283/";
const box = (plugin: string, boxes: BoxDef[]): Entry => ({ id: `box-${plugin}`, plugin: "plugins/box/host.ts", config: { plugin, boxes, origin: ORIGIN } });
const view = (name: string, title?: string): BoxDef => ({ name, slot: "center", src: `${name}.html`, ...(title ? { title } : {}) });

async function page(first: Entry[]) {
  const modules: Record<string, Plugin> = { here, renderer, "plugins/box/host": boxHost as Plugin };
  const rt = new Runtime();
  const errors: unknown[] = [];
  rt.onError = (_f, e) => errors.push(e);
  const loader = new Loader(rt, { base: "mem:/", import: async (u) => ({ default: modules[u.slice("mem:/".length, -3)] }) });
  const own: Entry[] = [{ id: "here", plugin: "here.ts" }, { id: "renderer", plugin: "renderer.ts" }];
  delete g.document;
  await loader.apply(own);
  await rt.settle();
  listening();
  await loader.apply([...own, ...first]);
  await rt.settle();
  let served = first;
  const folders = followFolders({ loader: { tree: () => loader.tree, swap: (c) => loader.swap(c) }, first, read: async () => served, onError: (m) => errors.push(m) });
  const read = rt.root.get<SlotRead>("slot.read");
  const center = () => read.fills("center").map((f) => `${f.plugin}/${f.name}${f.title ? ` (${f.title})` : ""}`);
  const serve = async (next: Entry[]) => {
    served = next;
    await folders.check();
    await rt.settle();
  };
  return { loader, errors, center, serve };
}

test("a folder entry's config changed twice on an open page: its views are there once after each, and the others aren't reloaded", async () => {
  const other = box("notes", [view("notes")]);
  const { loader, errors, center, serve } = await page([box("jobs", [view("search", "Job search")]), other]);
  const notes = () => [...loader.runtime.fibers].find((f) => f.plugin === boxHost && (f.config as { plugin: string }).plugin === "notes");
  const before = notes();
  assert.deepEqual(center().sort(), ["box/notes", "box/search (Job search)"]);

  // An update: a new view, and the one it had renamed.
  await serve([box("jobs", [view("search", "Jobs"), view("saved", "Saved jobs")]), other]);
  assert.deepEqual(center().sort(), ["box/notes", "box/saved (Saved jobs)", "box/search (Jobs)"]);

  // Another: the new view goes again.
  await serve([box("jobs", [view("search", "Jobs")]), other]);
  assert.deepEqual(center().sort(), ["box/notes", "box/search (Jobs)"]);

  assert.equal(notes(), before, "an entry that didn't change isn't reloaded");
  assert.ok(loader.status().every((s) => s.state === "active"), JSON.stringify(loader.status()));

  // Gone from the list: its views go.
  await serve([other]);
  assert.deepEqual(center(), ["box/notes"]);
  assert.deepEqual(errors, []);
  await loader.apply([]);
});

test("a list that can't be read changes nothing, and an entry a person turned off stays off when it changes", async () => {
  const jobs = box("jobs", [view("search")]);
  const { loader, errors, center, serve } = await page([jobs]);
  await loader.edit((t) => t.map((e) => (e.id === "box-jobs" ? { ...e, disabled: true } : e)));
  assert.deepEqual(center(), []);

  await serve(undefined as unknown as Entry[]);
  assert.ok(loader.tree.some((e) => e.id === "box-jobs"), "a failed read keeps the entries");

  await serve([box("jobs", [view("search"), view("saved")])]);
  assert.equal(loader.tree.find((e) => e.id === "box-jobs")?.disabled, true);
  assert.deepEqual(center(), []);
  assert.deepEqual(errors, []);
  await loader.apply([]);
});
