/**
 * Who a call is for, all the way down (runtime/core.ts, `caller.as`): a call
 * that comes in for a person or an agent, at the bridge or as a scripted run,
 * names that actor to every capability it reaches, three calls deep, through
 * awaits and timers: the value its database transaction sets as `app.actor`.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { AgentRun } from "../spec/agent.ts";
import type { Actor } from "../spec/common.ts";
import { Runtime, type Context, type Plugin } from "../runtime/core.ts";
import { Loader } from "../runtime/loader.ts";
import server, { INJECT, SERVE, type BridgeServe } from "../plugins/bridge/server.ts";
import { playAs } from "../plugins/scripted/index.ts";

const PAT: Actor = { id: "person:pat@example.org", kind: "person" };
const later = () => new Promise((r) => setTimeout(r, 2));

/** Three plugins in a chain, each calling the next from its own context, after an await. The last records what it is told. */
function chain(seen: string[]): Plugin[] {
  const three: Plugin = {
    id: "three",
    apply(ctx: Context) {
      ctx.provide("probe.three", (caller) => ({
        go: async () => {
          await later();
          seen.push(caller.as);
          return caller.as;
        },
      }));
    },
  };
  const two: Plugin = {
    id: "two",
    inject: ["probe.three"],
    apply(ctx: Context) {
      ctx.provide("probe.two", () => ({ go: async () => (await later(), ctx.get<{ go(): Promise<string> }>("probe.three").go()) }));
    },
  };
  const one: Plugin = {
    id: "one",
    inject: ["probe.two"],
    apply(ctx: Context) {
      ctx.provide("probe.one", () => ({ go: () => new Promise((ok) => setTimeout(() => ok(ctx.get<{ go(): Promise<string> }>("probe.two").go()), 1)) }));
    },
  };
  return [three, two, one];
}

test("a call at the bridge is for its person three calls deep; an agent it names and a served key too", async () => {
  const seen: string[] = [];
  // The core's keys, each the first link of the chain: action.invoke's invoke and graph.watch's watch reach probe.one.
  const stub: Plugin = {
    id: "stub",
    inject: ["probe.one"],
    apply(ctx: Context) {
      const go = () => ctx.get<{ go(): Promise<string> }>("probe.one").go();
      for (const k of INJECT) ctx.provide(k, () => ({ invoke: go }));
    },
  };
  const loop: Plugin = {
    id: "loop",
    inject: [SERVE, "probe.one"],
    apply(ctx: Context) {
      const p = ctx.get<{ go(): Promise<string> }>("probe.one");
      ctx.get<BridgeServe>(SERVE).serve("probe.served", { go: () => p.go() });
    },
  };
  const modules: Record<string, Plugin> = Object.fromEntries([...chain(seen), stub, loop, server as Plugin].map((p) => [p.id, p]));
  modules.bridge = server as Plugin;
  let port = 0;
  const rt = new Runtime();
  const loader = new Loader(rt, { base: "mem:/", import: async (u) => ({ default: modules[u.slice("mem:/".length, -3)] }) });
  await loader.apply([
    ...["three", "two", "one", "stub", "loop"].map((id) => ({ id, plugin: `${id}.ts` })),
    { id: "bridge", plugin: "bridge.ts", config: { port: 0, actor: { id: "person:owner", kind: "person" }, personHeader: "X-Archipelago-Person", onListen: (p: number) => (port = p) } },
  ]);
  const call = async (key: string, method: string, extra: Record<string, unknown> = {}) => {
    const r = await fetch(`http://127.0.0.1:${port}/call`, {
      method: "POST",
      headers: { "x-archipelago-person": "pat@example.org" },
      body: JSON.stringify({ key, method, args: [], ...extra }),
    });
    return ((await r.json()) as { value?: unknown }).value;
  };
  try {
    assert.equal(await call("action.invoke", "invoke"), PAT.id);
    assert.equal(await call("action.invoke", "invoke", { actor: { id: "agent:script", kind: "agent" } }), "agent:script");
    // A key another plugin had the bridge serve: called in the person's call too.
    assert.equal(await call("probe.served", "go"), PAT.id);
    assert.deepEqual(seen, [PAT.id, "agent:script", PAT.id]);
    // The same chain started by a plugin on its own names no one: each link is told the plugin that called it.
    seen.length = 0;
    assert.equal(await loader.fiber("stub")!.ctx.get<{ go(): Promise<string> }>("probe.one").go(), "plugin:two");
    // Work a plugin starts in its own context inside a person's call is the plugin's, not the person's.
    const stubCtx = loader.fiber("stub")!.ctx;
    const inside = await stubCtx.intercept({ actor: PAT }).enter(() => stubCtx.enter(() => stubCtx.get<{ go(): Promise<string> }>("probe.one").go()));
    assert.equal(inside, "plugin:two");
  } finally {
    await loader.apply([]);
  }
});

test("a scripted run is for its agent in everything it reaches", async () => {
  const seen: string[] = [];
  // agent.run's every method reaches the chain, as a node heard at a place would.
  const agentStub: Plugin = {
    id: "agent",
    inject: ["probe.one"],
    apply(ctx: Context) {
      ctx.provide<AgentRun>("agent.run", () => {
        const go = async () => void (await ctx.get<{ go(): Promise<string> }>("probe.one").go());
        return {
          begin: async () => (await go(), {}),
          reach: async () => (await go(), { said: [] }),
          act: async () => void (await go()),
          end: async () => void (await go()),
        } as unknown as AgentRun;
      });
    },
  };
  const rt = new Runtime();
  const player = rt.root.plugin({ id: "player", inject: ["agent.run"], apply() {} });
  for (const p of [...chain(seen), agentStub]) rt.root.plugin(p);
  await rt.settle();
  const robot: Actor = { id: "agent:robot", kind: "agent" };
  await playAs(player.ctx, { steps: [] }, { actor: robot });
  assert.equal(seen.length, 3, "begin, the opening reach and end each reached the chain");
  assert.deepEqual([...new Set(seen)], [robot.id]);
});
