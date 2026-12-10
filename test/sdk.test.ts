/**
 * The SDK's parts (sdk/): the test map, the page helpers, what a plugin
 * folder may import, and what making a folder or a map to try it on
 * refuses. The commands that use them are in sdk-commands.test.ts, sdk-check.test.ts,
 * sdk-empty.test.ts and sdk-try.test.ts.
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import type { ActionInvoke, ActionRegister } from "../spec/action.ts";
import { Runtime, type Context, type Plugin } from "../runtime/core.ts";
import { checkFolder } from "../sdk/check.ts";
import { coreEntries, newFolder, notEmpty, testsOf, tryData, writeLocal } from "../sdk/folder.ts";
import { addStyle, person } from "../sdk/page.ts";
import { testMap } from "../sdk/testing.ts";

const core = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const tmp = mkdtempSync(join(tmpdir(), "archipelago-sdk-"));
after(() => rmSync(tmp, { recursive: true, force: true }));
let n = 0;

/** A plugin folder with these files. */
function folder(files: Record<string, string>): string {
  const dir = join(tmp, `f${n++}`);
  for (const [file, text] of Object.entries({ "archipelago.json": JSON.stringify({ name: "mine", server: [{ id: "mine", plugin: "server.ts" }], page: [{ id: "mine", plugin: "view.ts" }] }), "server.ts": "", "view.ts": "", ...files })) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
  return dir;
}
/** A link to a folder: a junction on Windows, which needs no rights. */
const link = (to: string, at: string) => symlinkSync(to, at, "junction");

// ---------------------------------------------------------------- the test map

test("a test map says who acted, and keeps what a plugin registered out of what stays", async () => {
  const seen: unknown[] = [];
  const mine: Plugin = {
    id: "mine",
    inject: ["action.register"],
    apply(ctx) {
      ctx.get<ActionRegister>("action.register").register({
        name: "mine.who", title: "Who", input: { type: "object" },
        run: async (_input, call) => {
          seen.push([call.caller.actor?.id, call.caller.run, call.authority.of]);
          return null;
        },
      });
    },
  };
  const map = await testMap([mine]);
  await map.person.act("mine.who", {});
  await map.agent.act("mine.who", {});
  await map.as({ id: "person:lee", kind: "person" }, "r1").act("mine.who", {});
  assert.deepEqual(seen, [["person:pat", undefined, "human"], ["agent:test", "run-test", "agent"], ["person:lee", "r1", "human"]]);
  assert.ok(map.registered().includes("action mine.who"));
  assert.deepEqual(await map.unload(), []);
  assert.ok(!map.registered().includes("action mine.who"));
  await assert.rejects(map.person.undo(undefined), /made no change/);
  await map.close();
});

test("a test map names what a plugin leaves behind", async () => {
  let leak: Context;
  const holder: Plugin = { id: "holder", inject: ["action.register"], apply: (ctx) => void (leak = ctx) };
  // It registers through another plugin's context, so the action isn't its own effect.
  const careless: Plugin = {
    id: "careless",
    apply() {
      leak.get<ActionRegister>("action.register").register({ name: "holder.left", title: "Left", input: { type: "object" }, run: async () => null });
    },
  };
  const map = await testMap([careless], { extra: [holder] });
  assert.deepEqual(await map.unload(), ["action holder.left"]);
  await map.close();
});

test("a test map keeps what a plugin throws as it unloads", async () => {
  const map = await testMap([{ id: "mine", apply: (ctx) => void ctx.effect(() => () => { throw new Error("stuck"); }) }]);
  await map.unload();
  assert.match(String(map.errors[0]), /stuck/);
  await map.close();
});

test("a test map says which plugin didn't load and why; a stand-in in extra gives what one waits for", async () => {
  const needs: Plugin = { id: "needs", inject: ["other.read"], apply() {} };
  await assert.rejects(testMap([needs]), /needs is waiting for other\.read \(give a stand-in in extra\)/);
  await assert.rejects(testMap([{ id: "broken", apply() { throw new Error("no good"); } }]), /broken is failed: .*no good/);
  const other: Plugin = { id: "other", apply: (ctx) => void ctx.provide("other.read", () => ({})) };
  await (await testMap([needs], { extra: [other] })).close();
});

// ---------------------------------------------------------------- the page helpers

test("a style is on the page only while its plugin is loaded; on Node, with no page, it does nothing", async () => {
  const styled: Plugin = { id: "styled", apply: (ctx) => addStyle(ctx, ".styled { color:var(--fg); }") };
  await (await testMap([styled])).close();

  const head: { textContent: string }[] = [];
  const doc = {
    createElement: () => {
      const style = { textContent: "", remove: () => void head.splice(head.indexOf(style), 1) };
      return style;
    },
    head: { append: (s: { textContent: string }) => void head.push(s) },
  };
  Object.assign(globalThis, { document: doc });
  try {
    const map = await testMap([styled]);
    assert.deepEqual(head.map((s) => s.textContent), [".styled { color:var(--fg, CanvasText); }"]);
    await map.unload();
    assert.deepEqual(head, []);
    await map.close();
  } finally {
    delete (globalThis as { document?: unknown }).document;
  }
});

test("a change made as the person carries their say-so and why; a refusal is an answer; a plugin must inject action.invoke", async () => {
  const calls: unknown[] = [];
  const invoke: ActionInvoke = {
    invoke: async (call) => (calls.push(call), call.action === "mine.no" ? { ok: false, refused: { code: "mine.no", message: "No.", by: { plugin: "mine" } } } : { ok: true, output: null as never }),
  };
  const runtime = new Runtime();
  runtime.root.provide("action.invoke", () => invoke);
  const why = { reason: "Watered a plant", basis: "clicked Water" };
  const got: unknown[] = [];
  const mine: Plugin = {
    id: "mine",
    inject: ["action.invoke"],
    async apply(ctx) {
      const me = person(ctx);
      got.push((await me.act("mine.water", { plant: "i_1" }, why)).ok, (await me.act("mine.no", {}, why)).ok, (await me.undo("c1", why)).ok);
    },
  };
  runtime.root.plugin(mine);
  await runtime.settle();
  assert.deepEqual(got, [true, false, true]);
  const say = { authority: { of: "human", basis: "clicked Water" }, reason: "Watered a plant" };
  assert.deepEqual(calls, [
    { action: "mine.water", input: { plant: "i_1" }, ...say },
    { action: "mine.no", input: {}, ...say },
    { action: "history.undo", input: { change: "c1" }, ...say },
  ]);

  runtime.onError = () => {};
  const quiet = runtime.root.plugin({ id: "quiet", apply: (ctx: Context) => void person(ctx) });
  await runtime.settle();
  assert.match(String(quiet.error), /action\.invoke was not injected/);
});

// ---------------------------------------------------------------- what a folder may import

test("a folder may import the SDK, the spec, its own files, Preact on the page and Node off it", async () => {
  const dir = folder({
    "server.ts": `import { readFileSync } from "node:fs";\nimport type { Plugin } from "archipelago/sdk/plugin.ts";\nimport { LIMIT_MAX } from "archipelago/spec/graph.ts";\nimport type { FunctionComponent } from "preact";\nexport * from "./shared.ts";`,
    "view.ts": `import { html } from "archipelago/sdk/page.ts";\nimport { h } from "preact";\nimport { useId } from "preact/hooks";\nimport type { Stats } from "node:fs";\nexport { NAME } from "./shared.ts";\nconst later = () => import("./more.ts");`,
    "shared.ts": `// import { x } from "express";\nexport const NAME = 'import { y } from "lodash"';`,
    "more.ts": "export {};",
    "test/a.test.ts": `import { test } from "node:test";\nimport { testMap } from "archipelago/sdk/testing.ts";\nimport view from "../view.ts";\nimport { h } from "preact";`,
    "node_modules/x/index.js": `import "express";`,
  });
  assert.deepEqual(await checkFolder(dir, core), []);
});

test("an import of anything else is refused, with its file and line", async () => {
  const bad: [string, RegExp][] = [
    [`import "express";`, /^other\.ts:1: express: a plugin has no packages of its own/],
    [`import "fs";`, /^other\.ts:1: fs: .*node:/],
    [`import "node:nothere";`, /node:nothere/],
    [`\nimport { x } from "archipelago/plugins/items/index.ts";`, /^other\.ts:2: archipelago\/plugins/],
    [`import type { Runtime } from "archipelago/runtime/core.ts";`, /of the core/],
    [`import "archipelago/spec/../runtime/core.ts";`, /of the core/],
    [`import "archipelago/spec/%2e%2e/runtime/core.ts";`, /of the core/],
    [`import "archipelago/spec\\\\..\\\\runtime\\\\core.ts";`, /of the core/],
    [`import "archipelago/sdk/check.ts";`, /of the core/],
    [`import "archipelago/spec/nothere.ts";`, /isn't there/],
    [`export * from "../elsewhere.ts";`, /outside this folder/],
    [`import "./%2e%2e/elsewhere.ts";`, /outside this folder/],
    [`import "./node_modules/x/index.js";`, /outside this folder/],
    [`import "/spec/graph.ts";`, /no packages/],
    [`import "https://example.org/x.js";`, /no packages/],
    [`type X = import("express").X;`, /^other\.ts:1: express/],
    [`const x = require("express");`, /^other\.ts:1: express/],
    [`const at = "express"; await import(at);`, /worked out as it runs/],
    [`await import(\`./\${"x"}.ts\`);`, /worked out as it runs/],
    [`import { testMap } from "archipelago/sdk/testing.ts";`, /is for tests/],
  ];
  for (const [code, why] of bad) {
    const found = await checkFolder(folder({ "other.ts": code }), core);
    assert.equal(found.length, 1, `${code}: ${found.join("; ")}`);
    assert.match(found[0]!, why, code);
  }
});

test("a file that runs on the page can't use Node, and one that runs on the server can't use the page, even through another file", async () => {
  const found = await checkFolder(folder({
    "server.ts": `import "./shared.ts";`,
    "view.ts": `import "./shared.ts";`,
    "shared.ts": `import "./deep.ts";`,
    "deep.ts": `import { h } from "preact";\nimport { html } from "archipelago/sdk/page.ts";\nimport { readFileSync } from "node:fs";`,
  }), core);
  assert.deepEqual(found.map((f) => f.slice(0, 10)), ["deep.ts:1:", "deep.ts:2:", "deep.ts:3:"]);
  assert.match(found.join("\n"), /preact is for the page[\s\S]*page\.ts is for the page[\s\S]*node:fs is Node's/);

  // A file a plugin loads isn't a test for being kept in test/.
  const hidden = await checkFolder(folder({ "server.ts": `import "./test/run.ts";`, "test/run.ts": `import "archipelago/sdk/testing.ts";` }), core);
  assert.deepEqual(hidden, ["test/run.ts:1: archipelago/sdk/testing.ts is for tests"]);
});

test("a link, an entry that isn't there, and an entry named as one of the map's own are refused", async () => {
  const dir = folder({});
  link(tmp, join(dir, "linked"));
  assert.deepEqual(await checkFolder(dir, core), ["linked: is a link, so what it holds can't be checked"]);
  const entry = (id: string, plugin: string) => ({ "archipelago.json": JSON.stringify({ name: "mine", page: [{ id, plugin }] }) });
  assert.match((await checkFolder(folder(entry("mine", "gone.ts")), core)).join(), /gone\.ts isn't a code file here/);
  assert.match((await checkFolder(folder(entry("find", "view.ts")), core)).join(), /called find: use another id/);
  await assert.rejects(checkFolder(folder(entry("mine", "../out.ts")), core), /not inside the folder/);
});

// ---------------------------------------------------------------- folders, and maps to try them on

test("the core's entries are read from both its trees", () => {
  const ids = coreEntries(core);
  for (const id of ["graph", "bridge", "claude-code", "find", "style-view"]) assert.ok(ids.has(id), id);
});

test("a new plugin is named after its folder throughout, and a folder with anything in it is never written to", () => {
  const dir = join(tmp, "new", "pot-plants");
  const made = newFolder(dir, core);
  assert.equal(made.name, "pot-plants");
  assert.deepEqual(testsOf(dir), [join(dir, "test", "plugin.test.ts")]);
  for (const f of made.files) assert.doesNotMatch(readFileSync(join(dir, f), "utf8"), /my.plugin/, f);
  assert.match(readFileSync(join(dir, "plant.ts"), "utf8"), /"pot_plants_plant"/);
  // Where the core is on this computer is only in the file Git ignores.
  for (const f of made.files) assert.ok(!readFileSync(join(dir, f), "utf8").includes(core.replaceAll("\\", "/")), f);
  assert.match(readFileSync(join(dir, ".gitignore"), "utf8"), /^\.archipelago\/$/m);

  writeFileSync(join(dir, "server.ts"), "mine");
  assert.throws(() => newFolder(dir, core), /isn't an empty folder/);
  assert.equal(readFileSync(join(dir, "server.ts"), "utf8"), "mine");
  mkdirSync(join(tmp, "new", "empty"));
  assert.equal(newFolder(join(tmp, "new", "empty"), core).name, "empty");
});

test("a new plugin is refused for a bad name, a name of the map's own, the core's checkout, and a link", () => {
  for (const name of ["Plants", "9plants", "my_plants", "a--b", "a-", "a b", "a".repeat(41)]) assert.throws(() => newFolder(join(tmp, name), core), /can't be a plugin's name/, name);
  for (const name of ["graph", "find", "slot", "style"]) assert.throws(() => newFolder(join(tmp, name), core), /the map's own/, name);
  assert.throws(() => newFolder(join(core, "plants"), core), /inside the core's own checkout/);
  assert.ok(!existsSync(join(core, "plants")));
  const real = join(tmp, "real");
  mkdirSync(real);
  link(real, join(tmp, "linked"));
  assert.throws(() => newFolder(join(tmp, "linked"), core), /is a link/);
  assert.deepEqual(readdirSync(real), []);
});

test("where the core is, is never written through a link", () => {
  const dir = folder({});
  const real = join(tmp, "elsewhere");
  mkdirSync(real);
  link(real, join(dir, ".archipelago"));
  assert.throws(() => writeLocal(dir, core), /is a link/);
  assert.deepEqual(readdirSync(real), []);
});

test("an empty map is refused for live, with --from, and where there is any data", () => {
  const data = join(tmp, "maps", "fresh");
  assert.equal(notEmpty("fresh", data), undefined);
  mkdirSync(data, { recursive: true });
  for (const f of ["plugins.json", "server.log"]) writeFileSync(join(data, f), "");
  assert.equal(notEmpty("fresh", data), undefined, "the folders it loads and its log aren't data");
  for (const name of ["live", "LIVE"]) assert.match(notEmpty(name, join(tmp, "maps", "none"))!, /the map you keep/);
  assert.match(notEmpty("fresh", data, "live")!, /--from/);
  writeFileSync(join(data, "exchange.jsonl"), "");
  assert.match(notEmpty("fresh", data)!, /has data already/);
});

test("the map a plugin is tried on is opened again only for the same folder, and never when something else made it", () => {
  const at = (name: string) => join(tmp, "home", "maps", name);
  const dir = join(tmp, "plants");
  assert.equal(tryData(at("try-plants"), dir), true, "just made: a seed runs");
  writeFileSync(join(at("try-plants"), "graph.sqlite"), "");
  assert.equal(tryData(at("try-plants"), dir), false, "made before: opened as it was left");
  assert.throws(() => tryData(at("try-plants"), join(tmp, "other")), /was made to try/);

  mkdirSync(at("try-kept"));
  assert.throws(() => tryData(at("try-kept"), dir), /didn't make/);
  link(at("try-plants"), at("try-linked"));
  assert.throws(() => tryData(at("try-linked"), dir), /is a link/);
});

test("a try map's made-up data goes in through the map's actions, as the person, and says what refused it", async () => {
  const { actor, seedOf } = await import("../sdk/seed.ts");
  const calls: { action: string; authority: unknown }[] = [];
  const invoke = {
    invoke: async (c: { action: string; input: unknown; authority: unknown; reason: string }) => {
      calls.push({ action: c.action, authority: c.authority });
      return c.action === "plants.water" ? { ok: true as const, output: { id: "i_1" } } : { ok: false as const, refused: { code: "x", message: "There is no such action.", by: { plugin: "action" } } };
    },
  };
  const run = actor(invoke as never, "some");
  assert.deepEqual(await run.act("plants.water", { name: "Fern" }), { id: "i_1" });
  await assert.rejects(run.act("plants.prune", {}), /plants\.prune refused: There is no such action\./);
  assert.equal(run.ran(), 1);
  assert.deepEqual(calls[0]!.authority, { of: "human", basis: "plugins try" });
  const mod = { some: async () => {}, NAMES: [] };
  assert.equal(seedOf(mod, "some"), mod.some);
  assert.throws(() => seedOf(mod, "many"), /no seed named many: it has some/);
});
