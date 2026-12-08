/** A tool that calls other tools through `mcp.host` (ToolRun.call), with the real plugins, over HTTP. */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { AgentNode, Moment, RunInfo } from "../spec/agent.ts";
import type { Dispose, Json } from "../spec/common.ts";
import type { ExchangeEvent, ExchangeRead } from "../spec/exchange.ts";
import { Runtime, type Plugin } from "../runtime/core.ts";
import { Loader } from "../runtime/loader.ts";
import action from "../plugins/action/index.ts";
import agent from "../plugins/agent/index.ts";
import claudeCode from "../plugins/claude-code/index.ts";
import exchange from "../plugins/exchange/index.ts";
import graph from "../plugins/graph/index.ts";
import { HOST, type InnerResult, type McpHost, type ToolResult, type ToolRun } from "../plugins/mcp/host.ts";
import { trailOf } from "../plugins/trail/index.ts";

type Args = { [key: string]: Json };
const P = "mcp__archipelago__";
const later = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** A promise settled from outside. */
function gate() {
  let open!: () => void;
  const opened = new Promise<void>((r) => (open = r));
  return { open, opened };
}

/**
 * The adapter serving `outer` (what it does is `s.outer`, set by each test)
 * and the tools it calls. Nodes refuse `secret`, and speak at `echo`'s places.
 */
async function serve(t: TestContext) {
  const s = {
    outer: async (_run: ToolRun | undefined, _args: Args): Promise<ToolResult> => ({ text: "done" }),
    /** Each call of an inner tool, as the tool got it. */
    got: [] as { tool: string; args: Args; run: ToolRun | undefined }[],
    /** Each moment a node was asked at, in order. */
    asked: [] as Moment[],
    slow: gate(),
    slowStarted: gate(),
    host: undefined as unknown as McpHost,
    removed: undefined as unknown as Dispose,
  };
  const nodes: Plugin = {
    id: "nodes",
    inject: ["agent.node"],
    apply(ctx) {
      const n = ctx.get<AgentNode>("agent.node");
      n.node({ name: "all", kind: "reflex", title: "all", at: ["tool:*", "tool_result:*"], speak: (m) => (s.asked.push(m), null) });
      n.node({ name: "before", kind: "reflex", title: "before", at: [`tool:${P}echo`], speak: () => ({ say: "Echo is loud." }) });
      n.node({ name: "after", kind: "reflex", title: "after", at: [`tool_result:${P}echo`], speak: () => ({ say: "It was loud." }) });
      n.node({ name: "no", kind: "rule", title: "no", at: [`tool:${P}secret`], speak: () => ({ refuse: "Not this one.", code: "test.no" }) });
      // A tool can go while the nodes are asked.
      n.node({ name: "going", kind: "reflex", title: "going", at: [`tool:${P}going`], speak: () => (s.removed(), null) });
    },
  };
  const tools: Plugin = {
    id: "tools",
    inject: [HOST],
    apply(ctx) {
      const host = (s.host = ctx.get<McpHost>(HOST));
      const add = (name: string, call: (args: Args, run: ToolRun | undefined) => Promise<ToolResult>) =>
        host.add({
          name,
          description: () => name,
          inputSchema: { type: "object" },
          outputSchema: { type: "object", title: name },
          call: (args, run) => {
            if (name !== "outer") s.got.push({ tool: name, args, run });
            return call(args, run);
          },
        });
      add("outer", (args, run) => s.outer(run, args));
      add("echo", async (args) => ({ text: JSON.stringify(args) }));
      add("secret", async () => ({ text: "the secret" }));
      add("fails", async () => ({ text: "no luck", isError: true }));
      add("throws", async () => {
        throw new Error("boom");
      });
      add("slow", async () => {
        s.slowStarted.open();
        await s.slow.opened;
        return { text: "slept" };
      });
      s.removed = add("going", async () => ({ text: "still here" }));
    },
  };
  const probe: Plugin = { id: "probe", inject: ["exchange.read"], apply() {} };
  const modules: Record<string, Plugin> = { graph, action, exchange, agent, nodes, "claude-code": claudeCode, tools, probe };
  let port = 0;
  const loader = new Loader(new Runtime(), { base: "mem:/", import: async (url) => ({ default: modules[url.slice(5)]! }) });
  t.after(async () => {
    s.slow.open();
    await loader.apply([]);
  });
  await loader.apply(Object.keys(modules).map((id) => ({ id, plugin: id, ...(id === "claude-code" ? { config: { port: 0, onListen: (p: number) => (port = p) } } : {}) })));
  const read = loader.fiber("probe")!.ctx.get<ExchangeRead>("exchange.read");
  const post = async (path: string, body: unknown, session?: string) => {
    // A deadlock fails the test instead of holding it.
    const r = await fetch(`http://127.0.0.1:${port}${path}`, { method: "POST", signal: AbortSignal.timeout(10_000), headers: { "content-type": "application/json", ...(session ? { "mcp-session-id": session } : {}) }, body: JSON.stringify(body) });
    return { session: r.headers.get("mcp-session-id") ?? "", json: (await r.json()) as any };
  };
  /** A `tools/call` from an MCP session. */
  const call = async (from: { session?: string } = {}, tool = "outer", args: Args = {}) =>
    (await post("/mcp", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: args } }, from.session)).json.result;
  const open = async () => (await post("/mcp", { jsonrpc: "2.0", id: 1, method: "initialize", params: { clientInfo: { name: "Claude AI" } } })).session;
  const events = async (run: string) => (await read.events(run, { limit: 500 })).items;
  const acts = async (run: string) => (await events(run)).filter((e) => e.kind === "act");
  return { s, call, open, post, events, acts, loader };
}

const short = (events: ExchangeEvent[]) => events.filter((e) => e.kind !== "begin").map((e) => [e.kind, (e.place ?? "-").replace(P, ""), e.node ?? e.act?.ok]);

/** Each kind of client an inner call works for, and how it makes the outer call: since #129 only an MCP session. */
const CLIENTS = ["an MCP session"] as const;
async function client(h: Awaited<ReturnType<typeof serve>>, _kind: (typeof CLIENTS)[number]) {
  const session = await h.open();
  return { run: `mcp-${session}`, actor: "claude-ai", outer: () => h.call({ session }) };
}

for (const kind of CLIENTS) {
  test(`${kind}: an inner call reaches its places, is recorded, and is the same run's`, async (t) => {
    const h = await serve(t);
    const c = await client(h, kind);
    let out: InnerResult | undefined, again: InnerResult | undefined, outer: ToolRun | undefined;
    h.s.outer = async (run) => {
      outer = run;
      out = await run!.call!("echo", { say: "hi" });
      again = await run!.call!("echo", { say: "x".repeat(5000) });
      return { text: "done" };
    };
    const answer = await c.outer();
    assert.deepEqual(out, { text: '{"say":"hi"}', said: "[before] Echo is loud.\n\n[after] It was loud." }, "the tool's text as it was, the nodes' words beside it");
    assert.deepEqual(again, { text: JSON.stringify({ say: "x".repeat(5000) }) }, "the same words once per context, as for a direct call; its result whole");
    assert.ok(answer.content[0].text.startsWith("done"));
    assert.ok(!answer.content[0].text.includes("Echo is loud."), "what inner nodes said is the outer tool's to hand on");

    const { run, actor, agent, invoke } = outer!;
    assert.deepEqual([run, actor.id], [c.run, c.actor]);
    const inner = h.s.got[0]!.run!;
    assert.deepEqual([inner.run, inner.actor, inner.agent === agent, inner.invoke === invoke], [run, actor, true, true], "the same run, actor and ways to write");

    const places = h.s.asked.map((m) => [m.run, m.places[0]!.replace(P, "")]);
    assert.deepEqual(places, ["tool:outer", "tool:echo", "tool_result:echo", "tool:echo", "tool_result:echo", "tool_result:outer"].map((p) => [c.run, p]));
    assert.deepEqual([h.s.asked[1]!.input, h.s.asked[2]!.input], [{ say: "hi" }, '{"say":"hi"}']);

    const events = await h.events(c.run);
    assert.deepEqual(short(events), [
      ["say", "tool:echo", "nodes/before"],
      ["act", "tool:echo", true],
      ["say", "tool_result:echo", "nodes/after"],
      ["act", "tool:echo", true],
      ["act", "tool:outer", true],
    ]);
    const [first, second] = events.filter((e) => e.kind === "act").map((e) => e.act!);
    assert.deepEqual(first, { kind: "tool", by: "agent", input: { say: "hi" }, output: '{"say":"hi"}', ok: true });
    assert.match((second!.input as { say: string }).say, /… \(1000 more\)$/, "cut on the record, as a direct call's is");
    assert.match(second!.output as string, /more\)$/);
  });

  test(`${kind}: a node's refusal stops an inner call, and is recorded`, async (t) => {
    const h = await serve(t);
    const c = await client(h, kind);
    let out: InnerResult | undefined;
    h.s.outer = async (run) => ((out = await run!.call!("secret", { a: 1 })), { text: "done" });
    await c.outer();
    assert.deepEqual(out, { text: "", isError: true, said: "[no] Not this one." });
    assert.deepEqual(h.s.got, [], "the tool didn't run");
    const events = await h.events(c.run);
    assert.deepEqual(short(events), [
      ["refuse", "tool:secret", "nodes/no"],
      ["act", "tool:secret", false],
      ["act", "tool:outer", true],
    ]);
    assert.deepEqual(events.find((e) => e.kind === "act")!.act, { kind: "tool", by: "agent", input: { a: 1 }, output: { refused: "nodes/no", text: "Not this one.", code: "test.no" }, ok: false });
  });

  test(`${kind}: unknown, removed, failing and throwing tools, and bad input, are clear errors`, async (t) => {
    const h = await serve(t);
    const c = await client(h, kind);
    const out: InnerResult[] = [];
    h.s.outer = async (run) => {
      for (const name of ["nope", "going", "fails", "throws"]) out.push(await run!.call!(name, {}));
      out.push(await run!.call!("echo", { f: () => 1 } as unknown as Args));
      out.push(await run!.call!("echo", null as unknown as Args));
      return { text: "done" };
    };
    await c.outer();
    assert.deepEqual(out.slice(0, 4), [
      { text: "No tool nope is served now.", isError: true },
      { text: "No tool going is served now.", isError: true },
      { text: "no luck", isError: true },
      { text: "throws failed: boom", isError: true },
    ]);
    assert.ok(out[4]!.isError && out[4]!.text.startsWith("echo failed: "), out[4]!.text);
    assert.equal(out[5]!.text, "{}", "arguments that aren't an object are none, as in a direct call");
    assert.deepEqual(h.s.got.map((g) => g.tool), ["fails", "throws", "echo"], "a tool removed while its places were reached isn't run");
    const recorded = (await h.acts(c.run)).map((e) => [e.place!.replace(`tool:${P}`, ""), e.act!.ok]);
    assert.deepEqual(recorded, [["nope", false], ["going", false], ["fails", false], ["throws", false], ["echo", true], ["outer", true]], "each is on the record, but the input no tool could be called with");
  });

  test(`${kind}: inner calls made at once are made and recorded one at a time, in order; none waits on the outer call`, async (t) => {
    const h = await serve(t);
    const c = await client(h, kind);
    let texts: string[] = [];
    h.s.outer = async (run) => {
      const args = { n: 2 };
      const all = [run!.call!("slow", {}), run!.call!("echo", { n: 1 }), run!.call!("echo", args)];
      // What a call is made with is what it was given, whatever happens to it since.
      args.n = 99;
      await h.s.slowStarted.opened;
      await later(20);
      assert.deepEqual(h.s.got.map((g) => g.tool), ["slow"], "the next waits for the one before");
      h.s.slow.open();
      texts = (await Promise.all(all)).map((r) => r.text);
      return { text: "done" };
    };
    const two = await Promise.all([c.outer(), c.outer()]);
    assert.equal(two[0].isError, undefined);
    assert.deepEqual(texts, ["slept", '{"n":1}', '{"n":2}']);
    const order = (await h.acts(c.run)).slice(0, 4).map((e) => [e.place!.replace(`tool:${P}`, ""), e.act!.input]);
    assert.deepEqual(order, [["slow", {}], ["echo", { n: 1 }], ["echo", { n: 2 }], ["outer", {}]]);
    h.s.outer = async () => ({ text: "after" });
    assert.match((await c.outer()).content[0].text, /^after/, "the run goes on");
  });

  test(`${kind}: calls don't nest, and end with the outer call`, async (t) => {
    const h = await serve(t);
    const c = await client(h, kind);
    let kept: ToolRun | undefined;
    let running: Promise<InnerResult> | undefined, waiting: Promise<InnerResult> | undefined;
    let seen: ToolRun | undefined, depth = 0, nested: InnerResult | undefined;
    h.s.outer = async (run) => {
      if (depth++) return (seen = run), { text: run?.call ? "can nest" : "can't nest" };
      kept = run;
      nested = await run!.call!("outer", {});
      running = run!.call!("slow", {});
      await h.s.slowStarted.opened;
      waiting = run!.call!("echo", {});
      setTimeout(() => h.s.slow.open(), 30);
      throw new Error("outer gave up");
    };
    const answer = await c.outer();
    assert.equal(nested!.text, "can't nest");
    assert.equal("call" in seen!, false);
    assert.match(answer.content[0].text, /^outer failed: outer gave up/);
    assert.equal(answer.isError, true);
    const recorded = async () => (await h.acts(c.run)).map((e) => e.place!.replace(`tool:${P}`, ""));
    assert.deepEqual(await recorded(), ["outer", "slow", "outer"], "the call that was running is recorded before the outer one");
    assert.equal((await running!).text, "slept");
    const closed = { text: "echo failed: the call it was made in is over", isError: true };
    assert.deepEqual(await waiting!, closed, "one that hadn't started isn't made");
    assert.deepEqual(await kept!.call!("echo", {}), closed, "nor is a later one");
    assert.deepEqual(h.s.got.map((g) => g.tool), ["slow"]);
    assert.deepEqual(await recorded(), ["outer", "slow", "outer"], "and nothing more is recorded");
    assert.ok(!h.s.asked.some((m) => m.places.includes(`tool:${P}echo`)));
  });
}

test("a direct call is as it was: text and words together for a session", async (t) => {
  const h = await serve(t);
  const session = await h.open();
  const first = (await h.call({ session }, "echo", { a: 1 })).content[0].text as string;
  assert.match(first, /^\{"a":1\}\n\nThis server is the shared memory[\s\S]*\n\n\[before\] Echo is loud\.\n\n\[after\] It was loud\.$/);
  assert.deepEqual(await h.call({ session }, "echo", { a: 2 }), { content: [{ type: "text", text: '{"a":2}' }] });
  assert.deepEqual(await h.call({ session }, "secret"), { content: [{ type: "text", text: "[no] Not this one." }], isError: true });
  assert.deepEqual(await h.call({ session }, "throws"), { content: [{ type: "text", text: "throws failed: boom" }], isError: true });
  assert.deepEqual(short(await h.events(`mcp-${session}`)), [
    ["say", "tool:echo", "nodes/before"],
    ["act", "tool:echo", true],
    ["say", "tool_result:echo", "nodes/after"],
    ["act", "tool:echo", true],
    ["refuse", "tool:secret", "nodes/no"],
    ["act", "tool:secret", false],
    ["act", "tool:throws", false],
  ]);
  // Refused as a session's first call: the refusal comes first, then what a new run is told.
  const other = await h.open();
  assert.match((await h.call({ session: other }, "secret")).content[0].text, /^\[no\] Not this one\.\n\nThis server is the shared memory/);
});

test("unloading the adapter ends the inner calls of a call it was serving", async (t) => {
  const h = await serve(t);
  const started = gate();
  const go = gate();
  let out: InnerResult | undefined;
  const over = gate();
  h.s.outer = async (run) => {
    started.open();
    await go.opened;
    out = await run!.call!("echo", {});
    over.open();
    return out;
  };
  const session = await h.open();
  const outer = h.call({ session }).catch(() => undefined);
  await started.opened;
  await h.loader.apply([]);
  go.open();
  await over.opened;
  await outer;
  assert.deepEqual(out, { text: "echo failed: the call it was made in is over", isError: true });
});

test("the host says what it serves now; an output schema isn't in the tool list yet", async (t) => {
  const h = await serve(t);
  const names = () => h.s.host.tools!().map((x) => x.name);
  assert.deepEqual(names(), ["outer", "echo", "secret", "fails", "throws", "slow", "going"]);
  assert.deepEqual(h.s.host.tools!()[1]!.outputSchema, { type: "object", title: "echo" });
  h.s.removed();
  assert.deepEqual(names(), ["outer", "echo", "secret", "fails", "throws", "slow"]);
  const list = (await h.post("/mcp", { jsonrpc: "2.0", id: 1, method: "tools/list" })).json.result.tools;
  assert.deepEqual(list[1], { name: "echo", description: "echo", inputSchema: { type: "object" } });
});

test("the trail shows inner calls as calls of their own, before the outer call they were made in", async (t) => {
  const h = await serve(t);
  h.s.outer = async (run) => {
    await run!.call!("echo", { id: "i_mx1aaaaaaa" });
    await run!.call!("secret", {});
    return { text: "done" };
  };
  const session = await h.open();
  await h.call({ session });
  const turn = trailOf({ run: `mcp-${session}` } as RunInfo, await h.events(`mcp-${session}`)).turns.at(-1)!;
  assert.deepEqual(turn.acts.map((a) => [a.title, a.kind, a.ok, a.ids]), [
    ["echo", "tool", true, ["i_mx1aaaaaaa"]],
    ["secret", "tool", false, []],
    ["outer", "tool", true, []],
  ]);
  assert.deepEqual(turn.says.map((x) => [x.node, x.kind]), [["nodes/before", "say"], ["nodes/after", "say"], ["nodes/no", "refuse"]]);
});
