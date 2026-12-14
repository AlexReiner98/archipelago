import assert from "node:assert/strict";
import { test } from "node:test";
import type { Dispose } from "../spec/common.ts";
import { Runtime, type Context, type Plugin } from "../runtime/core.ts";
import { Loader } from "../runtime/loader.ts";
import client from "../plugins/bridge/client.ts";
import server, { agentActor, INJECT, KEYS, SERVE, type BridgeServe } from "../plugins/bridge/server.ts";
import exchange from "../plugins/exchange/index.ts";
import type { ExchangeAppend, ExchangeEvent } from "../spec/exchange.ts";

/** A stand-in for the browser's EventSource: the test opens, feeds and fails each one. */
class FakeSource {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSED = 2;
  static all: FakeSource[] = [];
  readyState = FakeSource.CONNECTING;
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  url: string;
  constructor(url: string) {
    this.url = url;
    FakeSource.all.push(this);
  }
  send(value: unknown) {
    this.readyState = FakeSource.OPEN;
    this.onmessage?.({ data: JSON.stringify(value) });
  }
  /** What a browser does on an answer that isn't the stream (a proxy's 502): close for good. */
  fail() {
    this.readyState = FakeSource.CLOSED;
    this.onerror?.();
  }
  close() {
    this.readyState = FakeSource.CLOSED;
  }
}

const until = async (ok: () => boolean) => {
  for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 5));
  assert.ok(ok());
};

test("a stream the browser closes for good is opened again, and the watches made on it", async () => {
  const g = globalThis as Record<string, unknown>;
  const was = { EventSource: g.EventSource, fetch: g.fetch };
  const watched: { stream: string; key: string }[] = [];
  FakeSource.all = [];
  g.EventSource = FakeSource;
  g.fetch = async (url: string, init?: { body?: string }) => {
    const path = url.replace("http://bridge/", "");
    const msg = init?.body ? JSON.parse(init.body) : {};
    if (path === "watch") watched.push({ stream: msg.stream, key: msg.key });
    const value = path === "caps" ? { keys: ["graph.watch"], sync: {} } : { ok: true };
    return { json: async () => value } as Response;
  };
  const heard: unknown[] = [];
  const consumer: Plugin = {
    id: "consumer",
    inject: ["graph.watch"],
    apply(ctx: Context) {
      ctx.get<{ watch(f: unknown, on: (c: unknown) => void): Dispose }>("graph.watch").watch({ after: "1" }, (c) => heard.push(c));
    },
  };
  const rt = new Runtime();
  const errors: unknown[] = [];
  rt.onError = (_f, e) => errors.push(e);
  const modules: Record<string, Plugin> = { bridge: client as Plugin, consumer };
  const loader = new Loader(rt, { base: "mem:/", import: async (u) => ({ default: modules[u.slice("mem:/".length, -3)] }) });
  try {
    const applied = loader.apply([
      { id: "bridge", plugin: "bridge.ts", config: { url: "http://bridge/", retry: 5 } },
      { id: "consumer", plugin: "consumer.ts" },
    ]);
    await until(() => FakeSource.all.length === 1);
    FakeSource.all[0]!.send({ stream: "s1" });
    await applied;
    await rt.settle();
    await until(() => watched.some((w) => w.stream === "s1"));

    // The server restarts behind a proxy: the browser gets a 502 and gives up.
    FakeSource.all[0]!.fail();
    await until(() => FakeSource.all.length === 2);
    FakeSource.all[1]!.send({ stream: "s2" });
    await until(() => watched.some((w) => w.stream === "s2" && w.key === "graph.watch"));

    // What the new stream carries reaches the watch.
    FakeSource.all[1]!.send({ watch: 1, args: [{ id: "c9" }] });
    assert.deepEqual(heard, [{ id: "c9" }]);

    // A stream that is only reconnecting (a network error) is left to the browser.
    FakeSource.all[1]!.readyState = FakeSource.CONNECTING;
    FakeSource.all[1]!.onerror?.();
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(FakeSource.all.length, 2);
    assert.deepEqual(errors, []);
  } finally {
    await loader.apply([]);
    g.EventSource = was.EventSource;
    g.fetch = was.fetch;
  }
});

test("a copy read while the map isn't answering is read again: at the start a few times, behind a new stream until read; never an unhandled failure", async () => {
  const g = globalThis as Record<string, unknown>;
  const was = { EventSource: g.EventSource, fetch: g.fetch };
  FakeSource.all = [];
  g.EventSource = FakeSource;
  let down = 2;
  let reads = 0;
  let value = ["t1"];
  g.fetch = async (url: string) => {
    const path = url.replace("http://bridge/", "");
    if (path === "caps") return { json: async () => ({ keys: ["types.read"], sync: { "types.read": "all" } }) } as Response;
    if (path === "call") {
      reads++;
      // The door's answer while the map restarts behind it.
      if (down > 0) return down--, { json: async () => ({ error: "the map isn't answering" }) } as Response;
      return { json: async () => ({ value }) } as Response;
    }
    if (path === "watch") throw new TypeError("fetch failed");
    return { json: async () => ({ ok: true }) } as Response;
  };
  const unhandled: unknown[] = [];
  const onUnhandled = (e: unknown) => unhandled.push(e);
  process.on("unhandledRejection", onUnhandled);
  let types: { all(): unknown } | undefined;
  const consumer: Plugin = { id: "consumer", inject: ["types.read"], apply: (ctx: Context) => void (types = ctx.get<{ all(): unknown }>("types.read")) };
  const rt = new Runtime();
  const errors: unknown[] = [];
  rt.onError = (_f, e) => errors.push(e);
  const modules: Record<string, Plugin> = { bridge: client as Plugin, consumer };
  const loader = new Loader(rt, { base: "mem:/", import: async (u) => ({ default: modules[u.slice("mem:/".length, -3)] }) });
  try {
    const applied = loader.apply([
      { id: "bridge", plugin: "bridge.ts", config: { url: "http://bridge/", retry: 5 } },
      { id: "consumer", plugin: "consumer.ts" },
    ]);
    await until(() => FakeSource.all.length === 1);
    FakeSource.all[0]!.send({ stream: "s1" });
    await applied;
    await rt.settle();
    assert.deepEqual([reads, types?.all(), errors], [3, ["t1"], []], "started on the third read");

    // The map restarts: a new stream, and its first reads fail. The old copy stays; it is read again until it is.
    down = 3;
    value = ["t2"];
    FakeSource.all[0]!.fail();
    await until(() => FakeSource.all.length === 2);
    FakeSource.all[1]!.send({ stream: "s2" });
    await until(() => (types?.all() as string[])[0] === "t2");
    assert.equal(reads, 7);
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual([unhandled, errors], [[], []], "nothing unhandled: a plugin at a distance keeps running");
  } finally {
    process.off("unhandledRejection", onUnhandled);
    await loader.apply([]);
    g.EventSource = was.EventSource;
    g.fetch = was.fetch;
  }
});

test("a caller through the bridge may say it is an agent, and acts as that agent; never as another person", async () => {
  // Every key a stand-in; action.invoke answers with who called it.
  const stub: Plugin = {
    id: "stub",
    apply(ctx: Context) {
      for (const k of INJECT) ctx.provide(k, (caller) => (k === "action.invoke" ? { invoke: async () => ({ actor: caller.actor ?? null }) } : {}));
    },
  };
  let port = 0;
  const rt = new Runtime();
  const loader = new Loader(rt, { base: "mem:/", import: async (u) => ({ default: u.endsWith("stub.ts") ? stub : (server as Plugin) }) });
  await loader.apply([
    { id: "stub", plugin: "stub.ts" },
    { id: "bridge", plugin: "bridge.ts", config: { port: 0, actor: { id: "person:owner", kind: "person" }, onListen: (p: number) => (port = p) } },
  ]);
  const call = async (extra: Record<string, unknown>) => {
    const r = await fetch(`http://127.0.0.1:${port}/call`, { method: "POST", body: JSON.stringify({ key: "action.invoke", method: "invoke", args: [{}], ...extra }) });
    return (await r.json()) as { value?: { actor: unknown }; error?: string };
  };
  try {
    assert.ok(port > 0);
    // No actor named: the person at the page, as before.
    assert.deepEqual((await call({})).value, { actor: { id: "person:owner", kind: "person" } });
    // An agent named: that agent.
    assert.deepEqual((await call({ actor: { id: "agent:script", kind: "agent" } })).value, { actor: { id: "agent:script", kind: "agent" } });
    // A person, or an id that isn't one, is refused, and nothing is called.
    assert.match((await call({ actor: { id: "person:someone", kind: "person" } })).error ?? "", /only an agent/);
    assert.match((await call({ actor: { id: "bad id\n", kind: "agent" } })).error ?? "", /an id of/);
    // The page's own calls are untouched by the one before.
    assert.deepEqual((await call({})).value, { actor: { id: "person:owner", kind: "person" } });
    assert.equal(agentActor(undefined), undefined);
  } finally {
    await loader.apply([]);
  }
});

test("on a shared map, each call acts as the person the host in front names, and one it names nobody for is refused", async () => {
  const stub: Plugin = {
    id: "stub",
    apply(ctx: Context) {
      for (const k of INJECT) ctx.provide(k, (caller) => (k === "action.invoke" ? { invoke: async () => ({ actor: caller.actor ?? null }) } : {}));
    },
  };
  let port = 0;
  const rt = new Runtime();
  const loader = new Loader(rt, { base: "mem:/", import: async (u) => ({ default: u.endsWith("stub.ts") ? stub : (server as Plugin) }) });
  await loader.apply([
    { id: "stub", plugin: "stub.ts" },
    { id: "bridge", plugin: "bridge.ts", config: { port: 0, actor: { id: "person:owner", kind: "person" }, personHeader: "X-Archipelago-Person", onListen: (p: number) => (port = p) } },
  ]);
  const call = async (headers: Record<string, string>, extra: Record<string, unknown> = {}) => {
    const r = await fetch(`http://127.0.0.1:${port}/call`, { method: "POST", headers, body: JSON.stringify({ key: "action.invoke", method: "invoke", args: [{}], ...extra }) });
    return (await r.json()) as { value?: { actor: unknown }; error?: string };
  };
  try {
    // Two people on one map: each call is theirs, never the page's own actor.
    assert.deepEqual((await call({ "x-archipelago-person": "acc_pat" })).value, { actor: { id: "person:acc_pat", kind: "person" } });
    assert.deepEqual((await call({ "x-archipelago-person": "acc_sam" })).value, { actor: { id: "person:acc_sam", kind: "person" } });
    // An agent a person's script names is still that agent.
    assert.deepEqual((await call({ "x-archipelago-person": "acc_pat" }, { actor: { id: "agent:script", kind: "agent" } })).value, { actor: { id: "agent:script", kind: "agent" } });
    // Nobody named, or an id that isn't one: refused, and nothing is called as the owner.
    assert.match((await call({})).error ?? "", /no person/);
    assert.match((await call({}, { actor: { id: "agent:script", kind: "agent" } })).error ?? "", /no person/);
    assert.match((await call({ "x-archipelago-person": "pat smith" })).error ?? "", /person: one id/);
    assert.match((await call({ "x-archipelago-person": "acc:owner" })).error ?? "", /person: one id/);
  } finally {
    await loader.apply([]);
  }
});

test("a plugin from elsewhere has the bridge serve a key of its own, until it unloads", async () => {
  const stub: Plugin = {
    id: "stub",
    apply(ctx: Context) {
      for (const k of INJECT) ctx.provide(k, () => ({}));
    },
  };
  // What a plugin folder's plugin does with a key it injects: hands it to the bridge.
  const loop: Plugin = {
    id: "loop",
    inject: [SERVE],
    apply(ctx: Context) {
      ctx.get<BridgeServe>(SERVE).serve("verdict.read", { of: async (run: string) => `verdicts of ${run}` });
    },
  };
  const modules: Record<string, Plugin> = { stub, loop, bridge: server as Plugin };
  let port = 0;
  const rt = new Runtime();
  const loader = new Loader(rt, { base: "mem:/", import: async (u) => ({ default: modules[u.slice("mem:/".length, -3)] }) });
  const tree = (withLoop: boolean) => [
    { id: "stub", plugin: "stub.ts" },
    { id: "bridge", plugin: "bridge.ts", config: { port: 0, onListen: (p: number) => (port = p) } },
    { id: "loop", plugin: "loop.ts", disabled: !withLoop },
  ];
  const caps = async () => ((await (await fetch(`http://127.0.0.1:${port}/caps`)).json()) as { keys: string[] }).keys;
  const call = async () =>
    (await (await fetch(`http://127.0.0.1:${port}/call`, { method: "POST", body: JSON.stringify({ key: "verdict.read", method: "of", args: ["r1"] }) })).json()) as { value?: string; error?: string };
  try {
    await loader.apply(tree(true));
    await rt.settle();
    assert.ok((await caps()).includes("verdict.read"));
    assert.equal((await call()).value, "verdicts of r1");
    // The plugin unloads: its key goes, and the bridge serves the core's alone.
    await loader.apply(tree(false));
    await rt.settle();
    assert.deepEqual(await caps(), [...KEYS]);
    assert.match((await call()).error ?? "", /not served/);
  } finally {
    await loader.apply([]);
  }
});

test("a watch through the bridge is only a watch, and on a shared map runs as the person who asked, on their own stream", async () => {
  const invoked: unknown[] = [];
  const watchers: unknown[] = [];
  const stub: Plugin = {
    id: "stub",
    apply(ctx: Context) {
      for (const k of INJECT)
        ctx.provide(k, (caller) =>
          k === "action.invoke"
            ? { invoke: async () => void invoked.push(caller.actor ?? null) }
            : k === "graph.watch"
              ? { watch: (on: (who: unknown) => void) => (watchers.push(caller.actor ?? null), on(caller.actor ?? null), () => {}) }
              : {},
        );
    },
  };
  let port = 0;
  const rt = new Runtime();
  const loader = new Loader(rt, { base: "mem:/", import: async (u) => ({ default: u.endsWith("stub.ts") ? stub : (server as Plugin) }) });
  await loader.apply([
    { id: "stub", plugin: "stub.ts" },
    { id: "bridge", plugin: "bridge.ts", config: { port: 0, actor: { id: "person:owner", kind: "person" }, personHeader: "X-Archipelago-Person", onListen: (p: number) => (port = p) } },
  ]);
  const aborts: AbortController[] = [];
  // Opens a stream as a person; answers its id and what comes down it.
  const open = async (person: string) => {
    const ac = new AbortController();
    aborts.push(ac);
    const r = await fetch(`http://127.0.0.1:${port}/events`, { headers: { "x-archipelago-person": person }, signal: ac.signal });
    const reader = r.body!.getReader();
    const heard: any[] = [];
    let text = "";
    const first = new Promise<string>((ok) => {
      void (async () => {
        for (;;) {
          const { value, done } = await reader.read().catch(() => ({ value: undefined, done: true }));
          if (done) return;
          text += new TextDecoder().decode(value);
          let i;
          while ((i = text.indexOf("\n\n")) >= 0) {
            const line = text.slice(0, i);
            text = text.slice(i + 2);
            if (!line.startsWith("data: ")) continue;
            const m = JSON.parse(line.slice(6));
            if (m.stream) ok(m.stream);
            else heard.push(m);
          }
        }
      })();
    });
    return { stream: await first, heard };
  };
  const watch = async (headers: Record<string, string>, msg: Record<string, unknown>) =>
    (await (await fetch(`http://127.0.0.1:${port}/watch`, { method: "POST", headers, body: JSON.stringify(msg) })).json()) as { ok?: true; error?: string };
  try {
    const pat = await open("acc_pat");
    const as = { "x-archipelago-person": "acc_pat" };
    // Any method other than watch is refused, and nothing is called as the owner.
    assert.match((await watch(as, { stream: pat.stream, id: 1, key: "action.invoke", method: "invoke", args: [{}] })).error ?? "", /watch only/);
    assert.match((await watch(as, { stream: pat.stream, id: 1, key: "graph.watch", method: "watch", args: { 0: 1 } })).error ?? "", /args: a list/);
    assert.deepEqual(invoked, []);
    // Without a person, or on someone else's stream: refused.
    assert.match((await watch({}, { stream: pat.stream, id: 1, key: "graph.watch", method: "watch", args: [] })).error ?? "", /no person/);
    assert.match((await watch({ "x-archipelago-person": "acc_sam" }, { stream: pat.stream, id: 1, key: "graph.watch", method: "watch", args: [] })).error ?? "", /no such stream/);
    assert.deepEqual(watchers, []);
    // A watch with the person's header runs as that person, and its calls come down their stream.
    assert.deepEqual(await watch(as, { stream: pat.stream, id: 1, key: "graph.watch", method: "watch", args: [] }), { ok: true });
    assert.deepEqual(watchers, [{ id: "person:acc_pat", kind: "person" }]);
    await until(() => pat.heard.length === 1);
    assert.deepEqual(pat.heard[0], { watch: 1, args: [{ id: "person:acc_pat", kind: "person" }] });
  } finally {
    for (const ac of aborts) ac.abort();
    await loader.apply([]);
  }
});

test("on a shared map the bridge serves each person their own exchange: a colleague's runs only to an admin who asks", async () => {
  // The real exchange, and stand-ins for the bridge's other keys.
  const rest: Plugin = {
    id: "rest",
    apply(ctx: Context) {
      for (const k of INJECT) if (!k.startsWith("exchange.")) ctx.provide(k, () => ({}));
    },
  };
  const probe: Plugin = { id: "probe", inject: ["exchange.append"], apply() {} };
  const modules: Record<string, Plugin> = { exchange: exchange as Plugin, rest, probe, bridge: server as Plugin };
  const begin = (run: string, person?: string): Omit<ExchangeEvent, "id" | "seq"> => ({
    run,
    time: "2026-12-06T09:00:00Z",
    direction: "from_agent",
    kind: "begin",
    detail: { run, started: "2026-12-06T09:00:00Z", ...(person ? { facts: { person } } : {}) } as unknown as ExchangeEvent["detail"],
  });
  const prompt = (run: string, text: string): Omit<ExchangeEvent, "id" | "seq"> => ({
    run,
    time: "2026-12-06T09:01:00Z",
    place: "prompt",
    direction: "to_agent",
    kind: "say",
    node: "words/a",
    text,
  });
  for (const shared of [true, false]) {
    let port = 0;
    const rt = new Runtime();
    const loader = new Loader(rt, { base: "mem:/", import: async (u) => ({ default: modules[u.slice("mem:/".length, -3)] }) });
    const config = { port: 0, actor: { id: "person:owner", kind: "person" }, onListen: (p: number) => (port = p) };
    await loader.apply([
      { id: "exchange", plugin: "exchange.ts" },
      { id: "rest", plugin: "rest.ts" },
      { id: "probe", plugin: "probe.ts" },
      { id: "bridge", plugin: "bridge.ts", config: shared ? { ...config, personHeader: "X-Archipelago-Person", admins: ["acc_admin"] } : config },
    ]);
    const append = loader.fiber("probe")!.ctx.get<ExchangeAppend>("exchange.append");
    await append.append(begin("pat-1", "acc_pat"));
    await append.append(begin("sam-1", "acc_sam"));
    await append.append(begin("none"));
    await append.append(prompt("pat-1", "pat's prompt"));
    await append.append(prompt("sam-1", "sam's prompt"));
    const call = async (person: string | undefined, method: string, args: unknown[] = [], extra: Record<string, unknown> = {}) => {
      const headers: Record<string, string> = person ? { "x-archipelago-person": person } : {};
      const r = await fetch(`http://127.0.0.1:${port}/call`, { method: "POST", headers, body: JSON.stringify({ key: "exchange.read", method, args, ...extra }) });
      return (await r.json()) as { value?: any; error?: string };
    };
    const runs = async (person?: string, extra?: Record<string, unknown>) => {
      const r = await call(person, "runs", [], extra);
      return r.error ?? (r.value.items as { run: string }[]).map((x) => x.run).sort();
    };
    const aborts: AbortController[] = [];
    try {
      if (!shared) {
        // One person's own map: nothing changes, every run is theirs to read.
        assert.deepEqual(await runs(), ["none", "pat-1", "sam-1"]);
        assert.equal((await call(undefined, "events", ["sam-1"])).value.items.length, 2);
        continue;
      }
      // Each member reads only the runs they began.
      assert.deepEqual(await runs("acc_pat"), ["pat-1"]);
      assert.deepEqual(await runs("acc_sam"), ["sam-1"]);
      assert.deepEqual(await runs("acc_kim"), []);
      assert.deepEqual((await call("acc_pat", "events", ["sam-1"])).value, { items: [] });
      assert.deepEqual((await call("acc_pat", "said", ["words/a"])).value.items.map((e: ExchangeEvent) => e.text), ["pat's prompt"]);
      // Naming an agent doesn't widen it: the person behind the call is still the one reading.
      assert.deepEqual(await runs("acc_pat", { actor: { id: "agent:script", kind: "agent" } }), ["pat-1"]);
      // Everyone's runs: only an admin, and only by asking.
      assert.match(String(await runs("acc_pat", { everyone: true })), /only an admin/);
      assert.deepEqual(await runs("acc_admin"), []);
      assert.deepEqual(await runs("acc_admin", { everyone: true }), ["none", "pat-1", "sam-1"]);

      // A watch hears only the person's own runs; asking for everyone is refused to a member.
      const ac = new AbortController();
      aborts.push(ac);
      const res = await fetch(`http://127.0.0.1:${port}/events`, { headers: { "x-archipelago-person": "acc_pat" }, signal: ac.signal });
      const reader = res.body!.getReader();
      const heard: any[] = [];
      let stream = "";
      void (async () => {
        let text = "";
        for (;;) {
          const { value, done } = await reader.read().catch(() => ({ value: undefined, done: true }));
          if (done) return;
          text += new TextDecoder().decode(value);
          let i;
          while ((i = text.indexOf("\n\n")) >= 0) {
            const line = text.slice(0, i);
            text = text.slice(i + 2);
            if (!line.startsWith("data: ")) continue;
            const m = JSON.parse(line.slice(6));
            if (m.stream) stream = m.stream;
            else heard.push(m);
          }
        }
      })();
      await until(() => !!stream);
      const watch = async (extra: Record<string, unknown> = {}) =>
        (await (
          await fetch(`http://127.0.0.1:${port}/watch`, {
            method: "POST",
            headers: { "x-archipelago-person": "acc_pat" },
            body: JSON.stringify({ stream, id: 1, key: "exchange.watch", method: "watch", args: [{}], ...extra }),
          })
        ).json()) as { ok?: true; error?: string };
      assert.match((await watch({ everyone: true })).error ?? "", /only an admin/);
      assert.deepEqual(await watch(), { ok: true });
      await append.append(prompt("sam-1", "sam again"));
      await append.append(prompt("pat-1", "pat again"));
      await until(() => heard.length === 1);
      await new Promise((ok) => setTimeout(ok, 50));
      assert.deepEqual(heard.map((m) => [m.watch, m.args[0].run, m.args[0].text]), [[1, "pat-1", "pat again"]]);
    } finally {
      for (const ac of aborts) ac.abort();
      await loader.apply([]);
    }
  }
});
