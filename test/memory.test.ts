/**
 * The memory surface (spec/memory.md): recall, remember, forget and do, served
 * by the mcp plugin. Input in; what is recorded, or answered, out.
 */
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { ActionGuard, ActionInvoke, ActionRegister } from "../spec/action.ts";
import { hinted } from "../spec/action.ts";
import type { AgentRun } from "../spec/agent.ts";
import type { Dispose, Json } from "../spec/common.ts";
import { Refused } from "../spec/common.ts";
import type { GraphRead } from "../spec/graph.ts";
import { LIMIT_MAX } from "../spec/graph.ts";
import { ACTIONS_SHOWN, INSTRUCTIONS_MAX, NEAR_MAX, RECALL_LIMIT, TEXT_SHOWN, TOOLS } from "../spec/memory.ts";
import { Runtime, type Context, type Plugin } from "../runtime/core.ts";
import { Loader, type Entry } from "../runtime/loader.ts";
import action from "../plugins/action/index.ts";
import actor from "../plugins/actor/index.ts";
import agent from "../plugins/agent/index.ts";
import claudeCode from "../plugins/claude-code/index.ts";
import code from "../plugins/code/index.ts";
import codeProcess from "../plugins/code/process.ts";
import exchange from "../plugins/exchange/index.ts";
import graph from "../plugins/graph/index.ts";
import history from "../plugins/history/index.ts";
import items from "../plugins/items/index.ts";
import links from "../plugins/links/index.ts";
import mcp from "../plugins/mcp/index.ts";
import type { McpHost, ToolDef } from "../plugins/mcp/host.ts";
import { looksSecret, matchActions, MEMORY_DESCRIPTIONS, MEMORY_INSTRUCTIONS, wordsOf } from "../plugins/mcp/memory.ts";
import question from "../plugins/question/index.ts";
import record from "../plugins/record/index.ts";
import schema from "../plugins/schema/index.ts";
import types from "../plugins/types/index.ts";
import work from "../plugins/work/index.ts";
import { memoryTitle, toolTitle } from "../plugins/trail/index.ts";

const BASE = "mem:/plugins/";
const RUN = "run-1";
const AGENT = { id: "codex", kind: "agent" as const };
const OWNER = { id: "person:owner", kind: "person" as const };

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

const probe: Plugin = { id: "probe", inject: ["graph.read", "action.invoke"], apply() {} };

/**
 * A plugin's own actions, as Books would declare them: paying an invoice, and approving one, which a guard holds
 * from the agent (as a role that doesn't grant it would).
 */
const shop: Plugin = {
  id: "shop",
  inject: ["action.register", "action.guard", "graph.read"],
  apply(ctx: Context) {
    const register = ctx.get<ActionRegister>("action.register");
    register.register(hinted({
      name: "shop.pay",
      title: "Pay an invoice",
      doc: "Marks a supplier's invoice paid.",
      input: { type: "object", properties: { id: { type: "string" }, amount: { type: "number" } }, required: ["id", "amount"], additionalProperties: false },
      // Hints (edition 22): it changes what is there.
      readOnly: false,
      destructive: true,
      async run(input: { id: string; amount: number }, call) {
        const [it] = await ctx.get<GraphRead>("graph.read").get([input.id]);
        if (!it) throw new Refused({ code: "shop.missing", message: `There is no invoice ${input.id}.`, by: { plugin: "shop" } });
        if (typeof it.fields.note === "string") call.write([["-", input.id, "note", it.fields.note]]);
        call.write([["+", input.id, "note", `Paid ${input.amount}.`]]);
        return { paid: input.amount };
      },
    }));
    register.register({
      name: "shop.approve",
      title: "Approve an invoice",
      input: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
      async run(input: { id: string }, call) {
        call.write([["+", input.id, "note", "Approved."]]);
        return null;
      },
    });
    const held = (action: string, who?: string) => action === "shop.approve" && who === AGENT.id;
    ctx.get<ActionGuard>("action.guard").guard(
      (call) => {
        if (held(call.action, call.caller.actor?.id)) throw new Refused({ code: "shop.denied", message: `“${call.title}” is for Approvers.`, by: { plugin: "shop" } });
      },
      (call) => (held(call.action, call.caller.actor?.id) ? { may: false, why: `“${call.title}” is for Approvers.` } : undefined),
    );
  },
};

async function setup() {
  const dir = await mkdtemp(join(tmpdir(), "memory-"));
  const served = new Map<string, ToolDef>();
  const modules: Record<string, Plugin> = { graph, action, types, work, question, record, actor, links, items, schema, history, exchange, agent, host: hostPlugin(served), mcp, probe, shop };
  const rt = new Runtime();
  const errors: unknown[] = [];
  rt.onError = (_f, e) => errors.push(e);
  const loader = new Loader(rt, { base: BASE, import: async (url) => ({ default: modules[url.slice(BASE.length, -3)] }) });
  const tree: Entry[] = ["graph", "action", "types", "work", "question", "record", "actor", "links", "items", "schema", "history", "exchange", "agent", "host", "mcp", "probe", "shop"].map((id) => ({
    id,
    plugin: `${id}.ts`,
    ...(id === "history" ? { config: { store: { dir } } } : {}),
  }));
  await loader.apply(tree);
  await rt.settle();
  const runCtx = () => loader.fiber("host")!.ctx.intercept({ actor: AGENT, run: RUN });
  const toolRun = () => ({ run: RUN, actor: AGENT, agent: runCtx().get<AgentRun>("agent.run"), invoke: runCtx().get<ActionInvoke>("action.invoke") });
  await toolRun().agent.begin({ run: RUN, agent: AGENT, harness: "test", reaches: [] });
  /** A call in the run; `null` for one whose run isn't known. */
  const call = async (name: string, args: object, run: ReturnType<typeof toolRun> | null = toolRun()) => {
    const out = await served.get(name)!.call(args as never, run ?? undefined);
    let json: any;
    try {
      json = out.isError ? undefined : JSON.parse(out.text);
    } catch {}
    return { ...out, json };
  };
  const p = loader.fiber("probe")!.ctx;
  const invoke = () => p.intercept({ actor: OWNER }).get<ActionInvoke>("action.invoke");
  /** An item made by a person, as a map would already hold it. */
  const make = async (type: string, title: string, fields: { [key: string]: string } = {}) => {
    const out = await invoke().invoke<{ id: string }>({ action: "items.create", input: { type, title, fields }, authority: { of: "human", basis: "test" }, reason: "fixture" });
    assert.ok(out.ok, JSON.stringify(out));
    return out.output.id;
  };
  const link = async (type: string, from: string, to: string) => {
    const out = await invoke().invoke({ action: "items.link", input: { type, from, to }, authority: { of: "human", basis: "test" }, reason: "fixture" });
    assert.ok(out.ok, JSON.stringify(out));
  };
  return {
    served,
    call,
    make,
    link,
    errors,
    invoke,
    graph: () => p.get<GraphRead>("graph.read"),
    settle: () => new Promise((r) => setTimeout(r, 20)),
    async close() {
      await loader.apply([]);
      await rt.settle();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

test("the four memory tools are all that is served, whatever actions the map has, with short descriptions for a newcomer", async () => {
  const s = await setup();
  try {
    assert.deepEqual([...s.served.keys()].sort(), [...Object.values(TOOLS)].sort(), "the older tools are gone (#129)");
    for (const t of Object.values(TOOLS)) {
      const d = await s.served.get(t)!.description();
      assert.equal(d, MEMORY_DESCRIPTIONS[t]);
      assert.ok(d.length <= 320, `short: ${t}`);
      assert.doesNotMatch(d, /\b(run|place|hook|harness|node)s?\b/i, `${t} says nothing of the harness`);
    }
    assert.match(MEMORY_DESCRIPTIONS.remember, /secret/);
    assert.match(MEMORY_DESCRIPTIONS.recall, /before you start/);
    for (const t of Object.values(TOOLS)) assert.doesNotMatch(await s.served.get(t)!.description(), /shop\.|items\./, `${t} names no action of the map's`);
    assert.deepEqual(s.served.get("do")!.annotations, { readOnlyHint: false, destructiveHint: true, openWorldHint: true });
    assert.deepEqual(s.errors, []);
  } finally {
    await s.close();
  }
});

test("the standing note is short, names the four tools and plugins, says the map has actions to recall and do follows their schema, and nothing of runs or places", () => {
  assert.ok(MEMORY_INSTRUCTIONS.length <= INSTRUCTIONS_MAX, `${MEMORY_INSTRUCTIONS.length} characters, at most ${INSTRUCTIONS_MAX}`);
  for (const t of Object.values(TOOLS)) assert.match(MEMORY_INSTRUCTIONS, new RegExp(`\\b${t}\\b`));
  assert.match(MEMORY_INSTRUCTIONS, /secrets/);
  assert.match(MEMORY_INSTRUCTIONS, /actions, found by recall/);
  assert.match(MEMORY_INSTRUCTIONS, /\bplugins\b/, "names the plugins tool");
  assert.match(MEMORY_INSTRUCTIONS, /input per its schema/, "do's input follows the schema recall shows");
  assert.doesNotMatch(MEMORY_INSTRUCTIONS, /\b(run|place|hook|harness|node|Archipelago)s?\b/i);
});

test("remember makes one item through a declared action, about its items, and undo takes it back", async () => {
  const s = await setup();
  try {
    const deploys = await s.make("work", "Deploy pipeline");
    const out = await s.call("remember", { title: "Deploys go out on Tuesday", text: "We decided to deploy only on Tuesdays, after the review meeting, so someone is around for a rollback.", about: [deploys] });
    assert.ok(!out.isError, out.text);
    const { id, change } = out.json;
    assert.ok(id && change);
    const [item] = await s.graph().get([id]);
    assert.equal(item!.type, "record");
    assert.equal(item!.fields.status, "current");
    assert.match(String(item!.fields.note), /only on Tuesdays/);
    const ls = await s.graph().links(id, { dir: "out" }, { limit: 10 });
    assert.deepEqual(ls.items.map((l) => [l.type, l.to]), [["about", deploys]]);

    // Its change set names the agent and says what was remembered.
    const listed = await s.invoke().invoke<any>({ action: "history.list", input: { limit: 5 }, authority: { of: "human", basis: "test" }, reason: "look" });
    assert.ok(listed.ok);
    const set = listed.output.items.find((c: any) => c.id === change);
    assert.equal(set.header.actor.id, AGENT.id);
    assert.equal(set.header.action, "mcp.remember");
    assert.equal(set.header.reason, "Remembered: Deploys go out on Tuesday");

    const undone = await s.invoke().invoke({ action: "history.undo", input: { change }, authority: { of: "human", basis: "test" }, reason: "test" });
    assert.ok(undone.ok);
    assert.deepEqual(await s.graph().get([id]), [null]);
  } finally {
    await s.close();
  }
});

test("remember with replaces retires the old item, which the new one supersedes; with a type, an item of that type", async () => {
  const s = await setup();
  try {
    const first = (await s.call("remember", { title: "The staging port is 8080", text: "Staging listens on 8080." })).json.id;
    const fix = await s.call("remember", { title: "The staging port is 8443", text: "Staging moved to 8443 with TLS.", replaces: first });
    assert.ok(!fix.isError, fix.text);
    assert.equal(fix.json.replaced, first);
    const [old] = await s.graph().get([first]);
    assert.equal(old!.fields.status, "superseded");
    const ls = await s.graph().links(fix.json.id, { dir: "out" }, { limit: 10 });
    assert.deepEqual(ls.items.map((l) => [l.type, l.to]), [["supersedes", first]]);
    const again = await s.call("remember", { title: "Port 9000", text: "No.", replaces: first });
    assert.match(again.text, /^Not remembered \(mcp\.replaces\): .*already superseded/);

    const task = await s.call("remember", { title: "Move the docs site", text: "It should move off the old host.", type: "work" });
    const [w] = await s.graph().get([task.json.id]);
    assert.deepEqual([w!.type, w!.fields.status], ["work", "todo"]);
    // Work replaced is dropped, and linked about, since supersedes ties records only.
    const better = await s.call("remember", { title: "Move the docs site to the new host", text: "To the new host, by Friday.", type: "work", replaces: task.json.id });
    const [was] = await s.graph().get([task.json.id]);
    assert.equal(was!.fields.status, "dropped");
    const bl = await s.graph().links(better.json.id, { dir: "out" }, { limit: 10 });
    assert.deepEqual(bl.items.map((l) => l.type), ["about"]);
  } finally {
    await s.close();
  }
});

test("remember refuses in words and writes nothing: missing fields, too long, unknown type or ids, a secret, no run", async () => {
  const s = await setup();
  try {
    const before = (await s.graph().of("record", { limit: LIMIT_MAX })).items.length;
    assert.match((await s.call("remember", { title: "x", note: "y" })).text, /takes title .* and text .*, not note/);
    assert.match((await s.call("remember", { title: " ", text: "y" })).text, /\(mcp\.title\)/);
    assert.match((await s.call("remember", { title: "x".repeat(201), text: "y" })).text, /201 characters; keep it to 200/);
    assert.match((await s.call("remember", { title: "x", text: "y".repeat(8001) })).text, /\(mcp\.text\)/);
    assert.match((await s.call("remember", { title: "x", text: "y", type: "spaceship" })).text, /There is no type spaceship/);
    assert.match((await s.call("remember", { title: "x", text: "y", about: ["i_nothing00"] })).text, /There is no item i_nothing00/);
    assert.match((await s.call("remember", { title: "x", text: "y", replaces: "i_nothing00" })).text, /There is no item i_nothing00/);
    for (const secret of ["the key is sk-ant-api03-abcdefghijklmnopqrstuvwxyz", "password: hunter2hunter2", "-----BEGIN RSA PRIVATE KEY-----\nMIIE", "AKIAABCDEFGHIJKLMNOP", "ghp_abcdefghijklmnopqrstuvwxyz0123456789"]) {
      const out = await s.call("remember", { title: "Deploy credentials", text: secret });
      assert.match(out.text, /^Not remembered \(mcp\.secret\): .*remember where the secret is kept/, secret);
    }
    assert.equal(looksSecret("The API key lives in the team's vault under deploy/prod."), false, "saying where a secret is, is fine");
    assert.match((await s.call("remember", { title: "x", text: "y" }, null)).text, /No run is known/);
    assert.equal((await s.graph().of("record", { limit: LIMIT_MAX })).items.length, before, "nothing was written");
  } finally {
    await s.close();
  }
});

test("forget retires an item through a declared action, recall leaves it out, and undo brings it back", async () => {
  const s = await setup();
  try {
    const id = (await s.call("remember", { title: "Use Node 20", text: "The build needs Node 20." })).json.id;
    await s.settle();
    assert.equal((await s.call("recall", { find: "node" })).json.count, 1);
    const gone = await s.call("forget", { id, reason: "We moved to Node 22." });
    assert.ok(!gone.isError, gone.text);
    assert.deepEqual([gone.json.id, gone.json.title, gone.json.status], [id, "Use Node 20", "superseded"]);
    await s.settle();
    assert.equal((await s.call("recall", { find: "node" })).json.count, 0, "forgotten: not recalled");
    assert.equal((await s.call("recall", { find: "node status:superseded" })).json.count, 1, "unless asked by status");
    assert.equal((await s.call("recall", { ids: [id] })).json.items[0].status, "superseded", "and by id");
    assert.match((await s.call("forget", { id, reason: "again" })).text, /^Not forgotten \(mcp\.forget\): .*already superseded/);
    assert.match((await s.call("forget", { id })).text, /forget takes reason/);
    assert.match((await s.call("forget", { id: "i_nothing00", reason: "x" })).text, /There is no item i_nothing00/);

    const undone = await s.invoke().invoke({ action: "history.undo", input: { change: gone.json.change }, authority: { of: "human", basis: "test" }, reason: "test" });
    assert.ok(undone.ok);
    const [back] = await s.graph().get([id]);
    assert.equal(back!.fields.status, "current", "not a hard delete");

    const q = await s.make("question", "Which CI provider?");
    const dropped = await s.call("forget", { id: q, reason: "Settled elsewhere." });
    assert.equal(dropped.json.status, "dropped");
  } finally {
    await s.close();
  }
});

test("recall by words: any word, in title or text, best first, with the item's text and nearest links", async () => {
  const s = await setup();
  try {
    const pipeline = await s.make("work", "Deploy pipeline");
    const a = (await s.call("remember", { title: "Deploys go out on Tuesday", text: "Only on Tuesdays.", about: [pipeline] })).json.id;
    const b = (await s.call("remember", { title: "Rollback steps", text: "To roll back a deploy, redeploy the previous tag." })).json.id;
    await s.call("remember", { title: "Lunch is at noon", text: "The team eats together." });
    await s.settle();
    const out = await s.call("recall", { find: "how do we deploys on friday" });
    assert.ok(!out.isError, out.text);
    assert.ok(out.text.startsWith('{"count":'), "count first, so a cut line still says it");
    const ids = out.json.items.map((i: any) => i.id);
    assert.ok(ids.includes(a) && ids.includes(b) && ids.includes(pipeline));
    assert.ok(!out.json.items.some((i: any) => i.title === "Lunch is at noon"));
    assert.ok(ids.indexOf(a) < ids.indexOf(b), "a word in the title before one in the text");
    const first = out.json.items.find((i: any) => i.id === a);
    assert.equal(first.text, "Only on Tuesdays.");
    assert.equal(first.status, "current");
    assert.deepEqual(first.links, [{ type: "about", dir: "to", id: pipeline, title: "Deploy pipeline", status: "todo" }]);
    const none = await s.call("recall", { find: "kubernetes" });
    assert.deepEqual([none.json.count, none.json.unknown], [0, ["kubernetes"]]);
    // Terms narrow it.
    assert.deepEqual((await s.call("recall", { find: "deploy type:work" })).json.items.map((i: any) => i.id), [pipeline]);
    assert.deepEqual(wordsOf("How do the Deploys work? type:work"), ["do", "deploy", "work"]);
    assert.deepEqual(wordsOf("the deploys, and rollbacks"), ["deploy", "rollback"]);
    // A joined word finds an action that writes it apart or as one (the recall test's "pager" task, #129).
    const oncall = { name: "desk.oncall", title: "Who is on call for a service", input: {}, plugin: "desk" };
    const freeze = { name: "desk.freeze", title: "Freeze a service's deploys", input: {}, plugin: "desk" };
    assert.deepEqual(matchActions([freeze, oncall], wordsOf("payments on-call pager")).map((x) => x.name), ["desk.oncall"]);
  } finally {
    await s.close();
  }
});

test("recall is bounded: a default page, at most LIMIT_MAX, a cursor to the next, text cut, links capped", async () => {
  const s = await setup();
  try {
    const hub = await s.make("work", "Billing service");
    for (let i = 0; i < RECALL_LIMIT + 5; i++) await s.call("remember", { title: `Billing note ${i}`, text: `Note ${i}.`, about: [hub] });
    const long = (await s.call("remember", { title: "Long billing story", text: "z".repeat(TEXT_SHOWN + 50) })).json.id;
    await s.settle();
    const first = await s.call("recall", { find: "billing note" });
    assert.equal(first.json.count, RECALL_LIMIT);
    assert.ok(first.json.next);
    const second = await s.call("recall", { find: "billing note", cursor: first.json.next });
    const all = [...first.json.items, ...second.json.items].map((i: any) => i.id);
    assert.equal(new Set(all).size, all.length, "no item twice across pages");
    assert.ok(all.length >= RECALL_LIMIT + 5);
    assert.equal((await s.call("recall", { find: "billing", limit: 10_000 })).json.count <= LIMIT_MAX, true);
    assert.equal((await s.call("recall", { find: "billing", limit: 3 })).json.count, 3);
    assert.match((await s.call("recall", { cursor: "not-one" })).text, /cursor isn't one recall gave/);
    const [h] = (await s.call("recall", { ids: [hub] })).json.items;
    assert.equal(h.links.length, NEAR_MAX);
    assert.equal(h.more_links, true);
    const [l] = (await s.call("recall", { ids: [long] })).json.items;
    assert.equal(l.text.length, TEXT_SHOWN + 1);
    assert.ok(l.text.endsWith("…"));
    const byIds = await s.call("recall", { ids: [hub, "i_nothing00"] });
    assert.deepEqual(byIds.json.missing, ["i_nothing00"]);
    assert.match((await s.call("recall", { ids: [] })).text, /ids takes item ids/);
    // No words: the newest first.
    const newest = await s.call("recall", {});
    assert.equal(newest.json.items[0].id, long);
  } finally {
    await s.close();
  }
});

test("recall finds the map's actions by words, with their input and whether this session may; type:action pages them all", async () => {
  const s = await setup();
  try {
    await s.make("work", "Invoice run for March");
    const out = await s.call("recall", { find: "pay the invoice" });
    assert.ok(!out.isError, out.text);
    assert.equal(out.json.count, 1, "the item, beside the actions");
    const [pay, approve] = out.json.actions;
    assert.deepEqual(pay, {
      action: "shop.pay",
      title: "Pay an invoice",
      doc: "Marks a supplier's invoice paid.",
      input: { type: "object", properties: { id: { type: "string" }, amount: { type: "number" } }, required: ["id", "amount"], additionalProperties: false },
      readOnly: false,
      destructive: true,
      may: { may: true },
    });
    assert.ok(!("readOnly" in approve) && !("destructive" in approve), "an action without hints says none");
    assert.equal(approve.action, "shop.approve", "fewer words matched, after");
    assert.deepEqual(approve.may, { may: false, why: "“Approve an invoice” is for Approvers." }, "held from this session, in words");
    // Words no action holds: no actions.
    assert.equal((await s.call("recall", { find: "deploys" })).json.actions, undefined);
    // At most ACTIONS_SHOWN beside the items; more are there to page through.
    const many = (await s.call("recall", { find: "item" })).json;
    const all = (await s.call("recall", { find: "type:action item", limit: LIMIT_MAX })).json;
    assert.ok(all.count > ACTIONS_SHOWN, `${all.count} actions about items`);
    assert.equal(many.actions.length, ACTIONS_SHOWN);
    assert.equal(many.more_actions, true);
    assert.deepEqual(all.items, []);
    // type:action alone: every action, by name, a page at a time.
    const first = (await s.call("recall", { find: "type:action", limit: 2 })).json;
    assert.equal(first.count, 2);
    assert.ok(first.next);
    const second = (await s.call("recall", { find: "type:action", limit: 2, cursor: first.next })).json;
    const names = [...first.actions, ...second.actions].map((a: any) => a.action);
    assert.deepEqual(names, [...names].sort());
    assert.ok(!names.slice(0, 2).some((n: string) => names.slice(2).includes(n)), "no action twice");
    assert.deepEqual((await s.call("recall", { find: "type:action zebra" })).json.unknown, ["zebra"]);
    assert.deepEqual(s.errors, []);
  } finally {
    await s.close();
  }
});

test("do runs a declared action as the session's agent, through action.invoke: one change set, undone like any; refusals in words", async () => {
  const s = await setup();
  try {
    const inv = await s.make("work", "Invoice 7");
    const done = await s.call("do", { action: "shop.pay", input: { id: inv, amount: 120 }, reason: "Due today." });
    assert.ok(!done.isError, done.text);
    assert.equal(done.json.action, "shop.pay");
    assert.deepEqual(done.json.output, { paid: 120 });
    assert.equal((await s.graph().get([inv]))[0]!.fields.note, "Paid 120.");
    const listed = await s.invoke().invoke<any>({ action: "history.list", input: { limit: 5 }, authority: { of: "human", basis: "test" }, reason: "look" });
    const set = listed.ok && listed.output.items.find((c: any) => c.id === done.json.change);
    assert.equal(set.header.actor.id, AGENT.id, "the agent's change, not the plugin's");
    assert.equal(set.header.action, "shop.pay");
    assert.equal(set.header.reason, "Due today.");
    assert.equal(set.header.authority.of, "agent");
    // No reason: the action's title.
    const again = await s.call("do", { action: "shop.pay", input: JSON.stringify({ id: inv, amount: 130 }) as unknown as Json });
    assert.ok(!again.isError, again.text);
    const sets = await s.invoke().invoke<any>({ action: "history.list", input: { limit: 5 }, authority: { of: "human", basis: "test" }, reason: "look" });
    assert.equal(sets.ok && sets.output.items.find((c: any) => c.id === again.json.change).header.reason, "Pay an invoice");
    // Undone like any.
    const undone = await s.call("do", { action: "history.undo", input: { change: again.json.change } });
    assert.ok(!undone.isError, undone.text);
    assert.equal((await s.graph().get([inv]))[0]!.fields.note, "Paid 120.");

    // Refusals, each as the tool's error, in words.
    const held = await s.call("do", { action: "shop.approve", input: { id: inv } });
    assert.equal(held.isError, true);
    assert.equal(held.text, "Not done (shop.denied): “Approve an invoice” is for Approvers.");
    assert.equal((await s.graph().get([inv]))[0]!.fields.note, "Paid 120.", "nothing written");
    const wrong = await s.call("do", { action: "shop.pay", input: { id: inv, amount: "lots" } });
    assert.match(wrong.text, /^Not done \(action\.input\): shop\.pay: \/amount wants a number\. Send instead: \{"action":"shop\.pay","input":\{"id":"[^"]+","amount":/);
    assert.match((await s.call("do", { action: "shop.pay", input: { id: "w_none", amount: 1 } })).text, /^Not done \(shop\.missing\): There is no invoice w_none\.$/);
    assert.match((await s.call("do", { action: "shop.refund", input: {} })).text, /^Not done \(action\.unknown\): .*Recall what you want to do/);
    assert.match((await s.call("do", { input: {} })).text, /^do takes action/);
    assert.match((await s.call("do", { action: "shop.pay", input: "{not json" })).text, /input as an object/);
    assert.equal((await s.call("do", { action: "shop.pay", input: { id: inv, amount: 1 } }, null)).isError, true, "no run, nothing done");
    assert.equal((await s.graph().get([inv]))[0]!.fields.note, "Paid 120.");
    assert.deepEqual(s.errors, []);
  } finally {
    await s.close();
  }
});

test("a memory call reads in plain words in a run's trail", () => {
  const recall = toolTitle("tool:mcp__archipelago__recall", { find: "deploys type:record" }, '{"count":3,"items":[]}');
  assert.equal(recall, "recalled 3 items about deploys");
  assert.equal(memoryTitle("recall", { find: "deploy" }, '{"count":1,"items":[{"id":"i_a'), "recalled 1 item about deploy", "a cut output still counts");
  assert.equal(memoryTitle("recall", { ids: ["i_x"] }, { count: 2 }), "recalled 2 items by id");
  assert.equal(memoryTitle("recall", {}, '{"count":0,"items":[]}'), "recalled 0 items, the newest");
  assert.equal(memoryTitle("recall", { find: "deploy" }, "bad", false), "couldn't recall deploy");
  assert.equal(toolTitle("tool:mcp__archipelago__remember", { title: "Deploys go out on Tuesday", text: "..." }, '{"id":"i_a"}'), "remembered: Deploys go out on Tuesday");
  assert.equal(memoryTitle("remember", { title: "Port is 8443", replaces: "i_a" }, "{}"), "corrected: Port is 8443");
  assert.equal(memoryTitle("remember", { title: "x" }, "Not remembered", false), "didn't remember: x");
  assert.equal(memoryTitle("forget", { id: "i_a" }, '{"id":"i_a","title":"The old port","status":"superseded"}'), "forgot: The old port");
  assert.equal(toolTitle("tool:mcp__archipelago__act", { action: "items.set" }), "act items.set", "other tools as before");
  assert.equal(memoryTitle("remember", { title: "a".repeat(100) }, "{}")!.length, "remembered: ".length + 60);
  assert.equal(toolTitle("tool:mcp__archipelago__do", { action: "shop.pay", input: { id: "w_a" } }, "{}"), "did shop.pay");
  assert.equal(memoryTitle("do", { action: "shop.approve" }, "Not done", false), "couldn't do shop.approve");
  assert.equal(memoryTitle("recall", { find: "type:action invoice" }, '{"count":2,"items":[]}'), "recalled 2 actions about invoice");
});

test("over MCP with hooks: false, Claude Code gets a session and the note, remembers and recalls, and a script does both in bulk", async () => {
  const rt = new Runtime();
  const dir = await mkdtemp(join(tmpdir(), "memory-cc-"));
  let port = 0;
  const modules: Record<string, Plugin> = { graph, action, types, work, question, record, actor, links, items, schema, history, exchange, agent, cc: claudeCode, mcp, "code-process": codeProcess, code };
  const loader = new Loader(rt, { base: BASE, import: async (url) => ({ default: modules[url.slice(BASE.length, -3)] }) });
  const ids = ["graph", "action", "types", "work", "question", "record", "actor", "links", "items", "schema", "history", "exchange", "agent", "cc", "mcp", "code-process", "code"];
  await loader.apply(
    ids.map((id) => ({
      id,
      plugin: `${id}.ts`,
      ...(id === "history" ? { config: { store: { dir } } } : id === "cc" ? { config: { port: 0, hooks: false, onListen: (p: number) => (port = p) } } : id === "code" ? { config: { limits: { time: 60_000 } } } : {}),
    })),
  );
  await rt.settle();
  try {
    const post = async (body: unknown, session?: string) => {
      const r = await fetch(`http://127.0.0.1:${port}/mcp`, { method: "POST", headers: { "content-type": "application/json", ...(session ? { "mcp-session-id": session } : {}) }, body: JSON.stringify(body) });
      return { session: r.headers.get("mcp-session-id"), json: r.status === 202 ? undefined : ((await r.json()) as any) };
    };
    const init = await post({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", clientInfo: { name: "claude-code" } } });
    assert.ok(init.session, "a session of its own");
    assert.equal(init.json.result.instructions, MEMORY_INSTRUCTIONS);
    const s = init.session!;
    const list = await post({ jsonrpc: "2.0", id: 2, method: "tools/list" }, s);
    const names = list.json.result.tools.map((t: any) => t.name);
    for (const t of Object.values(TOOLS)) assert.ok(names.includes(t));
    // The hints a client decides by: recall it may run without asking; forget retires what is there.
    const hints = Object.fromEntries(list.json.result.tools.map((t: any) => [t.name, t.annotations]));
    assert.equal(hints.recall.readOnlyHint, true);
    assert.deepEqual([hints.remember.readOnlyHint, hints.remember.destructiveHint], [false, false]);
    assert.deepEqual([hints.forget.readOnlyHint, hints.forget.destructiveHint], [false, true]);
    assert.equal(hints.code.readOnlyHint, false);
    const kept = await post({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "remember", arguments: { title: "Tabs, not spaces", text: "The team's code uses tabs." } } }, s);
    const text: string = kept.json.result.content[0].text;
    assert.ok(!kept.json.result.isError, text);
    assert.ok(text.includes(MEMORY_INSTRUCTIONS), "the note with the first answer too");
    await new Promise((r) => setTimeout(r, 20));
    const got = await post({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "recall", arguments: { find: "tabs" } } }, s);
    const found = JSON.parse(got.json.result.content[0].text);
    assert.deepEqual(found.items.map((i: any) => i.title), ["Tabs, not spaces"]);

    // Code mode, with no hooks: one script remembers three items and recalls them, each call the session's own.
    const script = [
      "const made = [];",
      "for (const t of ['Ports: staging 8443', 'Ports: dev 5280', 'Ports: prod 443']) made.push((await tools.remember({ title: t, text: t + '.' })).id);",
      "const { items } = await tools.recall({ find: 'ports' });",
      "return { made: made.length, found: items.map((i) => i.title).sort() };",
    ].join("\n");
    const ran = await post({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "code", arguments: { script } } }, s);
    const out = ran.json.result.content[0].text as string;
    assert.ok(!ran.json.result.isError, out);
    const body = JSON.parse(out.split("\n\n")[0]!);
    assert.deepEqual(body.value, { made: 3, found: ["Ports: dev 5280", "Ports: prod 443", "Ports: staging 8443"] });
    assert.deepEqual(body.calls.map((c: any) => c.tool), ["remember", "remember", "remember", "recall"]);
  } finally {
    await loader.apply([]);
    await rt.settle();
    await rm(dir, { recursive: true, force: true });
  }
});

test("through the relay, the memory tools, their hints and the note reach a client as the map gives them", async () => {
  const { relay } = await import("../relay/relay.ts");
  const { serverFile } = await import("../plugins/claude-code/registry.ts");
  const { mkdirSync, writeFileSync } = await import("node:fs");
  const rt = new Runtime();
  const dir = await mkdtemp(join(tmpdir(), "memory-relay-"));
  const home = join(dir, "home");
  let port = 0;
  const modules: Record<string, Plugin> = { graph, action, types, work, question, record, actor, links, items, schema, history, exchange, agent, cc: claudeCode, mcp };
  const loader = new Loader(rt, { base: BASE, import: async (url) => ({ default: modules[url.slice(BASE.length, -3)] }) });
  // The adapter as a map serves it by default: with hooks, as app/tree.ts loads it.
  await loader.apply(
    Object.keys(modules).map((id) => ({
      id,
      plugin: `${id}.ts`,
      ...(id === "history" ? { config: { store: { dir: join(dir, "store") } } } : id === "cc" ? { config: { port: 0, onListen: (p: number) => (port = p) } } : {}),
    })),
  );
  await rt.settle();
  // The registry names the map's page port; the adapter is one above it. The default map is this one.
  mkdirSync(join(home, "servers"), { recursive: true });
  writeFileSync(serverFile("mem", home), JSON.stringify({ map: "mem", pid: process.pid, port: port - 1, checkout: "/home/me/code", data: join(home, "maps", "mem"), started: new Date().toISOString() }));
  writeFileSync(join(home, "current"), "mem\n");
  try {
    for (const client of ["codex", "claude-code"]) {
      const r = relay({ send: () => {}, folder: join(dir, "outside-git"), home, pid: 900_000 + client.length });
      try {
        const init = (await r.handle({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", clientInfo: { name: client } } })) as any;
        assert.equal(init.result.instructions, MEMORY_INSTRUCTIONS, `${client} is told the note`);
        await r.handle({ jsonrpc: "2.0", method: "notifications/initialized" });
        const list = (await r.handle({ jsonrpc: "2.0", id: 2, method: "tools/list" })) as any;
        const hints = Object.fromEntries(list.result.tools.map((t: any) => [t.name, t.annotations]));
        assert.equal(hints.recall?.readOnlyHint, true, `${client}: the hints pass through`);
        const kept = (await r.handle({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "remember", arguments: { title: `Remembered through the relay by ${client}`, text: "It works." } } })) as any;
        assert.ok(!kept.result.isError, `${client}: ${kept.result.content[0].text}`);
        await new Promise((res) => setTimeout(res, 20));
        const found = (await r.handle({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "recall", arguments: { find: `relay ${client}` } } })) as any;
        assert.match(found.result.content[0].text, new RegExp(`Remembered through the relay by ${client}`));
      } finally {
        r.close();
      }
    }
  } finally {
    await loader.apply([]);
    await rt.settle();
    await rm(dir, { recursive: true, force: true });
  }
});
