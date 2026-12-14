/**
 * A plugin at a distance, from its own side (sdk/remote.ts, sdk/shared.ts):
 * the client against a real bridge, a test map holding a plugin as a team's
 * map would, what `plugins check` says of a box view and the client, and
 * what the runner says of a plugin that asks for more than it is given.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import type { ActionContext, ActionInvoke, ActionList, ActionRegister } from "../spec/action.ts";
import type { Fact } from "../spec/changeset.ts";
import type { Actor, Json } from "../spec/common.ts";
import type { GraphRead } from "../spec/graph.ts";
import type { TypesDefine, TypesRead } from "../spec/types.ts";
import { Runtime, type Context, type Plugin } from "../runtime/core.ts";
import { Loader, type Entry } from "../runtime/loader.ts";
import action from "../plugins/action/index.ts";
import graph from "../plugins/graph/index.ts";
import items from "../plugins/items/index.ts";
import links from "../plugins/links/index.ts";
import record from "../plugins/record/index.ts";
import types from "../plugins/types/index.ts";
import actor from "../plugins/actor/index.ts";
import share from "../plugins/share/index.ts";
import work from "../plugins/work/index.ts";
import server from "../plugins/bridge/server.ts";
import remote, { SHARED_KEYS, type BoxCheck } from "../sdk/remote.ts";
import { asking } from "../plugins/bridge/asking.ts";
import { entryLines } from "../sdk/shared.ts";
import { checkFolder, styleNotes } from "../sdk/check.ts";
import { testMap } from "../sdk/testing.ts";

const core = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const tmp = mkdtempSync(join(tmpdir(), "archipelago-sdk-shared-"));
after(() => rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

/** A plugin written to run at a distance: a type, an action that writes its own facts, one that tries to call another, and a check. */
const ferns: Plugin = {
  id: "ferns",
  inject: ["types.define", "action.register", "box.check", "graph.read"],
  apply(ctx: Context) {
    ctx.get<TypesDefine>("types.define").flavour({ name: "ferns.fern", base: "record", doc: "A fern.", fields: {} });
    const register = ctx.get<ActionRegister>("action.register");
    register.register({
      name: "ferns.add",
      title: "Add a fern",
      input: { type: "object", properties: { title: { type: "string" } }, required: ["title"] },
      async run({ title }: { title: string }, call: ActionContext) {
        const id = `i_fern${Math.random().toString(36).slice(2, 8)}`;
        call.write([["+", id, "type", "ferns.fern"], ["+", id, "title", title], ["+", id, "status", "current"]]);
        return { id };
      },
    });
    register.register({
      name: "ferns.call",
      title: "Calls another action",
      input: { type: "object" },
      run: (_input: unknown, call: ActionContext) => call.call("items.create", { type: "ferns.fern", title: "Called" }),
    });
    ctx.get<BoxCheck>("box.check").check("short", ["ferns.fern"], (change: { facts: Fact[] }) =>
      change.facts.some(([op, , field, value]) => op === "+" && field === "title" && String(value).length > 20) ? "a fern's title is 20 characters at most" : true,
    );
  },
};

// ---------------------------------------------------------------- the client, against a real bridge

const BASE = "mem:/plugins/";
const stub: Plugin = {
  id: "stub",
  apply(ctx: Context) {
    for (const k of ["agent.tree", "exchange.read", "exchange.watch", "exchange.person", "docs.read", "claim.read"]) ctx.provide(k, () => ({}));
  },
};
const probe: Plugin = { id: "probe", inject: ["action.invoke", "action.list", "graph.read", "types.read"], apply() {} };

test("the client adds a plugin's type, action and check to a map through its bridge, and takes them away when it goes", async (t) => {
  let port = 0;
  let closed = 0;
  const modules: Record<string, Plugin> = { graph, action, types, work, record, links, items, stub, probe, bridge: server as Plugin };
  const rt = new Runtime();
  const loader = new Loader(rt, { base: BASE, import: async (url) => ({ default: modules[url.slice(BASE.length, -3)] }) });
  const map: Entry[] = [
    ...["graph", "action", "types", "work", "record", "links", "items", "stub", "probe"].map((id) => ({ id, plugin: `${id}.ts` })),
    { id: "bridge", plugin: "bridge.ts", config: { port: 0, onListen: (p: number) => (port = p), plugins: { wait: 2000 } } },
  ];
  await loader.apply(map);
  await rt.settle();
  // Close the map even when an assertion fails, or its bridge keeps the process open.
  t.after(() => loader.apply([]));
  const url = `http://127.0.0.1:${port}/`;
  // The plugin's side: a runtime of its own, as in a process of its own, reaching the map only over HTTP.
  const away = new Runtime();
  // Its reads through the bridge's /call: the bridge's own client, which sdk/shared.ts gives it, needs EventSource, behind a flag here.
  const reads: Plugin = {
    id: "reads",
    apply(c: Context) {
      c.provide("graph.read", () => new Proxy({}, { get: (_t, method) => (method === "then" ? undefined : async (...args: unknown[]) => (await (await fetch(url + "call", { method: "POST", body: JSON.stringify({ key: "graph.read", method, args }) })).json()).value) }));
    },
  };
  // The client posts each type, action and check it is given without waiting, each on its own
  // request, so they land in any order; the bridge answers one once it is in place. Count the
  // ones in flight, to wait for all of them rather than for the first that shows.
  let inFlight = 0;
  const fetched = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    if (!String(input).startsWith(url + "plugin/")) return fetched(input, init);
    inFlight++;
    return fetched(input, init).finally(() => inFlight--);
  };
  t.after(() => void (globalThis.fetch = fetched));
  const answered = async () => {
    for (let i = 0; i < 250 && inFlight > 0; i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(inFlight, 0, "the bridge answers what the plugin adds");
  };
  const theirs: Record<string, Plugin> = { remote: remote as Plugin, ferns, reads };
  const plugin = new Loader(away, { base: BASE, import: async (u) => ({ default: theirs[u.slice(BASE.length, -3)] }) });
  await plugin.apply([{ id: "reads", plugin: "reads.ts" }, { id: "remote", plugin: "remote.ts", config: { url, name: "ferns", closed: () => closed++ } }, { id: "ferns", plugin: "ferns.ts" }]);
  await away.settle();
  assert.deepEqual(plugin.status().map((s) => s.state), ["active", "active", "active"], JSON.stringify(plugin.status()));

  const ctx = loader.fiber("probe")!.ctx;
  const invoke = ctx.get<ActionInvoke>("action.invoke");
  const read = ctx.get<GraphRead>("graph.read");
  const act = (name: string, input: Json) => invoke.invoke({ action: name, input, authority: { of: "human", basis: "a test" }, reason: "a test" });
  // Its type, actions and check were posted while it loaded; wait until the bridge has answered every one.
  await answered();
  assert.ok(ctx.get<ActionList>("action.list").list().some((a) => a.name === "ferns.add"));

  const added = await act("ferns.add", { title: "Hart's tongue" });
  assert.ok(added.ok, JSON.stringify(added));
  assert.equal((await read.get([(added.output as { id: string }).id]))[0]?.fields.title, "Hart's tongue");
  assert.equal(added.committed?.header.plugin.id, "ferns");

  const long = await act("items.create", { type: "ferns.fern", title: "A fern with a very long name" });
  assert.equal(long.ok, false);
  assert.match(long.ok ? "" : long.refused.message, /ferns's check short: a fern's title is 20 characters at most/);

  const called = await act("ferns.call", {});
  assert.equal(called.ok, false);
  assert.match(called.ok ? "" : called.refused.message, /writes only its own facts/);

  // Taken off: everything it added goes, and the stream's close isn't taken for the map going away.
  await plugin.apply([]);
  await away.settle();
  // Its drops are posted as each add's answer comes back; wait until its actions are gone, then for the rest.
  for (let i = 0; i < 250 && ctx.get<ActionList>("action.list").list().some((a) => a.name.startsWith("ferns.")); i++) await new Promise((r) => setTimeout(r, 20));
  await answered();
  assert.ok(!ctx.get<ActionList>("action.list").list().some((a) => a.name.startsWith("ferns.")));
  assert.ok(!ctx.get<TypesRead>("types.read").all().types.some((t) => t.name === "ferns.fern"));
  assert.equal(closed, 0);
});

test("an action asked of a plugin at a distance for a person: what it calls back on the map is for them too (box, edition 24)", async (t) => {
  let port = 0;
  const modules: Record<string, Plugin> = { graph, action, types, work, record, links, items, stub, probe, bridge: server as Plugin };
  const rt = new Runtime();
  const loader = new Loader(rt, { base: BASE, import: async (url) => ({ default: modules[url.slice(BASE.length, -3)] }) });
  await loader.apply([
    ...["graph", "action", "types", "work", "record", "links", "items", "stub", "probe"].map((id) => ({ id, plugin: `${id}.ts` })),
    { id: "bridge", plugin: "bridge.ts", config: { port: 0, onListen: (p: number) => (port = p), plugins: { wait: 5000 } } },
  ]);
  await rt.settle();
  t.after(() => loader.apply([]));
  const url = `http://127.0.0.1:${port}/`;
  const AGENT: Actor = { id: "agent:notes", kind: "agent" };
  const PAT: Actor = { id: "person:pat@example.org", kind: "person" };
  // The plugin's side: action.invoke through the bridge's /call as its agent, naming the ask it answers, as the bridge client does.
  const calls: Plugin = {
    id: "calls",
    apply(c: Context) {
      c.provide("action.invoke", () => ({
        invoke: async (inv: unknown) => {
          const a = asking();
          return (await (await fetch(url + "call", { method: "POST", body: JSON.stringify({ key: "action.invoke", method: "invoke", args: [inv], actor: AGENT, ...(a ? { ask: a } : {}) }) })).json()).value;
        },
      }));
    },
  };
  const notes: Plugin = {
    id: "notes",
    inject: ["action.register", "action.invoke"],
    apply(c: Context) {
      const invoke = c.get<ActionInvoke>("action.invoke");
      c.get<ActionRegister>("action.register").register({
        name: "notes.jot",
        title: "Jot a note",
        input: { type: "object" },
        // Writes nothing itself: it makes an item through the map, after an await, as a box's plugin reads and calls back.
        run: async () => {
          await new Promise((r) => setTimeout(r, 5));
          const made = await invoke.invoke({ action: "items.create", input: { type: "work", title: "Jotted" }, authority: { of: "agent", basis: "notes" }, reason: "a note" });
          return made.ok ? (made.committed!.header as unknown as Json) : (made.refused as unknown as Json);
        },
      });
    },
  };
  const away = new Runtime();
  const theirs: Record<string, Plugin> = { remote: remote as Plugin, notes, calls };
  const plugin = new Loader(away, { base: BASE, import: async (u) => ({ default: theirs[u.slice(BASE.length, -3)] }) });
  await plugin.apply([{ id: "calls", plugin: "calls.ts" }, { id: "remote", plugin: "remote.ts", config: { url, name: "notes", closed: () => {} } }, { id: "notes", plugin: "notes.ts" }]);
  await away.settle();
  t.after(() => plugin.apply([]));
  const ctx = loader.fiber("probe")!.ctx;
  for (let i = 0; i < 250 && !ctx.get<ActionList>("action.list").list().some((a) => a.name === "notes.jot"); i++) await new Promise((r) => setTimeout(r, 20));

  const jot = (from: Context) => from.get<ActionInvoke>("action.invoke").invoke({ action: "notes.jot", input: {}, authority: { of: "agent", basis: "a test" }, reason: "a test" });
  // Asked by the plugin's agent for Pat (a view's call): the item it makes back on the map is its agent's, for Pat.
  const forPat = await jot(ctx.intercept({ actor: AGENT, for: PAT }));
  assert.ok(forPat.ok, JSON.stringify(forPat));
  const header = forPat.output as unknown as { actor: Actor; for?: Actor };
  assert.deepEqual([header.actor, header.for], [AGENT, PAT]);
  // Asked by Pat directly: for Pat too.
  const byPat = await jot(ctx.intercept({ actor: PAT }));
  assert.ok(byPat.ok, JSON.stringify(byPat));
  assert.deepEqual((byPat.output as unknown as { for?: Actor }).for, PAT);
  // Asked by the agent on its own: for no one, so its calls name no ask and are the agent's alone.
  const own = await jot(ctx.intercept({ actor: AGENT }));
  assert.ok(own.ok, JSON.stringify(own));
  assert.equal((own.output as unknown as { for?: Actor }).for, undefined);
});

test("an action asked of a plugin at a distance by a person's token agent reads what that agent sees: what it filed before, it finds again", async (t) => {
  let port = 0;
  const OLIVE: Actor = { id: "person:olive@example.org", kind: "person" };
  const SYNC: Actor = { id: "books-sync:olive@example.org", kind: "agent" };
  const AGENT: Actor = { id: "agent:plugin/me/tally", kind: "agent" };
  const modules: Record<string, Plugin> = { graph, action, types, work, record, actor, links, items, share, stub, probe, bridge: server as Plugin };
  const rt = new Runtime();
  const loader = new Loader(rt, { base: BASE, import: async (url) => ({ default: modules[url.slice(BASE.length, -3)] }) });
  await loader.apply([
    ...["graph", "action", "types", "work", "record", "actor", "links", "items", "stub", "probe"].map((id) => ({ id, plugin: `${id}.ts` })),
    // A map that enforces sight: Olive owns it, and no one else sees what isn't theirs.
    { id: "share", plugin: "share.ts", config: { owners: [OLIVE.id] } },
    { id: "bridge", plugin: "bridge.ts", config: { port: 0, onListen: (p: number) => (port = p), plugins: { wait: 5000 } } },
  ]);
  await rt.settle();
  t.after(() => loader.apply([]));
  const url = `http://127.0.0.1:${port}/`;
  // The plugin's side: reads through the bridge's /call as its agent, naming the ask it answers, as the bridge client does.
  const calls: Plugin = {
    id: "calls",
    apply(c: Context) {
      c.provide("graph.read", () => ({
        of: async (type: string) => {
          const a = asking();
          const r = await (await fetch(url + "call", { method: "POST", body: JSON.stringify({ key: "graph.read", method: "of", args: [type], actor: AGENT, ...(a ? { ask: a } : {}) }) })).json();
          if (r.error) throw new Error(r.error);
          return r.value;
        },
      }));
    },
  };
  // Files a work item once: it reads every one first, as Books reads every sale before it files one, and writes as its answer.
  const tally: Plugin = {
    id: "tally",
    inject: ["action.register", "graph.read"],
    apply(c: Context) {
      const g = c.get<GraphRead>("graph.read");
      c.get<ActionRegister>("action.register").register({
        name: "tally.file",
        title: "File the sale once",
        input: { type: "object" },
        run: async (_input: unknown, call: ActionContext) => {
          const seen = (await g.of("work")).items.filter((i) => i.fields.title === "Sale 1").length;
          if (!seen) call.write([["+", "i_sale1", "type", "work"], ["+", "i_sale1", "title", "Sale 1"], ["+", "i_sale1", "status", "current"]]);
          return { seen };
        },
      });
    },
  };
  const away = new Runtime();
  const theirs: Record<string, Plugin> = { remote: remote as Plugin, tally, calls };
  const plugin = new Loader(away, { base: BASE, import: async (u) => ({ default: theirs[u.slice(BASE.length, -3)] }) });
  await plugin.apply([{ id: "calls", plugin: "calls.ts" }, { id: "remote", plugin: "remote.ts", config: { url, name: "tally", closed: () => {} } }, { id: "tally", plugin: "tally.ts" }]);
  await away.settle();
  t.after(() => plugin.apply([]));
  const ctx = loader.fiber("probe")!.ctx;
  for (let i = 0; i < 250 && !ctx.get<ActionList>("action.list").list().some((a) => a.name === "tally.file"); i++) await new Promise((r) => setTimeout(r, 20));
  const invoke = (who: Actor, name: string, input: Json = {}) =>
    ctx.intercept({ actor: who }).get<ActionInvoke>("action.invoke").invoke({ action: name, input, authority: { of: who.kind === "person" ? "human" : "agent", basis: "a test" }, reason: "a test" });

  // Olive lends her token's agent her rights, as her first call through the host does (share.agent).
  const lent = await invoke(OLIVE, "share.agent", { client: "books-sync" });
  assert.ok(lent.ok, JSON.stringify(lent));
  // The agent files the sale through the map: none seen yet, so it is filed, and credited to the agent.
  const first = await invoke(SYNC, "tally.file");
  assert.ok(first.ok, JSON.stringify(first));
  assert.deepEqual(first.output, { seen: 0 });
  // Asked again the same way, the plugin reads it back with the agent's sight, so it files nothing twice.
  const again = await invoke(SYNC, "tally.file");
  assert.ok(again.ok, JSON.stringify(again));
  assert.deepEqual(again.output, { seen: 1 });
  // Its own agent, asking on its own, has only its own sight: the sale isn't its own, so it doesn't see it.
  const own = await invoke(AGENT, "tally.file");
  assert.ok(!own.ok || (own.output as { seen: number }).seen === 0, JSON.stringify(own));
});

// ---------------------------------------------------------------- a test map, as a team's map holds a plugin

test("a shared test map gives box.check, whose words refuse a change, and an undo is never asked", async () => {
  const map = await testMap([ferns], { shared: true });
  const added = await map.person.act("ferns.add", { title: "Polypody" });
  assert.ok(added.ok, JSON.stringify(added));
  const long = await map.person.act("items.create", { type: "ferns.fern", title: "A fern with a very long name" });
  assert.match(long.ok ? "" : long.refused.message, /20 characters at most/);
  assert.ok((await map.person.undo(added.change)).ok);
  assert.deepEqual(await map.unload(), []);
  await map.close();
});

test("a shared test map refuses a plugin that injects a key a team's map doesn't give at a distance", async () => {
  const greedy: Plugin = { id: "greedy", inject: ["graph.read", "slot.fill", "exchange.read"], apply() {} };
  await assert.rejects(testMap([greedy], { shared: true }), /greedy injects slot\.fill; greedy injects exchange\.read/);
  assert.ok(SHARED_KEYS.includes("box.check") && SHARED_KEYS.includes("action.invoke") && !SHARED_KEYS.includes("graph.stage"));
});

// ---------------------------------------------------------------- what the runner says

test("the runner says which keys keep a plugin from running at a distance", () => {
  const lines = entryLines(
    [
      { id: "remote", state: "active" },
      { id: "ferns", state: "active" },
      { id: "greedy", state: "inactive", missing: ["slot.fill", "graph.read"] },
      { id: "slow", state: "inactive", missing: ["box.check"] },
    ],
    ["ferns", "greedy", "slow"],
  );
  assert.equal(lines[0], "ferns: active");
  assert.match(lines[1]!, /^greedy: not running: it injects slot\.fill, which a team's map doesn't give/);
  assert.match(lines[1]!, /it injects slot\.fill, which/);
  assert.equal(lines[2], "slow: inactive (waiting for box.check)");
  assert.equal(lines.length, 3);
});

// ---------------------------------------------------------------- what plugins check says

function folder(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmp, "f-"));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  return dir;
}

test("a box view imports only its own files, /@box/frame.js and /@box/ui.js; the client is imported for its types only", async () => {
  const manifest = JSON.stringify({ name: "ferns", server: [{ id: "ferns", plugin: "server.ts" }], box: [{ name: "ferns", slot: "center", title: "Ferns", src: "box/ferns.html" }] });
  const fine = folder({
    "archipelago.json": manifest,
    "server.ts": `import type { BoxCheck } from "archipelago/sdk/remote.ts";\nimport type { Plugin } from "archipelago/sdk/plugin.ts";`,
    "box/ferns.html": "<script type=module src=ferns.js></script>",
    "box/ferns.js": `import { call } from "/@box/frame.js";\nimport { page } from "/@box/ui.js";\nimport { more } from "./more.js";`,
    "box/more.js": "export const more = 1;",
  });
  assert.deepEqual(await checkFolder(fine, core), []);

  const bad = folder({
    "archipelago.json": manifest,
    "server.ts": `import remote from "archipelago/sdk/remote.ts";`,
    "box/ferns.html": "",
    "box/ferns.js": `import { html } from "archipelago/sdk/page.ts";\nimport "node:fs";\nimport "../server.ts";`,
  });
  const found = await checkFolder(bad, core);
  assert.equal(found.length, 4, found.join("\n"));
  assert.match(found[0]!, /^box\/ferns\.js:1: archipelago\/sdk\/page\.ts: a box view imports only its own files, in its box's folder, \/@box\/frame\.js and \/@box\/ui\.js/);
  assert.match(found[1]!, /^box\/ferns\.js:2: node:fs: a box view/);
  assert.match(found[2]!, /^box\/ferns\.js:3: \.\.\/server\.ts: a box view/);
  assert.match(found[3]!, /^server\.ts:1: archipelago\/sdk\/remote\.ts is the bridge's client.*import its types only/);
});

test("check takes a box that compiles WebAssembly, and refuses a wasm that isn't true or false", async () => {
  const files = (wasm: unknown) => ({
    "archipelago.json": JSON.stringify({ name: "typst", box: [{ name: "doc", slot: "center", title: "Document", src: "box/doc.html", wasm }] }),
    "box/doc.html": "<script type=module src=doc.js></script>",
    "box/doc.js": `import { call } from "/@box/frame.js";
import { bytes } from "./compiler.js";`,
    "box/compiler.js": "export const bytes = new Uint8Array([0, 97, 115, 109]);",
  });
  assert.deepEqual(await checkFolder(folder(files(true)), core), []);
  await assert.rejects(checkFolder(folder(files("yes")), core), /wasm is true or false/);
});

test("check takes a box that gives files, and refuses a download that isn't true or false", async () => {
  const files = (download: unknown) => ({
    "archipelago.json": JSON.stringify({ name: "pdf", box: [{ name: "doc", slot: "center", title: "Document", src: "box/doc.html", download }] }),
    "box/doc.html": "<script type=module src=doc.js></script>",
    "box/doc.js": `import { call } from "/@box/frame.js";`,
  });
  assert.deepEqual(await checkFolder(folder(files(true)), core), []);
  await assert.rejects(checkFolder(folder(files("yes")), core), /download is true or false/);
});

test("check takes a box that opens links, and refuses a links that isn't true or false", async () => {
  const files = (links: unknown) => ({
    "archipelago.json": JSON.stringify({ name: "refs", box: [{ name: "guide", slot: "center", title: "Guide", src: "box/guide.html", links }] }),
    "box/guide.html": "<script type=module src=guide.js></script>",
    "box/guide.js": `import { call } from "/@box/frame.js";`,
  });
  assert.deepEqual(await checkFolder(folder(files(true)), core), []);
  await assert.rejects(checkFolder(folder(files("yes")), core), /links is true or false/);
});

test("check notes a colour or a typeface of a plugin's own, in a sheet, a page or a string, and leaves tokens, comments and tests alone", async () => {
  const dir = folder({
    "archipelago.json": JSON.stringify({ name: "ferns", box: [{ name: "ferns", slot: "center", title: "Ferns", src: "box/ferns.html" }] }),
    "box/ferns.html": `<!-- #fff in a comment --><p style="color:#ff0000">x</p>`,
    "box/ferns.css": "/* rgb(1,2,3) */\n.a { color: var(--fg); font-family: var(--font); }\n.b { font-family: Georgia, serif; }",
    "view.ts": "// #abcdef in a comment\nconst css = `.x { background: rgba(0,0,0,.5); }`;\nconst id = 'issue #12';\nexport default css + id;",
    "test/view.test.ts": "const c = '#000';",
  });
  const notes = await styleNotes(dir);
  assert.deepEqual(notes.map((n) => n.split(": ")[0]), ["box/ferns.css:3", "box/ferns.html:1", "view.ts:2"], notes.join("\n"));
  assert.match(notes.join("\n"), /#ff0000.*tokens/);
  assert.deepEqual(await styleNotes(folder({ "archipelago.json": JSON.stringify({ name: "ok" }), "v.ts": "const s = 'color: var(--pick)';" })), []);
});
