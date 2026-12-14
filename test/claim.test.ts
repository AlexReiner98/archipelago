/**
 * The claim plugin (plugins/claim) on the four-tool model (#129): agents
 * claim files through `do`, are refused in words when another holds them,
 * wait for them, and find who holds what with `recall`. Input in: sessions
 * and their calls; out: what the map records and what each agent is told.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ActionInvoke } from "../spec/action.ts";
import type { AgentRun, RunInfo } from "../spec/agent.ts";
import type { Dispose, Json } from "../spec/common.ts";
import type { GraphRead } from "../spec/graph.ts";
import { Runtime, type Context, type Plugin } from "../runtime/core.ts";
import { Loader, type Entry } from "../runtime/loader.ts";
import { map } from "../runtime/store.ts";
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
import work from "../plugins/work/index.ts";
import { ClaimStore } from "../plugins/claim/store.ts";
import claim, { absOf, covers, HERE, leaseHolds, noteOf, norm, planWords, repoKey, rounds, type ClaimRead, type Hold, type IntentView, type Lease } from "../plugins/claim/index.ts";

const BASE = "mem:/plugins/";
const REPO = "github.com/me/shop";

/** Serves the memory tools to the test, as an AI client's MCP session reaches them. */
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
const reader: Plugin = { id: "reader", inject: ["claim.read", "graph.read", "action.invoke"], apply() {} };

/** A map with the memory tools and claim. `restart` brings claim back knowing no session, while the map keeps its intents. */
async function boot() {
  const served = new Map<string, ToolDef>();
  const modules: Record<string, Plugin> = { graph, action, types, work, question, record, actor, links, items, schema, history, exchange, agent, host: hostPlugin(served), mcp, claim, reader };
  const rt = new Runtime();
  const errors: unknown[] = [];
  rt.onError = (_f, e) => errors.push(e);
  const loader = new Loader(rt, { base: BASE, import: async (url) => ({ default: modules[url.slice(BASE.length, -3)] }) });
  const ids = ["graph", "action", "types", "work", "question", "record", "actor", "links", "items", "schema", "history", "exchange", "agent", "host", "mcp", "claim", "reader"];
  const tree = (on: boolean, config?: unknown): Entry[] =>
    ids
      .filter((id) => on || (id !== "claim" && id !== "reader"))
      .map((id) => ({ id, plugin: `${id}.ts`, ...(id === "claim" && config ? { config } : {}) }));
  await loader.apply(tree(true));
  await rt.settle();
  const restart = async (config?: unknown) => {
    await loader.apply(tree(false));
    await rt.settle();
    await loader.apply(tree(true, config));
    await rt.settle();
  };
  const p = () => loader.fiber("reader")!.ctx;
  return {
    loader,
    served,
    errors,
    restart,
    host: () => loader.fiber("host")!.ctx,
    plan: () => p().get<ClaimRead>("claim.read").plan(),
    graph: () => p().get<GraphRead>("graph.read"),
    person: () => p().intercept({ actor: { id: "person:owner", kind: "person" } }).get<ActionInvoke>("action.invoke"),
    async close() {
      await loader.apply([]);
      await rt.settle();
    },
  };
}
type Env = Awaited<ReturnType<typeof boot>>;

/** One agent's MCP session: no folder, no repository, as a session through the relay begins. Its calls go through the memory tools. */
function session(env: Env, run: string, title: string, facts?: { [k: string]: string }) {
  const actor = { id: `e_${run}`, kind: "agent" as const };
  const ctx = () => env.host().intercept({ actor, run });
  const tr = () => ({ run, actor, agent: ctx().get<AgentRun>("agent.run"), invoke: ctx().get<ActionInvoke>("action.invoke") });
  const call = async (name: string, args: object) => {
    const out = await env.served.get(name)!.call(args as never, tr());
    let json: any;
    try {
      json = out.isError ? undefined : JSON.parse(out.text);
    } catch {}
    return { ...out, json };
  };
  return {
    run,
    begin: () => tr().agent.begin({ run, agent: actor, harness: "test", reaches: [], title, ...(facts ? { facts } : {}) }),
    /** Its session ends: as the MCP endpoint ends one idle past `idleMinutes` (plugins/claude-code); the agent may still be at work. */
    end: () => tr().agent.end(run, new Date().toISOString()),
    /** A call the session's adapter records on the exchange, as each MCP call is: the map hears the session. */
    step: () => tr().agent.act({ run, kind: "tool", by: "agent", place: "tool:mcp__archipelago__recall", time: new Date().toISOString(), input: {}, output: "ok", ok: true }),
    call,
    do: (action: string, input: object) => call("do", { action, input }),
    take: (files: string[], intent: string, more: object = {}) => call("do", { action: "claim.take", input: { files, intent, repo: REPO, ...more } }),
    drop: (input: object = {}) => call("do", { action: "claim.drop", input }),
  };
}

/** Lets the graph's watchers and the plugin's own invocations run. */
const settle = () => new Promise((ok) => setTimeout(ok, 40));

test("claims go through do: the second agent's claim is refused in words, naming the holder, its intent and its branch", async () => {
  const env = await boot();
  try {
    const a = session(env, "run-a", "Rename greet");
    const b = session(env, "run-b", "Add farewell");
    await a.begin();
    await b.begin();
    // recall finds the actions by words, with their input.
    const found = await a.call("recall", { find: "claim files" });
    assert.ok(found.json.actions.some((x: { action: string }) => x.action === "claim.take"), JSON.stringify(found.json.actions));
    const took = await a.take(["src/greet.ts", "src/app.ts"], "rename greet to hello", { branch: "rename" });
    assert.equal(took.isError, undefined, took.text);
    assert.deepEqual(took.json.output.holding, ["src/greet.ts", "src/app.ts"]);
    assert.match(took.json.output.until, /^Held until you do claim\.drop .*, or 60 minutes after your last call to the map: any call renews it\..* Keep the key \(ck_[\w-]+\)/);
    assert.match(took.json.output.key, /^ck_[\w-]{20,}$/);
    const clash = await b.take(["src/app.ts"], "add farewell", { branch: "farewell" });
    assert.equal(clash.isError, true);
    assert.equal(
      clash.text,
      "Not done (claim.held): Rename greet holds src/app.ts (rename greet to hello) on branch rename. Don't edit it while they hold it. Do claim.take again with wait_s (up to 25) to wait for it, then re-read it, since it changed; or claim other files. They work on branch rename: their change reaches yours only by merge. Once they let go, run `git merge rename` before you edit, so your work builds on theirs. If that claim is yours, from before your session reconnected, do claim.renew with the key claim.take gave you.",
    );
    // Turned away: nothing held for B, and the count goes up.
    const plan = await env.plan();
    assert.deepEqual(plan.holds.map((h) => [h.run, h.file]), [["run-a", "src/greet.ts"], ["run-a", "src/app.ts"]]);
    assert.equal(plan.prevented, 1);
    assert.deepEqual(plan.turned.map((t) => [t.run, t.file, t.holder, t.tool]), [["run-b", "src/app.ts", "run-a", "claim.take"]]);
    // Other files are free, and B hears what A holds.
    const other = await b.take(["docs/farewell.md"], "add farewell");
    assert.match(other.json.output.others, /- Rename greet on branch rename: src\/greet\.ts, src\/app\.ts \(rename greet to hello\)/);
    assert.deepEqual(env.errors, []);
  } finally {
    await env.close();
  }
});

test("intents are items agents can recall: by a file's path, or every open one", async () => {
  const env = await boot();
  try {
    const a = session(env, "run-a", "Rename greet");
    const c = session(env, "run-c", "Fix docs");
    await a.begin();
    await c.begin();
    const took = await a.take(["src/greet.ts"], "rename greet to hello", { branch: "rename" });
    await settle();
    const byFile = await c.call("recall", { find: "src/greet.ts" });
    const hit = byFile.json.items.find((i: { id: string }) => i.id === took.json.output.intent);
    assert.ok(hit, JSON.stringify(byFile.json));
    assert.equal(hit.type, "intent");
    assert.equal(hit.title, "rename greet to hello");
    assert.match(JSON.stringify(hit), /Rename greet holds src\/greet\.ts on branch rename\./);
    const open = await c.call("recall", { find: "type:intent is:open" });
    assert.deepEqual(open.json.items.map((i: { id: string }) => i.id), [took.json.output.intent]);
    // Dropped: done, and no longer open.
    await a.drop();
    await settle();
    assert.deepEqual((await c.call("recall", { find: "type:intent is:open" })).json.items, []);
    assert.deepEqual(env.errors, []);
  } finally {
    await env.close();
  }
});

test("an agent that waits gets the files once the holder drops them, builds on its intent, and is told to merge its branch", async () => {
  const env = await boot();
  try {
    const a = session(env, "run-a", "Rename greet");
    const b = session(env, "run-b", "Add farewell");
    await a.begin();
    await b.begin();
    const first = await a.take(["src/greet.ts", "src/app.ts"], "rename greet", { branch: "rename" });
    const waited = b.take(["src/app.ts", "src/farewell.ts"], "add farewell", { branch: "farewell", wait_s: 20 });
    let done = false;
    void waited.then(() => (done = true));
    await settle();
    assert.equal(done, false);
    assert.deepEqual((await env.plan()).waits.map((w) => [w.run, w.files]), [["run-b", ["src/app.ts", "src/farewell.ts"]]]);
    await a.drop();
    const out = await waited;
    assert.equal(out.isError, undefined, out.text);
    assert.deepEqual(out.json.output.merge, ["rename"]);
    assert.match(out.json.output.next, /run `git merge rename` now, before you edit/);
    await settle();
    const [intent] = await env.graph().get([out.json.output.intent]);
    assert.ok(typeof intent!.fields.asked === "string");
    const on = await env.graph().links(out.json.output.intent, { type: "depends_on", dir: "out" });
    assert.deepEqual(on.items.map((l) => l.to), [first.json.output.intent]);
    assert.deepEqual((await env.plan()).waits, []);
    assert.deepEqual(env.errors, []);
  } finally {
    await env.close();
  }
});

test("the plan is on the map: one per repository, an intent per claim with a note, held past its session's end until it lapses", async () => {
  const env = await boot();
  try {
    const a = session(env, "run-a", "Rename greet");
    await a.begin();
    const took = await a.take(["src/greet.ts", "src/app.ts"], "rename greet to hello", { repo: "https://github.com/me/shop.git", branch: "rename" });
    // The same words again grow the intent.
    await a.take(["src/receipt.ts"], "Rename greet to hello", { repo: "git@github.com:me/shop.git", branch: "rename" });
    await settle();
    const [plan] = (await env.graph().of("plan")).items;
    assert.equal(plan!.fields.scope, `repo:${REPO}`);
    assert.equal(plan!.fields.title, "Shared plan: me/shop");
    const [intent] = (await env.graph().of("intent")).items;
    assert.equal(intent!.id, took.json.output.intent);
    assert.equal(intent!.fields.status, "doing");
    assert.deepEqual(intent!.fields.files, ["src/greet.ts", "src/app.ts", "src/receipt.ts"]);
    assert.equal(intent!.fields.branch, "rename");
    assert.equal(intent!.fields.note, noteOf("Rename greet", ["src/greet.ts", "src/app.ts", "src/receipt.ts"], "rename"));
    assert.equal(intent!.fields.folder, undefined, "the map knows no folder for a session");
    const part = await env.graph().links(intent!.id, { type: "part_of", dir: "out" });
    assert.deepEqual(part.items.map((l) => l.to), [plan!.id]);
    assert.deepEqual((await env.plan()).plans.map((p) => [p.title, p.intents.map((i) => [i.title, i.status])]), [["Shared plan: me/shop", [["rename greet to hello", "doing"]]]]);
    // The session ends (an idle MCP session is ended so): its claim holds on, to lapse after its hold time.
    await a.end();
    await settle();
    const [after] = await env.graph().get([intent!.id]);
    assert.equal(after!.fields.status, "doing");
    assert.deepEqual((await env.plan()).holds.map((h) => h.file), ["src/greet.ts", "src/app.ts", "src/receipt.ts"]);
    assert.deepEqual(env.errors, []);
  } finally {
    await env.close();
  }
});

test("without a repository, a session's claims go on the map's own plan; with its remote fact, on the repository's", async () => {
  const env = await boot();
  try {
    const a = session(env, "run-a", "Alone");
    const b = session(env, "run-b", "Started in a checkout", { remote: REPO });
    await a.begin();
    await b.begin();
    assert.equal((await a.do("claim.take", { files: ["notes.md"], intent: "tidy notes" })).isError, undefined);
    assert.equal((await b.do("claim.take", { files: ["src/a.ts"], intent: "fix a" })).isError, undefined);
    await settle();
    assert.deepEqual((await env.graph().of("plan")).items.map((p) => [p.fields.scope, p.fields.title]).sort(), [
      [HERE, "Shared plan: this map"],
      [`repo:${REPO}`, "Shared plan: me/shop"],
    ]);
    assert.deepEqual(env.errors, []);
  } finally {
    await env.close();
  }
});

test("drop lets go of some files or all; all let go is done, or dropped when the agent gave up", async () => {
  const env = await boot();
  try {
    const a = session(env, "run-a", "Worker");
    const b = session(env, "run-b", "Other");
    await a.begin();
    await b.begin();
    const fixed = await a.take(["src/a.ts", "src/c.ts"], "fix a");
    assert.deepEqual((await a.drop({ files: ["src/c.ts"] })).json.output, { dropped: 1 });
    assert.equal((await b.take(["src/c.ts"], "fix c")).isError, undefined);
    assert.equal((await b.take(["src/a.ts"], "fix c")).isError, true);
    await settle();
    const [narrowed] = await env.graph().get([fixed.json.output.intent]);
    assert.deepEqual(narrowed!.fields.files, ["src/a.ts"]);
    assert.equal(narrowed!.fields.note, noteOf("Worker", ["src/a.ts"]));
    await a.drop();
    const idle = await a.take(["src/b.ts"], "fix b");
    await a.drop({ gave_up: true });
    await settle();
    const [done, dropped] = await env.graph().get([fixed.json.output.intent, idle.json.output.intent]);
    assert.equal(done!.fields.status, "done");
    assert.equal(dropped!.fields.status, "dropped");
    assert.deepEqual(env.errors, []);
  } finally {
    await env.close();
  }
});

test("the holds follow the map: an intent closed there, by anyone, lets its files go", async () => {
  const env = await boot();
  try {
    const a = session(env, "run-a", "Rename greet");
    const b = session(env, "run-b", "Add farewell");
    await a.begin();
    await b.begin();
    const took = await a.take(["src/app.ts"], "rename");
    assert.equal((await b.take(["src/app.ts"], "farewell")).isError, true);
    const set = await env.person().invoke({ action: "items.set", input: { id: took.json.output.intent, fields: { status: "dropped" } }, authority: { of: "human", basis: "test" }, reason: "test" });
    assert.ok(set.ok, JSON.stringify(set));
    await settle();
    assert.equal((await b.take(["src/app.ts"], "farewell")).isError, undefined);
    assert.deepEqual(env.errors, []);
  } finally {
    await env.close();
  }
});

test("a call from no session can't claim", async () => {
  const env = await boot();
  try {
    const out = await env.person().invoke({ action: "claim.take", input: { files: ["a"], intent: "x" }, authority: { of: "human", basis: "test" }, reason: "test" });
    assert.ok(!out.ok && out.refused.code === "claim.no_run");
  } finally {
    await env.close();
  }
});

test("after a restart: an unheard session's holds end on their own, and are named as such; one heard again keeps them", async () => {
  const env = await boot();
  try {
    const a = session(env, "run-a", "Rename greet");
    const b = session(env, "run-b", "Add farewell");
    const c = session(env, "run-c", "Fix docs");
    await a.begin();
    await c.begin();
    assert.equal((await a.take(["src/greet.ts"], "rename greet")).isError, undefined);
    assert.equal((await c.take(["README.md"], "fix docs")).isError, undefined);
    await env.restart({ unheard_s: 0.3 });
    await b.begin();
    const refused = await b.take(["src/greet.ts"], "add farewell");
    assert.match(refused.text, /claim\.release \{"run": "run-a"\} ends them now/);
    // C is heard again at its next call: it keeps its hold. A is not.
    await c.step();
    await new Promise((ok) => setTimeout(ok, 400));
    await env.plan();
    await settle();
    assert.deepEqual((await env.plan()).holds.map((h) => [h.run, h.file]), [["run-c", "README.md"]]);
    assert.equal((await b.take(["src/greet.ts"], "add farewell")).isError, undefined);
    assert.deepEqual(env.errors, []);
  } finally {
    await env.close();
  }
});

test("any session can end the claims of one that is not live, never of a live one; an unheard one still drops its own", async () => {
  const env = await boot();
  try {
    const a = session(env, "run-a", "Rename greet");
    const b = session(env, "run-b", "Add farewell");
    await a.begin();
    await b.begin();
    assert.equal((await a.take(["src/greet.ts", "src/x.ts"], "rename greet")).isError, undefined);
    const live = await b.do("claim.release", { run: "run-a" });
    assert.match(live.text, /^Not done \(claim\.not_yours\)/);
    await env.restart();
    // A, unheard since the restart, drops one of its own; B ends the rest.
    assert.deepEqual((await env.plan()).holds.map((h) => h.unheard), [true, true]);
    const own = await env.served.get("do")!.call({ action: "claim.drop", input: { files: ["src/x.ts"] } } as never, {
      run: "run-a",
      actor: { id: "e_run-a", kind: "agent" },
      agent: env.host().intercept({ actor: { id: "e_run-a", kind: "agent" }, run: "run-a" }).get<AgentRun>("agent.run"),
      invoke: env.host().intercept({ actor: { id: "e_run-a", kind: "agent" }, run: "run-a" }).get<ActionInvoke>("action.invoke"),
    });
    assert.equal(own.isError, undefined, own.text);
    const ended = await b.do("claim.release", { run: "run-a" });
    assert.equal(ended.isError, undefined, ended.text);
    assert.deepEqual((await env.plan()).holds, []);
    assert.deepEqual(env.errors, []);
  } finally {
    await env.close();
  }
});

const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));

test("one holder: of takes made at once, one gets the file; of agents waiting for it, one gets it when it is let go", async () => {
  const env = await boot();
  try {
    const all = [0, 1, 2, 3, 4].map((n) => session(env, `run-${n}`, `Agent ${n}`));
    for (const s of all) await s.begin();
    const at = await Promise.all(all.map((s, n) => s.take(["addin/.revit-2027"], `use Revit ${n}`)));
    assert.equal(at.filter((o) => !o.isError).length, 1, at.map((o) => o.text).join("\n"));
    const holder = all[at.findIndex((o) => !o.isError)]!;
    const waiting = all.filter((s) => s !== holder);
    // Every waiter is woken by the drop at once: before, each checked the map before any wrote, and all were given it.
    const waits = Promise.all(waiting.map((s, n) => s.take(["addin/.revit-2027"], `wait for Revit ${n}`, { wait_s: 1.5 })));
    await sleep(200);
    await holder.drop();
    const got = await waits;
    assert.equal(got.filter((o) => !o.isError).length, 1, got.map((o) => o.text).join("\n"));
    assert.equal((await env.plan()).holds.length, 1);
    assert.deepEqual(env.errors, []);
  } finally {
    await env.close();
  }
});

test("two servers on one map: a file's lease is granted once, whichever server asks", async () => {
  const at = map();
  const one = await ClaimStore.open(await at("claim"));
  const two = await ClaimStore.open(await at("claim"));
  try {
    const lease = (intent: string, run: string): Lease => ({ intent, run, scope: `repo:${REPO}`, files: ["addin/.revit-2027"], title: run, intent_title: "use Revit", since: new Date().toISOString(), hold_ms: 60_000, renewed: Date.now() });
    const clash = (run: string) => (open: Lease[]) => open.flatMap(leaseHolds).find((h) => h.run !== run && covers(h.file, "addin/.revit-2027"));
    const got = await Promise.all([one.grant(lease("i_1", "run-a"), "k1", clash("run-a")), two.grant(lease("i_2", "run-b"), "k2", clash("run-b"))]);
    assert.equal(got.filter((c) => c === undefined).length, 1, "one granted, one told who holds it");
    assert.equal((await one.leases()).filter((l) => l.ended === undefined).length, 1);
    // A lease not renewed in its time lapses once, on whichever server finds it first.
    const [held] = (await two.leases()).filter((l) => l.ended === undefined);
    assert.deepEqual((await one.lapse(held!.renewed + held!.hold_ms + 1)).map((l) => l.intent), [held!.intent]);
    assert.deepEqual(await two.lapse(held!.renewed + held!.hold_ms + 1), []);
  } finally {
    await one.close();
    await two.close();
  }
});

test("a session that goes quiet keeps its claim; reconnected as a new session, its key shows the claim is its own", async () => {
  const env = await boot();
  try {
    const a = session(env, "run-a", "Revit tests");
    const b = session(env, "run-b", "Firm rehearsal");
    await a.begin();
    await b.begin();
    const took = await a.take(["addin/.revit-2027"], "deploy and run Revit");
    const key = took.json.output.key as string;
    // The MCP session idles out while the agent waits on Revit: before, its claims went with it, without a word.
    await a.end();
    await settle();
    const refused = await b.take(["addin/.revit-2027"], "rehearse");
    assert.match(refused.text, /^Not done \(claim\.held\): Revit tests holds addin\/\.revit-2027/);
    // Its client opens a new session: a new run. Without the key it is told the claim may be its own.
    const a2 = session(env, "run-a2", "Revit tests");
    await a2.begin();
    assert.match((await a2.take(["addin/.revit-2027"], "deploy and run Revit")).text, /If that claim is yours, from before your session reconnected, do claim\.renew with the key/);
    const renewed = await a2.do("claim.renew", { key, hold_min: 240 });
    assert.equal(renewed.isError, undefined, renewed.text);
    assert.deepEqual(renewed.json.output.holding, ["addin/.revit-2027"]);
    assert.ok(Date.parse(renewed.json.output.expires) > Date.now() + 239 * 60_000);
    assert.deepEqual((await env.plan()).holds.map((h) => [h.run, h.file]), [["run-a2", "addin/.revit-2027"]]);
    await settle();
    const [intent] = await env.graph().get([took.json.output.intent]);
    assert.equal(intent!.fields.run, "run-a2", "the intent on the map names the session holding it now");
    // A take with the key grows its claims, and the answer gives no new key: the one it has still holds.
    const more = await a2.take(["addin/obc.addin"], "deploy and run Revit", { key });
    assert.equal(more.isError, undefined, more.text);
    assert.equal(more.json.output.key, undefined);
    assert.deepEqual(more.json.output.holding, ["addin/.revit-2027", "addin/obc.addin"]);
    assert.equal((await a2.drop()).json.output.dropped, 2);
    assert.equal((await b.take(["addin/.revit-2027"], "rehearse")).isError, undefined);
    assert.deepEqual(env.errors, []);
  } finally {
    await env.close();
  }
});

test("a claim not renewed in its hold time lapses: the map says when and why, and its holder is told who claimed the files since", async () => {
  const env = await boot();
  await env.restart({ quiet_min: 0.005 });
  try {
    const a = session(env, "run-a", "Revit tests");
    const b = session(env, "run-b", "Firm rehearsal");
    const c = session(env, "run-c", "Docs");
    await a.begin();
    await b.begin();
    await c.begin();
    const took = await a.take(["addin/.revit-2027"], "deploy and run Revit");
    const key = took.json.output.key as string;
    // C keeps calling the map: any call renews its claim.
    const kept = await c.take(["README.md"], "docs");
    for (let n = 0; n < 4; n++) (await sleep(150), await c.step());
    // B's call is heard first, as the MCP adapter records each call: B was quiet past quiet_min, and a session the map
    // forgot for being quiet is known again by its next call.
    await b.step();
    const next = await b.take(["addin/.revit-2027", "README.md"], "rehearse");
    assert.match(next.text, /^Not done \(claim\.held\): Docs holds README\.md/, "a claim renewed by its run's calls holds");
    assert.equal((await b.take(["addin/.revit-2027"], "rehearse")).isError, undefined, "A was not heard for its hold time: its claim lapsed");
    await settle();
    const [intent] = await env.graph().get([took.json.output.intent]);
    assert.equal(intent!.fields.status, "done");
    assert.ok(typeof intent!.fields.lapsed === "string", "the map says when it lapsed");
    assert.match(String(intent!.fields.note), /^Lapsed at .*: Revit tests was not heard for 0 minutes\. Nobody holds addin\/\.revit-2027 for it now\./);
    // A comes back: it is told its claim lapsed, and who claimed the file since. It holds nothing.
    const back = await a.do("claim.renew", { key });
    assert.match(back.text, /^Not done \(claim\.lapsed\): Your claim on addin\/\.revit-2027 \(deploy and run Revit\) lapsed at .*Since then: Firm rehearsal claimed addin\/\.revit-2027 \(rehearse\) at .*, and holds it now\..*You hold nothing now/);
    assert.match((await a.do("claim.renew", { key })).text, /^Not done \(claim\.ended\)/, "told once");
    assert.ok(kept.json.output.key);
    assert.deepEqual(env.errors, []);
  } finally {
    await env.close();
  }
});

test("a lapsed claim nobody claimed since is the holder's again when it renews, and it is told it lapsed", async () => {
  const env = await boot();
  await env.restart({ quiet_min: 0.005 });
  try {
    const a = session(env, "run-a", "Revit tests");
    await a.begin();
    const took = await a.take(["addin/.revit-2027"], "deploy and run Revit");
    await sleep(400);
    await env.plan();
    await settle();
    assert.deepEqual((await env.plan()).holds, []);
    const back = await a.do("claim.renew", { key: took.json.output.key, hold_min: 30 });
    assert.equal(back.isError, undefined, back.text);
    assert.deepEqual(back.json.output.holding, ["addin/.revit-2027"]);
    assert.match(back.json.output.lapsed[0], /lapsed at .*Nobody has claimed its files since\. It is yours again\./);
    await settle();
    const [intent] = await env.graph().get([took.json.output.intent]);
    assert.equal(intent!.fields.status, "doing");
    assert.deepEqual((await env.plan()).holds.map((h) => h.file), ["addin/.revit-2027"]);
    assert.deepEqual(env.errors, []);
  } finally {
    await env.close();
  }
});

test("hold_min: a claim lasts the time asked though its session is quiet, and no other session can end it", async () => {
  const env = await boot();
  await env.restart({ quiet_min: 0.005 });
  try {
    const a = session(env, "run-a", "Revit tests");
    const b = session(env, "run-b", "Firm rehearsal");
    await a.begin();
    await b.begin();
    const took = await a.take(["addin/.revit-2027"], "a long Revit run", { hold_min: 120 });
    assert.ok(Date.parse(took.json.output.expires) > Date.now() + 119 * 60_000);
    assert.match(took.json.output.until, /or 120 minutes after your last call/);
    await sleep(400);
    await b.step();
    assert.match((await b.take(["addin/.revit-2027"], "rehearse")).text, /^Not done \(claim\.held\)/);
    assert.match((await b.do("claim.release", { run: "run-a" })).text, /^Not done \(claim\.not_yours\): Its claims hold until they lapse/);
    assert.deepEqual((await env.plan()).holds.map((h) => h.run), ["run-a"]);
    const long = await a.do("claim.take", { files: ["x"], intent: "y", hold_min: 10_000 });
    assert.ok(Date.parse(long.json.output.expires) <= Date.now() + 480 * 60_000, "at most HOLD_MAX_MIN: a longer one renews");
    assert.deepEqual(env.errors, []);
  } finally {
    await env.close();
  }
});

test("paths, repositories and the plan's words", () => {
  assert.equal(norm("C:\\Users\\me\\shop\\src\\a.ts", "C:\\Users\\me\\shop"), "src/a.ts");
  assert.equal(norm("./src/a.ts"), "src/a.ts");
  assert.ok(covers("src/", "src/a.ts"));
  assert.ok(!covers("src/a.ts", "src/b.ts"));
  for (const r of ["github.com/me/shop", "https://github.com/me/shop.git", "git@github.com:me/shop.git", "GitHub.com/Me/Shop/"]) assert.equal(repoKey(r), REPO, r);
  const hold = (run: string, file: string, scope = `repo:${REPO}`): Hold => ({ scope, file, run, title: run.toUpperCase(), intent: "fix", how: "claimed", since: "2026-12-07T09:00:00Z" });
  assert.equal(planWords([hold("a", "src/a.ts")], `repo:${REPO}`, "a"), "", "a run's own holds aren't news to it");
  assert.match(planWords([hold("b", "src/a.ts")], `repo:${REPO}`, "a"), /^Other agents are working in this repository now\.[^]*- B: src\/a\.ts \(fix\)/);
  assert.match(planWords([hold("b", "x", HERE)], HERE, "a"), /^Other agents are working on this map now\./);
});

test("absolute paths: from a path and its run's folder, drive paths in lower case", () => {
  assert.equal(absOf("src/a.ts", "C:/Users/Me/Repo/"), "c:/users/me/repo/src/a.ts");
  assert.equal(absOf("C:\\Users\\Me\\x.ts", "/home/me"), "c:/users/me/x.ts");
  assert.equal(absOf("src/a.ts", "/home/me/repo"), "/home/me/repo/src/a.ts");
  assert.equal(absOf("src/a.ts", "relative/folder"), undefined);
  assert.equal(absOf("src/a.ts"), undefined);
});

test("a plan's intents fall into rounds: work that overlaps or follows within the gap", () => {
  const at = (m: number) => new Date(Date.UTC(2026, 10, 27, 9, m)).toISOString();
  const i = (id: string, from: number, to: number | undefined, status = "done"): IntentView => ({ id, scope: "s", run: id, agent: id, title: id, files: [], status, since: at(from), ...(to !== undefined ? { ended: at(to) } : {}), after: [] });
  const now = Date.parse(at(40));
  const got = rounds([i("c", 30, undefined, "doing"), i("a", 0, 2), i("b", 3, 5)], now);
  assert.deepEqual(got.map((r) => r.intents.map((x) => x.id)), [["a", "b"], ["c"]]);
  assert.equal(got[1]!.end, now);
});

test("two servers on one map hold agents to one plan: a session heard on one is live on the other, and a quiet one goes once", async () => {
  const at = map();
  const one = await ClaimStore.open(await at("claim"));
  const two = await ClaimStore.open(await at("claim"));
  try {
    const run = { run: "run-a", started: "2026-12-05T09:00:00Z", task: "i_task" } as RunInfo;
    assert.equal(await one.seen(run), false);
    assert.equal(await two.seen(run), true);
    assert.deepEqual((await two.live(0)).map((r) => r.info.run), ["run-a"]);
    await one.turn({ scope: HERE, file: "a", run: "run-a", title: "A", holder: "h", holder_title: "H", intent: "", tool: "claim.take", time: "2026-12-05T09:01:00Z" });
    assert.equal(await two.prevented(), 1);
    // Rows carry the run's task, for row-level security.
    assert.deepEqual((await one.sql.query<{ item: string }>(`SELECT item FROM ${one.sql.t("turned")}`)).map((r) => r.item), ["i_task"]);
    assert.deepEqual(await one.quiet(Date.now() + 1), ["run-a"]);
    assert.deepEqual(await two.quiet(Date.now() + 1), []);
  } finally {
    await one.close();
    await two.close();
  }
});

test("claims turned away and sessions waiting are kept in the map's database, counted and ended there", async () => {
  const s = await ClaimStore.open();
  try {
    await s.turn({ scope: "x", file: "a", run: "r", title: "R", holder: "h", holder_title: "H", intent: "", tool: "claim.take", time: "2026-12-05T09:00:00Z" });
    assert.equal(await s.prevented(), 1);
    assert.equal((await s.turned()).length, 1);
    const n = await s.wait({ scope: "x", run: "r", title: "R", files: ["a"], intent: "i", since: "2026-12-05T09:00:00Z" }, Date.now() + 60_000);
    assert.equal((await s.waits()).length, 1);
    await s.waited(n);
    assert.deepEqual(await s.waits(), []);
  } finally {
    await s.close();
  }
});
