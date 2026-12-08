/**
 * The mcp plugin's own machinery: the index `recall` searches, kept live as
 * types come and go, and reads made as the run's agent. The memory tools
 * themselves are tested in memory.test.ts.
 */
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { ActionInvoke } from "../spec/action.ts";
import type { AgentNode, AgentRun, AgentTree } from "../spec/agent.ts";
import type { Dispose } from "../spec/common.ts";
import type { ExchangeRead } from "../spec/exchange.ts";
import type { GraphRead, GraphWatch } from "../spec/graph.ts";
import type { TypesDefine } from "../spec/types.ts";
import { Runtime, type Context, type Plugin } from "../runtime/core.ts";
import { Loader, type Entry } from "../runtime/loader.ts";
import action from "../plugins/action/index.ts";
import actor from "../plugins/actor/index.ts";
import agent from "../plugins/agent/index.ts";
import exchange from "../plugins/exchange/index.ts";
import graph from "../plugins/graph/index.ts";
import history from "../plugins/history/index.ts";
import items from "../plugins/items/index.ts";
import links from "../plugins/links/index.ts";
import mcp from "../plugins/mcp/index.ts";
import type { McpHost, ToolDef } from "../plugins/mcp/host.ts";
import question from "../plugins/question/index.ts";
import record from "../plugins/record/index.ts";
import schema from "../plugins/schema/index.ts";
import types from "../plugins/types/index.ts";
import words from "../plugins/words/index.ts";
import interchange from "../plugins/interchange/index.ts";
import work from "../plugins/work/index.ts";

const BASE = "mem:/plugins/";
const RUN = "run-1";
const AGENT = { id: "claude-code", kind: "agent" as const };

/** A host as an adapter would be: it serves what is added, and gives each call the run. */
function hostPlugin(served: Map<string, ToolDef>): Plugin {
  return {
    id: "host",
    inject: ["agent.run", "action.invoke"],
    apply(ctx: Context) {
      ctx.provide<McpHost>("mcp.host", (_c, from) => ({
        harness: "test",
        place: (t) => `tool:mcp__archipelago__${t}`,
        add(def): Dispose {
          return from.effect(() => {
            served.set(def.name, def);
            return () => served.delete(def.name);
          });
        },
      }));
    },
  };
}

const probe: Plugin = { id: "probe", inject: ["graph.read", "exchange.read", "agent.tree", "agent.node", "action.invoke", "types.define"], apply() {} };

/** Stands before the graph for mcp: holds one of its reads open when asked, and counts the watches it has. */
function gatePlugin() {
  const watches = new Set<object>();
  let held: { name: "now" | "of"; reached: () => void; go: Promise<void> } | undefined;
  const pass = async (name: "now" | "of") => {
    if (held?.name !== name) return;
    const { reached, go } = held;
    held = undefined;
    reached();
    await go;
  };
  const plugin: Plugin = {
    id: "gate",
    inject: ["graph.read", "graph.watch"],
    apply(ctx: Context) {
      const read = ctx.get<GraphRead>("graph.read");
      const live = ctx.get<GraphWatch>("graph.watch");
      ctx.provide<GraphRead>("graph.read", (caller) =>
        caller.plugin !== "mcp" ? read : { ...read, now: () => pass("now").then(() => read.now()), of: (type, page) => pass("of").then(() => read.of(type, page)) },
      );
      ctx.provide<GraphWatch>("graph.watch", (caller, from) => ({
        watch: (filter, on): Dispose =>
          from.effect(() => {
            const w = {};
            const stop = live.watch(filter, on);
            if (caller.plugin === "mcp") watches.add(w);
            return () => {
              watches.delete(w);
              return stop();
            };
          }),
      }));
    },
  };
  /** Holds mcp's next such read: `reached` resolves once it is waiting; `release` lets it go on, `fail` fails it. */
  const hold = (name: "now" | "of") => {
    let reached!: () => void;
    let release!: () => void;
    let fail!: (err: Error) => void;
    const at = new Promise<void>((ok) => (reached = ok));
    held = { name, reached, go: new Promise<void>((ok, no) => ((release = ok), (fail = no))) };
    return { reached: at, release, fail };
  };
  return { plugin, watches, hold };
}

/** Defines a type while it is loaded, so loading it has mcp read the map again. */
const extra: Plugin = {
  id: "extra",
  inject: ["types.define"],
  apply(ctx: Context) {
    ctx.get<TypesDefine>("types.define").base({ name: "extra", statuses: { open: ["open"], closed: [] }, fields: {} });
  },
};

/** Defines several types at once, as a plugin with a few of its own does. */
const several: Plugin = {
  id: "several",
  inject: ["types.define"],
  apply(ctx: Context) {
    for (const name of ["one", "two", "three", "four", "five"]) ctx.get<TypesDefine>("types.define").base({ name, statuses: { open: ["open"], closed: [] }, fields: {} });
  },
};

const ticks = () => new Promise((r) => setTimeout(r, 20));

async function setup(first: Plugin[] = []) {
  const dir = await mkdtemp(join(tmpdir(), "mcp-"));
  const served = new Map<string, ToolDef>();
  const modules: Record<string, Plugin> = {
    graph, action, types, work, question, record, actor, links, items, schema, history, exchange, agent, words, host: hostPlugin(served), mcp, probe, interchange, extra, several,
    ...Object.fromEntries(first.map((p) => [p.id, p])),
  };
  const rt = new Runtime();
  const errors: unknown[] = [];
  rt.onError = (_f, e) => errors.push(e);
  const loader = new Loader(rt, { base: BASE, import: async (url) => ({ default: modules[url.slice(BASE.length, -3)] }) });
  const tree: Entry[] = [...first.map((p) => p.id), "graph", "action", "types", "work", "question", "record", "actor", "links", "items", "schema", "history", "exchange", "agent", "words", "host", "mcp", "probe", "interchange"].map(
    (id) => ({ id, plugin: `${id}.ts`, ...(id === "history" ? { config: { store: { dir } } } : {}) }),
  );
  await loader.apply(tree);
  await rt.settle();
  const runCtx = () => loader.fiber("host")!.ctx.intercept({ actor: AGENT, run: RUN });
  const toolRun = () => ({ run: RUN, actor: AGENT, agent: runCtx().get<AgentRun>("agent.run"), invoke: runCtx().get<ActionInvoke>("action.invoke") });
  await toolRun().agent.begin({ run: RUN, agent: AGENT, harness: "test", reaches: [] });
  const call = async (name: string, args: object) => {
    const out = await served.get(name)!.call(args as never, toolRun());
    let json: any;
    try {
      json = out.isError ? undefined : JSON.parse(out.text);
    } catch {}
    return { ...out, json };
  };
  const p = loader.fiber("probe")!.ctx;
  return {
    rt,
    entries: tree,
    loader,
    errors,
    served,
    call,
    graph: () => p.get<GraphRead>("graph.read"),
    exchange: () => p.get<ExchangeRead>("exchange.read"),
    define: () => p.get<TypesDefine>("types.define"),
    tree: () => p.get<AgentTree>("agent.tree"),
    node: () => p.get<AgentNode>("agent.node"),
    agent: () => toolRun().agent,
    invoke: () => p.intercept({ actor: { id: "person:owner", kind: "person" } }).get<ActionInvoke>("action.invoke"),
    /** An action, as the map's owner calls it: its output, or a throw with the refusal. */
    async act(action: string, input: object) {
      const out = await p.intercept({ actor: { id: "person:owner", kind: "person" } }).get<ActionInvoke>("action.invoke").invoke<any>({ action, input: input as never, authority: { of: "human", basis: "test" }, reason: "test" });
      if (!out.ok) throw new Error(`${out.refused.code}: ${out.refused.message}`);
      return out.output;
    },
    async close() {
      await loader.apply([]);
      await rm(dir, { recursive: true, force: true });
    },
  };
}

test("recall finds a node item moved to a record by its title: the index reads it whole", async () => {
  const s = await setup();
  try {
    const node = (await s.act("words.add", { title: "Moved rule", at: ["tool:Bash"], words: "Its words." })).node as string;
    assert.deepEqual((await s.call("recall", { find: "moved" })).json.items, [], "a node item isn't a type recall shows");
    const facts = [["-", node, "type", "node"], ["+", node, "type", "record"], ["-", node, "words", "Its words."], ["-", node, "at", ["tool:Bash"]], ["-", node, "kind", "reflex"], ["+", node, "kind", "rule"], ["+", node, "note", "Its words."], ["+", node, "status", "current"]];
    await s.act("interchange.import", { facts });
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual((await s.call("recall", { find: "moved" })).json.items.map((i: any) => [i.id, i.title]), [[node, "Moved rule"]]);
  } finally {
    await s.close();
  }
});

test("unloading the whole tree reports nothing, though the types leave while mcp does", async () => {
  const gate = gatePlugin();
  const s = await setup([gate.plugin]);
  try {
    assert.ok(gate.watches.size > 0, "it watched the graph");
    assert.deepEqual(s.errors, []);
  } finally {
    await s.close();
  }
  await ticks();
  assert.deepEqual(s.errors, []);
  assert.equal(gate.watches.size, 0);
});

for (const read of ["now", "of"] as const) {
  test(`mcp unloaded while it reads the map again (graph.${read}) watches nothing after, and reports nothing`, async () => {
    const gate = gatePlugin();
    const s = await setup([gate.plugin]);
    try {
      const held = gate.hold(read);
      await s.loader.apply([...s.entries, { id: "extra", plugin: "extra.ts" }]);
      await held.reached;
      await s.loader.apply(s.entries.filter((e) => e.id !== "mcp"));
      await s.rt.settle();
      held.release();
      await ticks();
      assert.deepEqual(s.errors, []);
      assert.equal(gate.watches.size, 0);
    } finally {
      await s.close();
    }
  });

  test(`mcp reloaded while it reads the map again (graph.${read}) has only the new load's watches`, async () => {
    const gate = gatePlugin();
    const s = await setup([gate.plugin]);
    try {
      const held = gate.hold(read);
      await s.loader.apply([...s.entries, { id: "extra", plugin: "extra.ts" }]);
      await held.reached;
      await s.loader.fiber("mcp")!.update({});
      await ticks();
      const now = [...gate.watches];
      assert.ok(now.length > 0, "the new load watches the graph");
      held.release();
      await ticks();
      assert.deepEqual([...gate.watches], now, "the old load's read added none");
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });
}

test("types that come and go together leave mcp no more watches than it had", async () => {
  const gate = gatePlugin();
  const s = await setup([gate.plugin]);
  try {
    const had = gate.watches.size;
    for (let i = 0; i < 3; i++) {
      await s.loader.apply([...s.entries, { id: "several", plugin: "several.ts" }]);
      await ticks();
      assert.equal(gate.watches.size, had, "once the types came");
      await s.loader.apply(s.entries);
      await ticks();
      assert.equal(gate.watches.size, had, "once they went");
    }
    assert.deepEqual(s.errors, []);
  } finally {
    await s.close();
  }
});

/** With an item of `several`'s type five, and mcp's read of the map for `extra` held while `several` comes back. */
async function changedMidRead() {
  const gate = gatePlugin();
  const s = await setup([gate.plugin]);
  const more = [...s.entries, { id: "several", plugin: "several.ts" }];
  await s.loader.apply(more);
  await ticks();
  await s.act("items.create", { type: "five", title: "Kept five" });
  await s.loader.apply(s.entries);
  await ticks();
  const held = gate.hold("of");
  await s.loader.apply([...s.entries, { id: "extra", plugin: "extra.ts" }]);
  await held.reached;
  await s.loader.apply([...more, { id: "extra", plugin: "extra.ts" }]);
  await ticks();
  return { ...s, held, found: async () => (await s.call("recall", { find: "kept" })).json.items.map((i: any) => i.title) };
}

test("types that change while mcp reads the map are in its copy once it is done", async () => {
  const s = await changedMidRead();
  try {
    s.held.release();
    await ticks();
    assert.deepEqual(await s.found(), ["Kept five"], "the earlier read's types didn't replace the later ones");
    assert.deepEqual(s.errors, []);
  } finally {
    await s.close();
  }
});

test("a read of the map that fails after the types changed again is read again, not reported", async () => {
  const s = await changedMidRead();
  try {
    s.held.fail(new Error("read failed"));
    await ticks();
    assert.deepEqual(await s.found(), ["Kept five"]);
    assert.deepEqual(s.errors, []);
  } finally {
    await s.close();
  }
});

test("a read of the map that fails is reported, and the next change of types reads it again", async () => {
  const gate = gatePlugin();
  const s = await setup([gate.plugin]);
  try {
    const held = gate.hold("now");
    await s.loader.apply([...s.entries, { id: "extra", plugin: "extra.ts" }]);
    await held.reached;
    held.fail(new Error("read failed"));
    await ticks();
    assert.deepEqual(s.errors.map((e) => (e as Error).message), ["read failed"]);
    const again = gate.hold("now");
    await s.loader.apply(s.entries);
    await again.reached;
    again.release();
    await ticks();
    assert.equal(s.errors.length, 1);
  } finally {
    await s.close();
  }
});

test("recall reads the map as the run's agent, not as the mcp plugin", async () => {
  // Stands before the graph and notes who each of mcp's get calls is for (`caller.as`, the database's app.actor).
  const told: string[] = [];
  const witness: Plugin = {
    id: "witness",
    inject: ["graph.read", "graph.watch"],
    apply(ctx: Context) {
      const read = ctx.get<GraphRead>("graph.read");
      ctx.provide<GraphRead>("graph.read", (caller) => (caller.plugin !== "mcp" ? read : { ...read, get: (ids) => (told.push(caller.as), read.get(ids)) }));
      ctx.provide<GraphWatch>("graph.watch", () => ctx.get<GraphWatch>("graph.watch"));
    },
  };
  const s = await setup([witness]);
  try {
    const made = await s.invoke().invoke({ action: "items.create", input: { type: "work", title: "Paint the shed" }, authority: { of: "human", basis: "test" }, reason: "a thing to find" });
    assert.ok(made.ok);
    const id = (made.output as { id: string }).id;
    await ticks();
    told.length = 0;
    const got = await s.call("recall", { ids: [id] });
    assert.equal(got.json.items[0].title, "Paint the shed");
    const found = await s.call("recall", { find: "shed" });
    assert.deepEqual(found.json.items.map((i: { id: string }) => i.id), [id]);
    assert.ok(told.length >= 2);
    assert.deepEqual([...new Set(told)], [AGENT.id]);
  } finally {
    await s.close();
  }
});
