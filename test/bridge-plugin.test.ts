import assert from "node:assert/strict";
import { test } from "node:test";
import type { ActionHintsRead, ActionInvoke, ActionList, ActionRefusals } from "../spec/action.ts";
import type { GraphRead } from "../spec/graph.ts";
import type { TypesRead } from "../spec/types.ts";
import { Runtime, type Context, type Plugin } from "../runtime/core.ts";
import { Loader, type Entry } from "../runtime/loader.ts";
import action from "../plugins/action/index.ts";
import graph from "../plugins/graph/index.ts";
import items from "../plugins/items/index.ts";
import links from "../plugins/links/index.ts";
import types from "../plugins/types/index.ts";
import work from "../plugins/work/index.ts";
import server from "../plugins/bridge/server.ts";
import { REMOTE_INJECT } from "../plugins/bridge/remote.ts";

const BASE = "mem:/plugins/";
/** The bridge's other keys, which this test doesn't use. */
const stub: Plugin = {
  id: "stub",
  apply(ctx: Context) {
    for (const k of ["agent.tree", "exchange.read", "exchange.watch", "exchange.person", "docs.read", "claim.read"]) ctx.provide(k, () => ({}));
  },
};
const probe: Plugin = { id: "probe", inject: ["action.invoke", "action.list", "action.hints", "action.refusals", "graph.read", "types.read"], apply() {} };
const modules: Record<string, Plugin> = { graph, action, types, work, links, items, stub, probe, bridge: server as Plugin };

async function setup(plugins: object | null = { wait: 300 }) {
  let port = 0;
  const rt = new Runtime();
  const loader = new Loader(rt, { base: BASE, import: async (url) => ({ default: modules[url.slice(BASE.length, -3)] }) });
  const tree: Entry[] = [
    ...["graph", "action", "types", "work", "links", "items", "stub", "probe"].map((id) => ({ id, plugin: `${id}.ts` })),
    { id: "bridge", plugin: "bridge.ts", config: { port: 0, onListen: (p: number) => (port = p), ...(plugins ? { plugins } : {}) } },
  ];
  await loader.apply(tree);
  await rt.settle();
  const ctx = loader.fiber("probe")!.ctx;
  return {
    rt,
    url: `http://127.0.0.1:${port}/`,
    invoke: ctx.get<ActionInvoke>("action.invoke"),
    actions: ctx.get<ActionList>("action.list"),
    hints: ctx.get<ActionHintsRead>("action.hints"),
    refusals: ctx.get<ActionRefusals>("action.refusals"),
    read: ctx.get<GraphRead>("graph.read"),
    types: ctx.get<TypesRead>("types.read"),
    stop: () => loader.apply([]),
  };
}

/** Code outside the map: opens a stream, connects on it, and answers what it is asked with `answer`. */
async function connect(url: string, id: string, answer: (ask: any) => object | undefined) {
  const abort = new AbortController();
  const res = await fetch(url + "events", { signal: abort.signal });
  const reader = res.body!.getReader();
  const asked: any[] = [];
  let stream = "";
  let opened!: () => void;
  const open = new Promise<void>((ok) => (opened = ok));
  const post = async (path: string, msg: object) => (await (await fetch(url + path, { method: "POST", body: JSON.stringify({ stream, ...msg }) })).json()) as { value?: unknown; error?: string };
  void (async () => {
    let buf = "";
    const dec = new TextDecoder();
    for (;;) {
      const { value, done } = await reader.read().catch(() => ({ value: undefined, done: true }));
      if (done) return;
      buf += dec.decode(value, { stream: true });
      let i: number;
      while ((i = buf.indexOf("\n\n")) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 2);
        if (!line.startsWith("data: ")) continue;
        const m = JSON.parse(line.slice(6));
        if (m.stream) {
          stream = m.stream;
          opened();
        } else if (m.ask) {
          asked.push(m);
          const a = answer(m);
          if (a) void post("answer", { ask: m.ask, ...a });
        }
      }
    }
  })();
  await open;
  const joined = await post("plugin", { id });
  return { joined, asked, post, add: (kind: string, def: object) => post("plugin/add", { kind, def }), close: () => abort.abort() };
}

const until = async (ok: () => boolean | Promise<boolean>) => {
  for (let i = 0; i < 200 && !(await ok()); i++) await new Promise((r) => setTimeout(r, 5));
  assert.ok(await ok());
};

const as = { of: "human" as const, basis: "a test" };

test("a plugin at a distance defines a type, registers an action and refuses a change, recorded; all of it goes when it disconnects", async () => {
  const s = await setup();
  // The rule: an RFI needs a question mark in its title.
  const remote = await connect(s.url, "acme", (ask) => {
    if (ask.kind === "action") return { value: { asked: ask.input.q }, facts: [["+", "i_rfi1", "type", "acme.rfi"], ["+", "i_rfi1", "title", `${ask.input.q}?`], ["+", "i_rfi1", "status", "todo"]] };
    const title = ask.change.facts.find((f: unknown[]) => f[0] === "+" && f[2] === "title")?.[3];
    return typeof title === "string" && title.endsWith("?") ? { ok: true } : { refuse: "an RFI's title is a question" };
  });
  try {
    assert.deepEqual(remote.joined, { value: true });
    // A type, under its own name only.
    assert.equal((await remote.add("flavour", { name: "acme.rfi", base: "work", fields: { asked_of: { kind: "text" } } })).error, undefined);
    assert.match((await remote.add("flavour", { name: "rfi", base: "work", fields: {} })).error ?? "", /acme may only define types named acme\./);
    assert.equal(s.types.get("acme.rfi")?.plugin, "acme");
    // An action, under its own name only.
    assert.equal((await remote.add("action", { name: "acme.ask", title: "Ask a question", input: { type: "object", properties: { q: { type: "string" } }, required: ["q"] } })).error, undefined);
    assert.match((await remote.add("action", { name: "items.sneak", title: "x" })).error ?? "", /acme may only register actions named acme\./);
    assert.equal(s.actions.list().find((a) => a.name === "acme.ask")?.plugin, "acme");
    // Hints (edition 22) cross the bridge as booleans; anything else is left out, and none is said for an action without.
    assert.equal((await remote.add("action", { name: "acme.peek", title: "Peek", readOnly: true, destructive: "very" })).error, undefined);
    assert.deepEqual(s.hints.hints(["acme.peek", "acme.ask"]), [{ readOnly: true }, {}]);
    // A check on its type.
    assert.equal((await remote.add("check", { name: "question", types: ["acme.rfi"] })).error, undefined);

    // Its action runs, as the person who called it, and writes what the remote answered.
    const asked = await s.invoke.invoke({ action: "acme.ask", input: { q: "Which steel grade" }, authority: as, reason: "ask" });
    assert.ok(asked.ok, JSON.stringify(asked));
    assert.equal(asked.committed!.header.plugin.id, "acme");
    assert.equal((await s.read.get(["i_rfi1"]))[0]?.fields.title, "Which steel grade?");
    assert.equal(remote.asked.find((a) => a.kind === "action")?.input.q, "Which steel grade");

    // A change it says no to is refused, and the refusal recorded.
    const no = await s.invoke.invoke({ action: "items.set", input: { id: "i_rfi1", fields: { title: "Steel grade" } }, authority: as, reason: "retitle" });
    assert.ok(!no.ok);
    assert.equal(no.refused.code, "bridge.refused");
    assert.deepEqual(no.refused.by, { plugin: "acme", node: "question" });
    assert.equal((await s.read.get(["i_rfi1"]))[0]?.fields.title, "Which steel grade?");
    const kept = (await s.refusals.list({ by: "acme" })).items;
    assert.equal(kept.length, 1);
    assert.equal(kept[0]!.action, "items.set");
    assert.match(kept[0]!.refused.message, /an RFI's title is a question/);

    // A change to another type isn't asked about.
    const before = remote.asked.length;
    const other = await s.invoke.invoke({ action: "items.create", input: { type: "work", title: "No question" }, authority: as, reason: "other" });
    assert.ok(other.ok);
    assert.equal(remote.asked.length, before);
    // A check on work too, which says no to any title without a question mark.
    assert.equal((await remote.add("check", { name: "question", types: ["work"] })).error, undefined);
    const plain = await s.invoke.invoke({ action: "items.create", input: { type: "work", title: "Plain" }, authority: as, reason: "plain" });
    assert.equal(!plain.ok && plain.refused.code, "bridge.refused");

    // It disconnects: its type, its action and its checks go.
    remote.close();
    await until(() => !s.types.get("acme.rfi") && !s.actions.list().some((a) => a.name === "acme.ask"));
    const after = await s.invoke.invoke({ action: "items.create", input: { type: "work", title: "Plain" }, authority: as, reason: "after" });
    assert.ok(after.ok, JSON.stringify(after));
    assert.equal((await s.refusals.list({ by: "acme" })).items.length, 2);
    assert.equal(![...s.rt.fibers].some((f) => f.plugin.id === "acme"), true);
  } finally {
    remote.close();
    await s.stop();
  }
});

test("a check that doesn't answer in time refuses, and the refusal is recorded", async () => {
  const s = await setup({ wait: 50 });
  const remote = await connect(s.url, "slow", (ask) => (ask.kind === "check" ? undefined : {}));
  try {
    assert.equal((await remote.add("check", { name: "never", types: ["work"] })).error, undefined);
    const out = await s.invoke.invoke({ action: "items.create", input: { type: "work", title: "Waits" }, authority: as, reason: "wait" });
    assert.ok(!out.ok);
    assert.equal(out.refused.code, "bridge.no_answer");
    assert.equal((await s.refusals.list({ action: "items.create" })).items[0]?.refused.code, "bridge.no_answer");
  } finally {
    remote.close();
    await s.stop();
  }
});

test("a plugin at a distance can't take a loaded plugin's or the spec's name, and isn't possible unless configured", async () => {
  // Never handed the loader, nor anything but what it adds through.
  assert.deepEqual([...REMOTE_INJECT], ["types.define", "action.register", "graph.stage", "graph.read"]);
  const s = await setup();
  try {
    for (const id of ["items", "loader", "action", "Bad Name"]) {
      const r = await connect(s.url, id, () => undefined);
      assert.match(r.joined.error ?? "", /taken|lowercase/, id);
      r.close();
    }
  } finally {
    await s.stop();
  }
  const off = await setup(null);
  try {
    const r = await connect(off.url, "acme", () => undefined);
    assert.match(r.joined.error ?? "", /no plugins at a distance/);
    r.close();
  } finally {
    await off.stop();
  }
});
