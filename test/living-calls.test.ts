/**
 * Calls and watches when a plugin changes under them (what plugins/living
 * needs of action and bridge): old code saves nothing, and a page hears of
 * new keys, makes its watches again, and can't call with an old copy.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ActionInvoke, ActionRegister } from "../spec/action.ts";
import type { Dispose, Json } from "../spec/common.ts";
import type { GraphRead } from "../spec/graph.ts";
import { Runtime, type Context, type Plugin } from "../runtime/core.ts";
import { Loader, type Entry } from "../runtime/loader.ts";
import action from "../plugins/action/index.ts";
import client from "../plugins/bridge/client.ts";
import server, { KEYS, SERVE, type BridgeServe } from "../plugins/bridge/server.ts";
import graph from "../plugins/graph/index.ts";

const BASE = "mem:/plugins/";

const until = async (ok: () => boolean) => {
  for (let i = 0; i < 400 && !ok(); i++) await new Promise((r) => setTimeout(r, 5));
  assert.ok(ok());
};

test("a call whose action is replaced, reloaded or turned off while it runs saves nothing, nested ones included; one that only reads still answers", async () => {
  let gate!: Promise<void>;
  let release!: () => void;
  let began!: () => void;
  const shop = (label: string): Plugin => ({
    id: "shop",
    inject: ["action.register"],
    apply(ctx: Context) {
      ctx.get<ActionRegister>("action.register").register({
        name: "shop.add",
        title: "Add",
        input: { type: "object" },
        async run(input: any, call) {
          if (input.wait) {
            began();
            await gate;
          }
          if (input.id) call.write([["+", input.id, "type", "work"], ["+", input.id, "title", label]]);
          return label;
        },
      });
    },
  });
  const outer: Plugin = {
    id: "outer",
    inject: ["action.register"],
    apply(ctx: Context) {
      ctx.get<ActionRegister>("action.register").register({
        name: "outer.both",
        title: "Both",
        input: { type: "object" },
        async run(input: any, call) {
          await call.call("shop.add", {});
          began();
          await gate;
          call.write([["+", input.id, "type", "work"], ["+", input.id, "title", "outer"]]);
          return "outer";
        },
      });
    },
  };
  const probe: Plugin = { id: "probe", inject: ["action.invoke", "graph.read"], apply() {} };
  const modules: Record<string, Plugin> = { graph, action, probe, outer, one: shop("one"), two: shop("two") };
  const rt = new Runtime();
  const loader = new Loader(rt, { base: BASE, import: async (url) => ({ default: modules[url.slice(BASE.length, -3)] }) });
  const tree = (plugin: string, disabled = false): Entry[] => [
    ...["graph", "action", "probe", "outer"].map((id) => ({ id, plugin: `${id}.ts` })),
    { id: "shop", plugin: `${plugin}.ts`, disabled },
  ];
  await loader.apply(tree("one"));
  await rt.settle();
  const ctx = loader.fiber("probe")!.ctx;
  const during = async (name: string, input: Json, then: () => Promise<unknown>) => {
    gate = new Promise((ok) => (release = ok));
    const started = new Promise<void>((ok) => (began = ok));
    const call = ctx.get<ActionInvoke>("action.invoke").invoke({ action: name, input, authority: { of: "agent", basis: "a test" }, reason: "try" });
    await started;
    await then();
    release();
    return call;
  };
  const changed = (out: Awaited<ReturnType<typeof during>>) => {
    assert.ok(!out.ok, JSON.stringify(out));
    assert.equal(out.refused.code, "action.changed");
    assert.deepEqual(out.refused.detail, { changed: ["shop.add"] });
  };
  try {
    changed(await during("shop.add", { id: "a", wait: true }, () => loader.apply(tree("two"))));
    changed(await during("shop.add", { id: "b", wait: true }, () => loader.reload([loader.url("two.ts")])));
    changed(await during("outer.both", { id: "c" }, () => loader.apply(tree("one"))));
    const read = await during("shop.add", { wait: true }, () => loader.apply(tree("two")));
    assert.ok(read.ok && read.output === "one", "only read: the old answer comes back");
    changed(await during("shop.add", { id: "d", wait: true }, () => loader.apply(tree("two", true))));
    assert.deepEqual(await ctx.get<GraphRead>("graph.read").get(["a", "b", "c", "d"]), [null, null, null, null]);
    // Nothing changed under it: saved, as before.
    await loader.apply(tree("two"));
    assert.ok((await during("shop.add", { id: "e", wait: true }, async () => {})).ok);
  } finally {
    await loader.apply([]);
  }
});

test("a page hears of a key served later, makes its watches again when its plugin reloads, and an old copy's calls and news are refused", async () => {
  const g = globalThis as Record<string, unknown>;
  const was = g.EventSource;
  const sources: { close(): void }[] = [];
  // An EventSource over fetch: enough for the bridge's stream.
  g.EventSource = class {
    static CLOSED = 2;
    readyState = 1;
    onmessage: ((e: { data: string }) => void) | null = null;
    onerror: (() => void) | null = null;
    private stop = new AbortController();
    constructor(url: string) {
      sources.push(this);
      void this.read(url).catch(() => {});
    }
    private async read(url: string) {
      const res = await fetch(url, { signal: this.stop.signal });
      const decoder = new TextDecoder();
      let rest = "";
      for await (const part of res.body as unknown as AsyncIterable<Uint8Array>) {
        const all = (rest + decoder.decode(part, { stream: true })).split("\n\n");
        rest = all.pop()!;
        for (const m of all) if (m.startsWith("data: ")) this.onmessage?.({ data: m.slice(6) });
      }
    }
    close() {
      this.stop.abort();
    }
  };
  const stub: Plugin = {
    id: "stub",
    apply(ctx: Context) {
      for (const k of KEYS) ctx.provide(k, () => ({ nodes: () => [], list: () => [], all: () => [], marks: () => [], watch: () => () => {} }));
    },
  };
  let say!: (x: string) => void;
  let live = "v1";
  const make = (label: string): Plugin => ({
    id: "late",
    inject: [SERVE],
    apply(ctx: Context) {
      const on = new Set<(x: string) => void>();
      say = (x) => on.forEach((f) => f(`${label} ${x}`));
      const b = ctx.get<BridgeServe>(SERVE);
      b.serve("late.read", {
        read: () => label,
        watch: (f: (x: string) => void) => {
          on.add(f);
          return () => void on.delete(f);
        },
      });
      // One with a copy kept in the page.
      b.serve("late.list", { names: () => [label], watch: () => () => {} }, "names");
      b.guard((code) => (code.startsWith("/ext/@x/") && code !== `/ext/@x/${live}/page.ts` ? "an old copy" : undefined));
    },
  });
  const modules: Record<string, Plugin> = { stub, one: make("one"), two: make("two"), bridge: server as Plugin };
  let port = 0;
  const rt = new Runtime();
  const loader = new Loader(rt, { base: BASE, import: async (url) => ({ default: modules[url.slice(BASE.length, -3)] }) });
  const tree = (late?: string): Entry[] => [
    { id: "stub", plugin: "stub.ts" },
    { id: "bridge", plugin: "bridge.ts", config: { port: 0, onListen: (p: number) => (port = p) } },
    ...(late ? [{ id: "late", plugin: `${late}.ts` }] : []),
  ];
  const heard: string[] = [];
  let applied = 0;
  let read!: () => Promise<string>;
  let names!: () => string[];
  const user: Plugin = {
    id: "user",
    inject: ["late.read", "late.list"],
    apply(ctx: Context) {
      applied++;
      const cap = ctx.get<{ read(): Promise<string>; watch(on: (x: string) => void): Dispose }>("late.read");
      cap.watch((x) => heard.push(x));
      read = () => cap.read();
      names = () => ctx.get<{ names(): string[] }>("late.list").names();
    },
  };
  const pageRt = new Runtime();
  const errors: unknown[] = [];
  pageRt.onError = (_f, e) => errors.push(e);
  const page = new Loader(pageRt, { base: "http://page/", import: async (url) => ({ default: url.endsWith("bridge.ts") ? client : user }) });
  try {
    await loader.apply(tree());
    await page.apply([
      { id: "bridge", plugin: "bridge.ts", config: { url: `http://127.0.0.1:${port}/` } },
      { id: "user", plugin: "/ext/@x/v1/page.ts" },
    ]);
    assert.equal(applied, 0, "its key isn't served yet");
    await loader.apply(tree("one"));
    await until(() => applied === 1);
    await new Promise((r) => setTimeout(r, 50));
    say("a");
    await until(() => heard.length === 1);
    assert.equal(await read(), "one");
    assert.deepEqual(names(), ["one"]);

    // Its plugin reloads: what uses the key here stays, and hears the new one.
    await loader.apply(tree("two"));
    await until(() => names()[0] === "two");
    await new Promise((r) => setTimeout(r, 50));
    say("b");
    await until(() => heard.length === 2);
    assert.deepEqual(heard, ["one a", "two b"]);
    assert.equal(applied, 1, "it wasn't reloaded");

    // The server runs another copy than this page: no calls, no news.
    live = "v2";
    await assert.rejects(read(), /an old copy/);
    say("c");
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(heard.length, 2);
    assert.deepEqual(errors, []);
  } finally {
    await page.apply([]);
    for (const s of sources) s.close();
    await loader.apply([]);
    g.EventSource = was;
  }
});

test("a page that comes back to a restarted server before a plugin has its key there makes its watches again once it has", async () => {
  const g = globalThis as Record<string, unknown>;
  const was = { EventSource: g.EventSource, fetch: g.fetch };
  let source!: { onmessage: ((e: { data: string }) => void) | null };
  const watched: string[] = [];
  g.EventSource = class {
    static CLOSED = 2;
    readyState = 1;
    onmessage: ((e: { data: string }) => void) | null = null;
    onerror: (() => void) | null = null;
    constructor() {
      source = this;
    }
    close() {}
  };
  const both = { keys: ["late.read"], sync: {}, made: { "late.read": 1 } };
  g.fetch = async (url: string, init?: { body?: string }) => {
    const msg = init?.body ? JSON.parse(init.body) : {};
    if (url.endsWith("/watch")) watched.push(msg.stream);
    return { json: async () => (url.endsWith("/caps") ? structuredClone(both) : { ok: true }) } as Response;
  };
  const user: Plugin = { id: "user", inject: ["late.read"], apply: (ctx: Context) => void ctx.get<{ watch(on: () => void): Dispose }>("late.read").watch(() => {}) };
  const rt = new Runtime();
  const loader = new Loader(rt, { base: "http://page/", import: async (url) => ({ default: url.endsWith("bridge.ts") ? client : user }) });
  const send = (m: unknown) => source.onmessage!({ data: JSON.stringify(m) });
  try {
    const applied = loader.apply([{ id: "bridge", plugin: "bridge.ts", config: { url: "http://bridge/" } }, { id: "user", plugin: "user.ts" }]);
    await until(() => !!source);
    send({ stream: "s1", caps: both });
    await applied;
    await until(() => watched.includes("s1"));
    // The server starts again and counts from nothing: the key isn't there yet, then is, for the first time.
    send({ stream: "s2", caps: { keys: [], sync: {}, made: {} } });
    await new Promise((r) => setTimeout(r, 20));
    const before = watched.length;
    send({ caps: both });
    await until(() => watched.length === before + 1);
    assert.equal(watched.at(-1), "s2");
  } finally {
    await loader.apply([]);
    g.EventSource = was.EventSource;
    g.fetch = was.fetch;
  }
});

test("many changes at once refresh a page's copy once, and once more for all that came meanwhile", async () => {
  const g = globalThis as Record<string, unknown>;
  const was = { EventSource: g.EventSource, fetch: g.fetch };
  let source!: { onmessage: ((e: { data: string }) => void) | null };
  g.EventSource = class {
    static CLOSED = 2;
    readyState = 1;
    onmessage: ((e: { data: string }) => void) | null = null;
    onerror: (() => void) | null = null;
    constructor() {
      source = this;
    }
    close() {}
  };
  let reads = 0;
  let value = 0;
  let watch = 0;
  g.fetch = async (url: string, init?: { body?: string }) => {
    const msg = init?.body ? JSON.parse(init.body) : {};
    if (url.endsWith("/watch")) watch = msg.id;
    if (!url.endsWith("/call")) return { json: async () => (url.endsWith("/caps") ? { keys: ["late.list"], sync: { "late.list": "names" } } : { ok: true }) } as Response;
    reads++;
    const now = value;
    await new Promise((r) => setTimeout(r, 10));
    return { json: async () => ({ value: now }) } as Response;
  };
  let names!: () => number;
  const user: Plugin = { id: "user", inject: ["late.list"], apply: (ctx: Context) => void (names = () => ctx.get<{ names(): number }>("late.list").names()) };
  const rt = new Runtime();
  const loader = new Loader(rt, { base: "http://page/", import: async (url) => ({ default: url.endsWith("bridge.ts") ? client : user }) });
  const send = (m: unknown) => source.onmessage!({ data: JSON.stringify(m) });
  try {
    const applied = loader.apply([{ id: "bridge", plugin: "bridge.ts", config: { url: "http://bridge/" } }, { id: "user", plugin: "user.ts" }]);
    await until(() => !!source);
    send({ stream: "s1" });
    await applied;
    await until(() => !!names);
    reads = 0;
    for (let i = 1; i <= 24; i++) {
      value = i;
      send({ watch, args: [] });
    }
    await until(() => names() === 24);
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(reads, 2, "one under way, and one for the rest");
    value = 25;
    send({ watch, args: [] });
    await until(() => names() === 25);
    assert.equal(reads, 3, "a later change is read as before");
  } finally {
    await loader.apply([]);
    g.EventSource = was.EventSource;
    g.fetch = was.fetch;
  }
});
