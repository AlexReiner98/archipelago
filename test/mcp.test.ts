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
import mcp, { DESCRIPTIONS, GET_MAX } from "../plugins/mcp/index.ts";
import type { McpHost, ToolDef } from "../plugins/mcp/host.ts";
import question from "../plugins/question/index.ts";
import record from "../plugins/record/index.ts";
import schema from "../plugins/schema/index.ts";
import types from "../plugins/types/index.ts";
import words from "../plugins/words/index.ts";
import interchange from "../plugins/interchange/index.ts";
import work from "../plugins/work/index.ts";
import { check, fixIn } from "../plugins/action/input.ts";
import { LIMITS } from "../plugins/code/index.ts";
import { describe, DESCRIPTION_MAX, typeOf } from "../plugins/code/sdk.ts";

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
    async close() {
      await loader.apply([]);
      await rm(dir, { recursive: true, force: true });
    },
  };
}

test("six tools (and the three memory tools beside them), each of the six described by a node at its place that the words plugin says and words.set refines", async () => {
  const s = await setup();
  try {
    assert.deepEqual([...s.served.keys()], ["hear", "act", "get", "query", "tell", "run", "recall", "remember", "forget"]);
    const described = s.tree().nodes().filter((n) => n.kind === "tool_text");
    assert.deepEqual(described.map((n) => n.at[0]).sort(), Object.keys(DESCRIPTIONS).map((t) => `tool:mcp__archipelago__${t}`).sort());
    assert.equal(await s.served.get("get")!.description(), DESCRIPTIONS.get);
    assert.match(await s.served.get("act")!.description(), /Declared now: .*items\.create.*history\.undo/);
    for (const d of Object.values(DESCRIPTIONS)) assert.ok(d.length <= 240, `short: ${d}`);

    const getNode = described.find((n) => n.at[0] === "tool:mcp__archipelago__get")!;
    const set = await s.invoke().invoke({ action: "words.set", input: { node: getNode.source!, words: "Items by id." }, authority: { of: "human", basis: "test" }, reason: "shorter" });
    assert.ok(set.ok);
    assert.equal(await s.served.get("get")!.description(), "Items by id.");

    // Said where the agent is about to call it, so the verdicts judge it.
    const heard = await s.call("hear", { place: "tool:mcp__archipelago__get" });
    assert.equal(heard.text, "Items by id.");

    // Loaded again, it finds its nodes rather than making more.
    const tree = s.loader.status().map((e) => ({ id: e.id, plugin: `${e.id}.ts` }));
    await s.loader.apply(tree.filter((e) => e.id !== "mcp"));
    assert.equal(s.served.size, 0, "its tools go when it unloads");
    await s.loader.apply(tree);
    assert.equal(s.served.size, 9);
    assert.equal(s.tree().nodes().filter((n) => n.kind === "tool_text").length, 6, "no second set of nodes");
    assert.equal(await s.served.get("get")!.description(), "Items by id.");
    assert.deepEqual(s.errors, []);
  } finally {
    await s.close();
  }
});

test("act writes through declared actions, shows what one takes, and undo takes a change back", async () => {
  const s = await setup();
  try {
    const shown = await s.call("act", { action: "items.create" });
    assert.deepEqual(shown.json.input.required, ["type", "title"]);
    const made = await s.call("act", { action: "items.create", input: { type: "work", title: "Serve the map" }, reason: "test" });
    const id = made.json.output.id;
    const [item] = await s.graph().get([id]);
    assert.equal(item!.fields.status, "todo");
    const refused = await s.call("act", { action: "items.set", input: { id, fields: { status: "built" } } });
    assert.equal(refused.isError, true);
    assert.match(refused.text, /todo, doing, done, dropped/);
    const flat = await s.call("act", { action: "items.set", input: { id, status: "doing" } });
    assert.match(flat.text, /\/fields wants an object: it is required\. It takes: \{"id":.*"fields":/, "a misshapen input is told the shape");
    const fix = fixIn(flat.text)!;
    assert.deepEqual(fix.fix, [{ path: "/fields", expected: "an object: it is required", example: {} }], "and how to fix it, on its own line");
    assert.deepEqual(fix.input, { id, status: "doing", fields: {} });
    const undone = await s.call("act", { action: "history.undo", input: { change: made.json.change }, reason: "test" });
    assert.ok(!undone.isError, undone.text);
    assert.deepEqual(await s.graph().get([id]), [null]);
    assert.match((await s.call("act", { action: "nope.nothing" })).text, /No action nope\.nothing/);
  } finally {
    await s.close();
  }
});

test("each kind of refusal is a node, said at the tool's result when the result holds it, and reworded like any other", async () => {
  const s = await setup();
  try {
    const made = await s.call("act", { action: "items.create", input: { type: "work", title: "A task" }, reason: "test" });
    const id = made.json.output.id;
    const wrong = await s.call("act", { action: "items.set", input: { id, fields: { status: "built" } } });
    const flat = await s.call("act", { action: "items.set", input: { id, status: "doing" } });
    await s.call("act", { action: "items.set", input: { id, status: "done" } });
    const codeOf = (text: string) => /^Refused \((.+?)\)/.exec(text)![1]!;
    const codes = [codeOf(wrong.text), codeOf(flat.text)];
    assert.equal(codes[1], "action.input");
    await new Promise((r) => setTimeout(r, 20));
    const nodes = s.tree().nodes().filter((n) => n.title.startsWith("Refused: "));
    assert.deepEqual(nodes.map((n) => n.title).sort(), [...new Set(codes)].map((c) => `Refused: ${c}`).sort(), "one node per code, the same code twice makes none");
    for (const n of nodes) {
      assert.deepEqual(n.at, ["tool_result:mcp__archipelago__*"]);
      assert.equal(n.kind, n.title.includes("schema.") ? "schema_check" : "rule");
    }

    // Said only where a result holds its refusal.
    const at = (input: string) => s.agent().reach({ run: RUN, places: ["tool_result:mcp__archipelago__act"], time: new Date().toISOString(), input });
    const said = await at(flat.text);
    assert.deepEqual(said.said.map((x) => x.node), [nodes.find((n) => n.title === "Refused: action.input")!.id]);
    assert.match(said.said[0]!.text, /fix line names each path/);
    assert.deepEqual((await at('{"output":{"id":"x"}}')).said, []);

    const input = nodes.find((n) => n.title === "Refused: action.input")!;
    const set = await s.invoke().invoke({ action: "words.set", input: { node: input.source!, words: "Give every field the action takes." }, authority: { of: "human", basis: "test" }, reason: "reword" });
    assert.ok(set.ok);
    assert.equal((await at(flat.text)).said[0]!.text, "Give every field the action takes.");
    assert.deepEqual(s.errors, []);
  } finally {
    await s.close();
  }
});

test("get and query read every base the same way, bounded, with walks along links", async () => {
  const s = await setup();
  try {
    const make = async (type: string, title: string, part_of?: string) =>
      (await s.call("act", { action: "items.create", input: { type, title, ...(part_of ? { part_of } : {}) } })).json.output.id as string;
    const hub = await make("work", "Track three");
    const task = await make("work", "Serve the map", hub);
    const q = await make("question", "Which tools?", task);
    const r = await make("record", "Ten old tools", q);
    const who = await make("actor", "Owner");
    await s.call("act", { action: "items.link", input: { type: "waits_on", from: task, to: who, fields: { for: "a look" } } });

    const got = await s.call("get", { ids: [task, "i_none"] });
    const t = got.json.items[0];
    assert.equal(t.base, "work");
    assert.equal(t.title, "Serve the map");
    assert.deepEqual(got.json.missing, ["i_none"]);
    const waits = t.links.find((l: any) => l.type === "waits_on");
    assert.deepEqual([waits.to.id, waits.to.title, waits.for], [who, "Owner", "a look"]);
    assert.ok(t.links.some((l: any) => l.type === "part_of" && l.from?.id === q));

    const inside = await s.call("query", { find: `in:${hub}` });
    assert.deepEqual(inside.json.items.map((i: any) => i.title).sort(), ["Serve the map", "Ten old tools", "Track three", "Which tools?"]);
    assert.equal(inside.json.links.length, 3);
    assert.deepEqual((await s.call("query", { find: "type:question" })).json.items.map((i: any) => i.id), [q]);
    assert.deepEqual((await s.call("query", { find: "tools" })).json.items.length, 2);
    const walked = await s.call("query", { find: `id:${r}`, walk: { over: "part_of", dir: "out", steps: 2 } });
    assert.deepEqual(walked.json.items.map((i: any) => i.id), [r, q, task]);
    const limited = await s.call("query", { find: "is:open", limit: 2 });
    assert.equal(limited.json.items.length, 2);
    assert.equal(limited.json.more, 3);

    // Why nothing: the words no title holds; the description names the term and the answer.
    const none = await s.call("query", { find: "tools zebra" });
    assert.deepEqual([none.json.items, none.json.missing], [[], ["zebra"]]);
    assert.equal((await s.call("query", { find: "tools" })).json.missing, undefined);
    assert.match(String(DESCRIPTIONS.query), /as_of:<date>/);
    assert.match(String(DESCRIPTIONS.query), /missing/);

    // as_of:<date>: a record true then, by its world-time fields.
    await s.call("act", { action: "items.set", input: { id: r, fields: { as_of: "2020-01-01", valid_to: "2022-01-01" } } });
    assert.deepEqual((await s.call("query", { find: "as_of:2021-06-01" })).json.items.map((i: any) => i.id), [r]);
    const after = await s.call("query", { find: "as_of:2023-01-01" });
    assert.deepEqual([after.json.items, after.json.empty_by], [[], "as_of:2023-01-01"]);
  } finally {
    await s.close();
  }
});

test("what get and query answer fits their outputSchema, which the code tool's description says whole", async () => {
  const s = await setup();
  try {
    const make = async (type: string, title: string, part_of?: string) =>
      (await s.call("act", { action: "items.create", input: { type, title, ...(part_of ? { part_of } : {}) } })).json.output.id as string;
    const hub = await make("work", "Track three");
    const task = await make("work", "Serve the map", hub);
    const who = await make("actor", "Owner");
    const link = (await s.call("act", { action: "items.link", input: { type: "waits_on", from: task, to: who, fields: { for: "a look" } } })).json.output.id as string;
    for (let i = 0; i < GET_MAX; i++) await make("work", `Part ${i}`, hub);

    /** A call's answer, once it fits its schema and has no key the schema doesn't give, except where it says there are more. */
    const fit = async (name: string, args: object) => {
      const { json } = await s.call(name, args);
      const schema = s.served.get(name)!.outputSchema!;
      const strict = JSON.parse(JSON.stringify(schema), (_k, v) => (v && typeof v === "object" && v.type === "object" && v.additionalProperties === undefined ? { ...v, additionalProperties: false } : v));
      assert.deepEqual(check(strict, json)?.fix, undefined, `${name} ${JSON.stringify(args)}`);
      return json;
    };
    const got = await fit("get", { ids: [task, hub, link, "i_none"] });
    assert.deepEqual([got.items[0].title, got.items[1].more_links, got.items[2].from, got.missing], ["Serve the map", true, task, ["i_none"]], "each kind of answer is one that was checked");
    assert.equal((await fit("get", { ids: [task], links: false })).items[0].links, undefined);
    assert.ok((await fit("query", { find: `in:${hub}`, limit: 2 })).more > 0);
    assert.ok((await fit("query", { find: `id:${task}`, walk: {} })).links.length > 0);
    assert.deepEqual((await fit("query", { find: "zebra" })).missing, ["zebra"]);
    assert.equal((await fit("query", { find: "as_of:1990-01-01" })).empty_by, "as_of:1990-01-01");

    const tools = ["get", "query"].map((name) => s.served.get(name)!);
    const text = describe(tools, LIMITS);
    assert.ok(text.length <= DESCRIPTION_MAX, `${text.length} characters`);
    for (const tool of tools) assert.ok(text.includes(`Promise<${typeOf(tool.outputSchema)}>`), `${tool.name}'s output, not made simpler`);
    assert.match(text, /& \{ \[key: string\]: Json \}/, "an item's own fields, such as its title");
    // Written out, so a limit on how deep types go can't cut both sides alike.
    const end = "{ id: string; type?: string; title?: (string | null); status?: string }";
    assert.ok(text.includes(`to?: ${end}; from?: ${end}`), "the item at a link's other end, whole");
    assert.ok(text.includes("items: { id: string; type: string; title: (string | null); status?: string }[]"), "what query finds, whole");
  } finally {
    await s.close();
  }
});

test("tell keeps what the agent concluded as a record about its items, in one change set; replaces supersedes", async () => {
  const s = await setup();
  try {
    const task = (await s.call("act", { action: "items.create", input: { type: "work", title: "Serve the map" } })).json.output.id;
    const first = await s.call("tell", { said: "Six tools are enough.", about: [task] });
    assert.ok(!first.isError, first.text);
    const [rec] = await s.graph().get([first.json.id]);
    assert.deepEqual([rec!.type, rec!.fields.status, rec!.fields.title, rec!.fields.kind], ["record", "current", "Six tools are enough.", "said"]);
    const about = (await s.graph().links(task, { type: "about", dir: "in" })).items;
    assert.deepEqual(about.map((l) => l.from), [first.json.id]);

    const second = await s.call("tell", { said: "Six tools, one of them act.", about: [task], replaces: first.json.id });
    assert.equal((await s.graph().get([first.json.id]))[0]!.fields.status, "superseded");
    const entry = await s.call("act", { action: "history.get", input: { change: second.json.change } });
    assert.equal(entry.json.output.header.run, RUN, "said in the run, as the agent");
    assert.match((await s.call("tell", { said: "x", about: ["i_none"] })).text, /no item i_none/);
  } finally {
    await s.close();
  }
});

/** The links of `kind` (any, absent) from `from` to `to`. */
async function between(s: Awaited<ReturnType<typeof setup>>, from: string, to: string) {
  return (await s.graph().links(from, { dir: "out" })).items.filter((l) => l.to === to).map((l) => l.type);
}

test("tell's replaces links the new record to the old with supersedes, not about, and one undo takes it all back", async () => {
  const s = await setup();
  try {
    const task = (await s.call("act", { action: "items.create", input: { type: "work", title: "Serve the map" } })).json.output.id;
    const old = (await s.call("tell", { said: "Six tools are enough.", about: [task] })).json.id;
    // Named in about as well: still the one link.
    const next = await s.call("tell", { said: "Six tools, one of them act.", about: [task, old], replaces: old });
    assert.ok(!next.isError, next.text);
    assert.deepEqual(await between(s, next.json.id, old), ["supersedes"], "from the new record to the old");
    assert.deepEqual(await between(s, old, next.json.id), []);
    assert.deepEqual(await between(s, next.json.id, task), ["about"]);

    // An agent follows it from the old record to what replaced it.
    const walked = (await s.call("query", { find: `id:${old}`, walk: { over: "supersedes", dir: "in", steps: 1 } })).json;
    assert.ok(walked.items.some((i: { id: string }) => i.id === next.json.id));

    const undone = await s.call("act", { action: "history.undo", input: { change: next.json.change } });
    assert.ok(!undone.isError, undone.text);
    assert.equal((await s.graph().get([old]))[0]!.fields.status, "current");
    assert.ok(!(await s.graph().get([next.json.id]))[0]);
    assert.deepEqual((await s.graph().links(old, { type: "supersedes", dir: "both" })).items, []);
  } finally {
    await s.close();
  }
});

test("a full about list doesn't cost tell its supersedes link, or its check of what it replaces", async () => {
  const s = await setup();
  try {
    const about: string[] = [];
    for (let i = 0; i < GET_MAX; i++) about.push((await s.call("act", { action: "items.create", input: { type: "work", title: `Part ${i}` } })).json.output.id);
    const old = (await s.call("tell", { said: "Before." })).json.id;
    const next = await s.call("tell", { said: "After.", about, replaces: old });
    assert.ok(!next.isError, next.text);
    assert.deepEqual(await between(s, next.json.id, old), ["supersedes"]);
    assert.equal((await s.graph().links(next.json.id, { type: "about", dir: "out" }, { limit: 100 })).items.length, GET_MAX);
    assert.match((await s.call("tell", { said: "After.", about, replaces: "i_none" })).text, /mcp\.missing.*no item i_none/);
  } finally {
    await s.close();
  }
});

test("tell replaces only a record, or a flavour of one, and a refusal writes nothing", async () => {
  const s = await setup();
  try {
    const task = (await s.call("act", { action: "items.create", input: { type: "work", title: "Serve the map" } })).json.output.id;
    const records = async () => (await s.call("query", { find: "type:record" })).json.items.length;
    const before = await records();
    assert.match((await s.call("tell", { said: "Not a record.", replaces: task })).text, /mcp\.replaces.*work/);
    assert.match((await s.call("tell", { said: "Nothing there.", replaces: "i_none" })).text, /mcp\.missing.*no item i_none/);
    assert.equal(await records(), before);
    assert.equal((await s.graph().get([task]))[0]!.fields.status, "todo");

    s.define().flavour({ name: "measurement", base: "record", fields: {} });
    const old = (await s.call("act", { action: "items.create", input: { type: "measurement", title: "12 ms" } })).json.output.id;
    const next = await s.call("tell", { said: "It is 9 ms.", replaces: old });
    assert.ok(!next.isError, next.text);
    assert.deepEqual(await between(s, next.json.id, old), ["supersedes"]);
  } finally {
    await s.close();
  }
});

test("a chain of replacements can't loop, by a link or by a merge", async () => {
  const s = await setup();
  try {
    const a = (await s.call("tell", { said: "First." })).json.id;
    const b = (await s.call("tell", { said: "Second.", replaces: a })).json.id;
    const c = (await s.call("tell", { said: "Third.", replaces: b })).json.id;
    const loop = await s.call("act", { action: "items.link", input: { type: "supersedes", from: a, to: c } });
    assert.match(loop.text, /would close a loop|schema\.cycle/);
    // c supersedes b supersedes a: c and a as one would supersede b and be superseded by it.
    const merged = await s.call("act", { action: "items.merge", input: { keep: c, drop: a } });
    assert.match(merged.text, /would close a loop|schema\.cycle/);
    assert.ok((await s.graph().get([a]))[0], "the merge wrote nothing");
    assert.deepEqual([await between(s, c, b), await between(s, b, a), await between(s, a, c)], [["supersedes"], ["supersedes"], []]);
  } finally {
    await s.close();
  }
});

test("run says what the run is on the exchange, keeping when it began", async () => {
  const s = await setup();
  try {
    const task = (await s.call("act", { action: "items.create", input: { type: "work", title: "Serve the map" } })).json.output.id;
    const before = (await s.exchange().runs()).items.find((r) => r.run === RUN)!;
    const out = await s.call("run", { title: "MCP tools", task });
    assert.deepEqual(out.json, { run: RUN, title: "MCP tools", task });
    const after = (await s.exchange().runs()).items.find((r) => r.run === RUN)!;
    assert.deepEqual([after.title, after.task, after.harness, after.started], ["MCP tools", task, "test", before.started]);
    assert.match((await s.call("run", { task: "i_none" })).text, /no item i_none/);
    await s.call("run", { end: true });
    assert.ok((await s.exchange().runs()).items.find((r) => r.run === RUN)!.ended);
  } finally {
    await s.close();
  }
});

test("query finds a node item moved to a record by its title: the index reads it whole", async () => {
  const s = await setup();
  try {
    const node = (await s.call("act", { action: "words.add", input: { title: "Moved rule", at: ["tool:Bash"], words: "Its words." } })).json.output.node as string;
    assert.deepEqual((await s.call("query", { find: "moved" })).json.items, [], "a node item isn't a type query shows");
    const facts = [["-", node, "type", "node"], ["+", node, "type", "record"], ["-", node, "words", "Its words."], ["-", node, "at", ["tool:Bash"]], ["-", node, "kind", "reflex"], ["+", node, "kind", "rule"], ["+", node, "note", "Its words."], ["+", node, "status", "current"]];
    const out = await s.call("act", { action: "interchange.import", input: { facts } });
    assert.ok(!out.isError, out.text);
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual((await s.call("query", { find: "moved" })).json.items.map((i: any) => [i.id, i.title]), [[node, "Moved rule"]]);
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
  const made = await s.call("act", { action: "items.create", input: { type: "five", title: "Kept five" } });
  assert.ok(!made.isError, made.text);
  await s.loader.apply(s.entries);
  await ticks();
  const held = gate.hold("of");
  await s.loader.apply([...s.entries, { id: "extra", plugin: "extra.ts" }]);
  await held.reached;
  await s.loader.apply([...more, { id: "extra", plugin: "extra.ts" }]);
  await ticks();
  return { ...s, held, found: async () => (await s.call("query", { find: "kept" })).json.items.map((i: any) => i.title) };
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

test("get and query read the map as the run's agent, not as the mcp plugin", async () => {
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
    const got = await s.call("get", { ids: [id] });
    assert.equal(got.json.items[0].title, "Paint the shed");
    const found = await s.call("query", { find: "shed" });
    assert.deepEqual(found.json.items.map((i: { id: string }) => i.id), [id]);
    assert.ok(told.length >= 2);
    assert.deepEqual([...new Set(told)], [AGENT.id]);
  } finally {
    await s.close();
  }
});
