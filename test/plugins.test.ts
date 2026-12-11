import assert from "node:assert/strict";
import { test } from "node:test";
import type { ActionInvoke, Outcome } from "../spec/action.ts";
import type { Json } from "../spec/common.ts";
import { ACTIONS, type Given, type GivenPage } from "../spec/plugins.ts";
import { Runtime, type Plugin } from "../runtime/core.ts";
import { Loader, type Entry } from "../runtime/loader.ts";
import { unloadAfter } from "./unload.ts";
import action from "../plugins/action/index.ts";
import graph from "../plugins/graph/index.ts";
import history from "../plugins/history/index.ts";
import record from "../plugins/record/index.ts";
import schema from "../plugins/schema/index.ts";
import work from "../plugins/work/index.ts";
import links from "../plugins/links/index.ts";
import types from "../plugins/types/index.ts";
import plugins, { sourceOf, type PluginsConfig } from "../plugins/plugins/index.ts";
import { addFrom, askFor, goWordsOf, PLUGINS_VIEW, stateOf } from "../plugins/plugins/view.ts";
import { ADD } from "../plugins/views/view.ts";
import { readFileSync } from "node:fs";

async function boot(config?: PluginsConfig) {
  const rt = new Runtime();
  const errors: unknown[] = [];
  rt.onError = (_f, e) => errors.push(e);
  const modules: Record<string, Plugin<any>> = { graph, action, types, work, record, links, schema, history, plugins };
  const loader = unloadAfter(new Loader(rt, { base: "mem:/", import: async (url) => ({ default: modules[url.slice(5, -3)] }) }));
  // With the schema plugin, as on a map: an item that doesn't fit its types is held, not applied.
  const tree: Entry[] = ["graph", "action", "types", "work", "record", "links", "schema", "history", "plugins"].map((id) => ({ id, plugin: `${id}.ts`, ...(id === "plugins" && config ? { config } : {}) }));
  await loader.apply(tree);
  await rt.settle();
  const invoke = rt.root.get<ActionInvoke>("action.invoke");
  const call = (name: string, input: Json): Promise<Outcome> => invoke.invoke({ action: name, input, authority: { of: "human", basis: "a test" }, reason: "a test" });
  const list = async () => {
    const out = await call(ACTIONS.list, {});
    assert.ok(out.ok);
    return out.output as unknown as GivenPage;
  };
  const one = async (name: string) => (await list()).items.find((g) => g.name === name);
  const refusal = (out: Outcome) => (out.ok ? "" : `${out.refused.code}: ${out.refused.message}`);
  return { call, list, one, refusal, errors };
}

const REPO = { kinds: ["repository"] } satisfies PluginsConfig;

test("sourceOf: a repository's address or a folder, its name a plugin's name", () => {
  assert.deepEqual(sourceOf("https://github.com/example/Hello_Plugin.git", ["repository"]), { kind: "repository", from: "https://github.com/example/Hello_Plugin", name: "hello-plugin" });
  assert.deepEqual(sourceOf("/home/me/plugins/chart/", ["folder"]), { kind: "folder", from: "/home/me/plugins/chart/", name: "chart" });
  assert.deepEqual(sourceOf("C:\\Users\\me\\chart", ["folder"]), { kind: "folder", from: "C:\\Users\\me\\chart", name: "chart" });
  assert.match((sourceOf("https://github.com/x/y", []) as { error: string }).error, /can't be given plugins/);
  assert.match((sourceOf("/home/me/chart", ["repository"]) as { error: string }).error, /repositories/);
  assert.match((sourceOf("https://example.org/x/y", ["repository"]) as { error: string }).error, /github\.com/);
  assert.match((sourceOf("https://github.com/x", ["repository"]) as { error: string }).error, /owner/);
  assert.match((sourceOf("chart", ["folder"]) as { error: string }).error, /whole path/);
});

test("plugins.add: an item the map follows, and refusals in words", async () => {
  const { call, list, one, refusal, errors } = await boot({ ...REPO, max: 2 });
  assert.deepEqual((await list()).kinds, ["repository"]);
  const out = await call(ACTIONS.add, { from: "https://github.com/example/hello-plugin" });
  assert.ok(out.ok && out.change, "a change set");
  const g = (await one("hello-plugin"))!;
  assert.equal(g.on, true);
  assert.equal(g.generation, 1);
  assert.equal(g.state, undefined, "nothing has said how it goes yet");
  assert.match(refusal(await call(ACTIONS.add, { from: "https://github.com/example/hello-plugin" })), /^plugins\.taken: .*given already/);
  assert.match(refusal(await call(ACTIONS.add, { from: "https://github.com/other/hello-plugin" })), /^plugins\.taken: .*take it off first/);
  assert.match(refusal(await call(ACTIONS.add, { from: "/home/me/chart" })), /^plugins\.source/);
  assert.ok((await call(ACTIONS.add, { from: "https://github.com/example/two" })).ok);
  assert.match(refusal(await call(ACTIONS.add, { from: "https://github.com/example/three" })), /^plugins\.max: .*at most 2/);
  assert.deepEqual(errors, []);
});

test("plugins.list: a help link when what runs the map gives one, and only a path or https", async () => {
  assert.equal((await boot({ ...REPO, help: "/box/help" }).then((b) => b.list())).help, "/box/help");
  assert.equal((await boot({ ...REPO, help: "https://example.org/make" }).then((b) => b.list())).help, "https://example.org/make");
  assert.equal((await boot({ ...REPO, help: "javascript:alert(1)" }).then((b) => b.list())).help, undefined);
  assert.equal((await boot({ ...REPO, help: "//example.org" }).then((b) => b.list())).help, undefined);
  assert.equal((await boot(REPO).then((b) => b.list())).help, undefined);
});

test("plugins.add: a map with nothing that runs them takes none", async () => {
  const { call, list, refusal } = await boot();
  assert.deepEqual((await list()).kinds, []);
  assert.match(refusal(await call(ACTIONS.add, { from: "https://github.com/example/hello-plugin" })), /can't be given plugins/);
});

test("plugins.reload, remove and add again: each a generation on; state for the current one only", async () => {
  const { call, one, refusal } = await boot(REPO);
  await call(ACTIONS.add, { from: "https://github.com/example/hello-plugin" });
  const st = await call(ACTIONS.state, { name: "hello-plugin", generation: 1, state: "failed", detail: "npm ci failed", go: "/box/github" });
  assert.ok(st.ok);
  let g = (await one("hello-plugin"))!;
  assert.deepEqual([g.state, g.detail, g.go, g.goWords], ["failed", "npm ci failed", "/box/github", undefined]);
  assert.ok((await call(ACTIONS.state, { name: "hello-plugin", generation: 1, state: "failed", go: "/box/github", goWords: "Give access on GitHub" })).ok);
  assert.equal((await one("hello-plugin"))!.goWords, "Give access on GitHub", "the way on's words, kept with it");
  assert.match(refusal(await call(ACTIONS.state, { name: "hello-plugin", generation: 1, state: "running", go: "javascript:alert(1)" })), /^$/, "a go that isn't a link is dropped");
  assert.deepEqual([(await one("hello-plugin"))!.go, (await one("hello-plugin"))!.goWords], [undefined, undefined], "no way on, no words for it");

  assert.ok((await call(ACTIONS.reload, { name: "hello-plugin" })).ok);
  assert.equal((await one("hello-plugin"))!.generation, 2);
  assert.match(refusal(await call(ACTIONS.state, { name: "hello-plugin", generation: 1, state: "running" })), /^plugins\.stale/);

  assert.ok((await call(ACTIONS.remove, { name: "hello-plugin" })).ok);
  g = (await one("hello-plugin"))!;
  assert.equal(g.on, false);
  assert.match(refusal(await call(ACTIONS.reload, { name: "hello-plugin" })), /^plugins\.off/);
  assert.match(refusal(await call(ACTIONS.remove, { name: "nobody" })), /^plugins\.unknown/);

  assert.ok((await call(ACTIONS.add, { from: "https://github.com/example/hello-plugin" })).ok);
  g = (await one("hello-plugin"))!;
  assert.deepEqual([g.on, g.generation], [true, 3], "the same item, a generation on");
});

test("undo: an add after the plugin started, a remove, a reload", async () => {
  const { call, list, one } = await boot(REPO);
  const add = await call(ACTIONS.add, { from: "https://github.com/example/hello-plugin" });
  assert.ok(add.ok && add.change);
  await call(ACTIONS.state, { name: "hello-plugin", generation: 1, state: "running" });
  const undone = await call("history.undo", { change: add.change });
  assert.ok(undone.ok, `undo of the add: ${JSON.stringify(undone)}`);
  assert.equal((await list()).items.length, 0, "gone: what runs the map stops it");

  const again = await call(ACTIONS.add, { from: "https://github.com/example/hello-plugin" });
  assert.ok(again.ok);
  const remove = await call(ACTIONS.remove, { name: "hello-plugin" });
  assert.ok(remove.ok && remove.change);
  assert.ok((await call("history.undo", { change: remove.change })).ok);
  assert.equal((await one("hello-plugin"))!.on, true, "given back");

  const reload = await call(ACTIONS.reload, { name: "hello-plugin" });
  assert.ok(reload.ok && reload.change);
  assert.ok((await call("history.undo", { change: reload.change })).ok);
  assert.equal((await one("hello-plugin"))!.generation, 1);
});

test("view: each state in a word, and what the Add line asks for", () => {
  const g = (more: Partial<Given>): Given => ({ id: "i", name: "x", from: "f", kind: "repository", on: true, generation: 1, ...more });
  assert.deepEqual(stateOf(g({})), { tone: "todo", words: "Waiting" });
  assert.deepEqual(stateOf(g({ state: "installing" })), { tone: "todo", words: "Installing" });
  assert.deepEqual(stateOf(g({ state: "running" })), { tone: "done", words: "Running" });
  assert.deepEqual(stateOf(g({ state: "failed" })), { tone: "bad", words: "Failed" });
  assert.deepEqual(stateOf(g({ state: "failed", go: "/box/github" })), { tone: "todo", words: "Waiting on you" }, "waiting on a person, not broken");
  assert.deepEqual([goWordsOf(g({ go: "/x" })), goWordsOf(g({ go: "/x", goWords: "Give access on GitHub" }))], ["Let it go on", "Give access on GitHub"]);
  assert.deepEqual(stateOf(g({ on: false, state: "running" })), { tone: "off", words: "Taken off" });
  assert.match(askFor(["repository"]), /repository's address/);
  assert.match(askFor(["folder"]), /folder/);
  assert.match(askFor(["folder", "repository"]), /or a folder/);
});

test("Home's Add a plugin tile: words by the kinds the map takes, and it opens the Plugins view", () => {
  assert.equal(addFrom(["repository"]), "From a GitHub repository");
  assert.equal(addFrom(["folder"]), "From a folder on this computer");
  assert.equal(addFrom(["repository", "folder"]), "From a GitHub repository or a folder");
  // The tile fills Home's slot, and here.view names the docs plugin's center fill, the Plugins view.
  const view = readFileSync(new URL("../plugins/plugins/view.ts", import.meta.url), "utf8");
  assert.ok(view.includes(`const HOME_ADD = "${ADD}";`), "the slot Home declares");
  const docs = readFileSync(new URL("../plugins/docs/view.ts", import.meta.url), "utf8");
  const [plugin, name] = PLUGINS_VIEW.split("/");
  assert.ok(docs.includes(`id: "${plugin}",`) && docs.includes(`fill.fill({ slot: "center", name: "${name}", title: "Plugins"`), PLUGINS_VIEW);
});
