/**
 * The code tool (plugins/code): its description, who can use it, the calls a
 * script makes, the limits the plugin keeps itself, its record, the hosted
 * map, and the view's words. The executor here is a function in this file,
 * so nothing depends on the machine's speed. The real one is tested in
 * code-process.test.ts. The host is a fake in both: code-join.test.ts uses
 * the real host and executor together.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ActionDef, ActionRegister } from "../spec/action.ts";
import type { Json } from "../spec/common.ts";
import { Loader } from "../runtime/loader.ts";
import { Runtime } from "../runtime/core.ts";
import { serverTree } from "../app/tree.ts";
import code, { allowOf, LIMITS, limitsOf, MOST, saidOf, type CodeConfig } from "../plugins/code/index.ts";
import { DEPTH, deeper, EXECUTOR, type Ended, type Executor, type Job } from "../plugins/code/executor.ts";
import { HOST, type InnerResult, type McpHost, type ToolDef, type ToolRun } from "../plugins/mcp/host.ts";
import { READ, SAID_KEPT, type CodeState, type Script } from "../plugins/code/log.ts";
import { declaration, describe, DESCRIPTION_MAX, literal, typeOf } from "../plugins/code/sdk.ts";
import { barOf, callOf, size, stateOf, took, usedOf } from "../plugins/code/words.ts";
import { overlay } from "../plugins/page/overlay.ts";

type Args = { [key: string]: Json };
const tool = (name: string, inputSchema: Args = { type: "object" }, outputSchema?: Args): ToolDef => ({ name, description: () => `The ${name} tool`, inputSchema, ...(outputSchema ? { outputSchema } : {}), call: async () => ({ text: "{}" }) });
const ID = { type: "object", properties: { id: { type: "string" } }, required: ["id"] };

/** The code plugin on a fake host, with an executor that is a function. */
async function setup(run: (job: Job) => Promise<Ended>, { config = {}, tools = [tool("query"), tool("get"), tool("act"), tool("plugins")], list = true }: { config?: CodeConfig; tools?: ToolDef[]; list?: boolean } = {}) {
  const rt = new Runtime();
  const errors: unknown[] = [];
  rt.onError = (_f, e) => void errors.push(e);
  const actions = new Map<string, ActionDef<any, any>>();
  rt.root.plugin({
    id: "fakes",
    apply(ctx) {
      ctx.provide<McpHost>(HOST, (_c, from) => ({
        harness: "fake",
        place: (t) => `tool:${t}`,
        add: (def) => from.effect(() => (tools.push(def), () => void tools.splice(tools.indexOf(def), 1))),
        ...(list ? { tools: () => [...tools] } : {}),
      }));
      ctx.provide<Executor>(EXECUTOR, () => ({ about: "A function", run }));
      ctx.provide<ActionRegister>("action.register", () => ({ register: (def: ActionDef<any, any>) => (actions.set(def.name, def), () => void actions.delete(def.name)) }) as ActionRegister);
    },
  });
  // The fake host serves query and get, so they are what a script is allowed here unless a test says otherwise.
  const fiber = rt.root.plugin(code, { allow: ["query", "get"], ...config });
  await rt.settle();
  const made: [string, Json][] = [];
  const caller = (answer: (name: string, args: Args) => InnerResult | Promise<InnerResult> = () => ({ text: "{}" }), over: Partial<ToolRun> = {}) =>
    ({ run: "run-1", actor: { id: "agent-1", kind: "agent" }, hooked: true, call: async (name: string, args: Args) => (made.push([name, args]), answer(name, args)), ...over }) as ToolRun;
  return {
    fiber,
    errors,
    tools,
    made,
    caller,
    served: () => tools.find((t) => t.name === "code"),
    /** Calls the tool: its answer, with the JSON in it and what comes after. */
    async use(run: ToolRun | undefined, script: Json = "return 1") {
      const out = await tools.find((t) => t.name === "code")!.call({ script }, run);
      const at = out.text.indexOf("\n\n");
      const head = at < 0 ? out.text : out.text.slice(0, at);
      const body = head.startsWith("{") ? (JSON.parse(head) as any) : undefined;
      return { ...out, body, said: at < 0 ? "" : out.text.slice(at + 2) };
    },
    async state(id?: string) {
      return (await actions.get(READ)!.run(id ? { id } : {}, {} as any)) as unknown as CodeState & { script: Script };
    },
    stop: async () => (await fiber.dispose(), await rt.settle()),
  };
}
const done = (value: Json): Ended => ({ state: "done", value });
/** A promise, and the function that keeps it. */
function gate<T = void>() {
  let open!: (v: T) => void;
  return { wait: new Promise<T>((ok) => void (open = ok)), open };
}
/** Lets everything that is ready run. */
const settle = () => new Promise<void>((ok) => setImmediate(ok));

// ── the description ─────────────────────────────────────────────────────

test("typeOf: each kind of schema as a type, and Json for what it doesn't know", () => {
  const cases: [unknown, string][] = [
    [{ type: "string" }, "string"],
    [{ type: "integer" }, "number"],
    [{ type: ["string", "null"] }, "(string | null)"],
    [{ type: "array", items: { type: "number" } }, "number[]"],
    [{ type: "array", items: { enum: ["a", 1] } }, '("a" | 1)[]'],
    [{ type: "array" }, "Json[]"],
    [{ const: "x" }, '"x"'],
    [{ anyOf: [{ type: "string" }, { type: "integer" }, { type: "number" }] }, "(string | number)"],
    [{ type: "object" }, "{ [key: string]: Json }"],
    [{ type: "object", additionalProperties: { type: "boolean" } }, "{ [key: string]: boolean }"],
    [{ type: "object", properties: { id: { type: "string" }, "a-b": {} }, required: ["id"] }, '{ id: string; "a-b"?: Json }'],
    [{ type: "object", properties: { id: { type: "string" } }, required: ["id"], additionalProperties: true }, "({ id: string } & { [key: string]: Json })"],
    [{ type: "array", items: { type: "object", properties: { id: {} }, additionalProperties: { type: "number" } } }, "({ id?: Json } & { [key: string]: number })[]"],
    [{ type: "object", properties: { id: { type: "string" } }, additionalProperties: false }, "{ id?: string }"],
    [{ $ref: "#/x" }, "Json"],
    [{ type: "function" }, "Json"],
    [true, "Json"],
    [null, "Json"],
    [[], "Json"],
  ];
  for (const [schema, want] of cases) assert.equal(typeOf(schema), want, JSON.stringify(schema));
  // However deep or wide a schema is, its type isn't.
  let deep: Args = { type: "string" };
  for (let i = 0; i < 5000; i++) deep = { type: "array", items: deep };
  assert.equal(typeOf(deep), `Json${"[]".repeat(8)}`);
  assert.equal(typeOf({ type: "object", properties: Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`p${i}`, {}])) }), "{ [key: string]: Json }");
});

test("a schema's text and a tool's name can't add anything to the declaration", () => {
  const bad = 'x"; } }; */ evil(); `${1}`\n ‮//';
  const text = declaration([
    tool("get", { type: "object", description: bad, properties: { [bad]: { enum: [bad] }, __proto__x: { type: bad } } }, { const: bad }),
    tool(bad),
    tool("__proto__"),
    tool("a-b"),
  ]);
  // Outside its quoted strings, it is only the declaration's own words.
  const bare = text.replace(/"(?:[^"\\]|\\.)*"/g, "S");
  assert.equal(bare, "declare const tools: {\n  get(args: { S?: S; __proto__x?: Json }): Promise<S>;\n  S(args: { [key: string]: Json }): Promise<Json>;\n};");
  assert.match(text, /^[\x20-\x7e\n]*$/);
  assert.equal(JSON.parse(literal(bad)), bad);
});

test("the description follows the tools served now, stays short, and gives a tool with no output schema Json", async () => {
  const out = { type: "object", properties: { title: { type: "string" } }, required: ["title"] };
  const s = await setup(async () => done(1), { tools: [tool("query", ID), tool("act", ID)] });
  const said = async () => await s.served()!.description();
  assert.match(await said(), /\n  query\(args: \{ id: string \}\): Promise<Json>;\n\};$/);
  assert.match(await said(), /plain JavaScript/);
  assert.match(await said(), /50 calls \(one at a time\)/);
  assert.doesNotMatch(await said(), /^  (act|get|code)\(/m);
  const get = tool("get", ID, out);
  s.tools.push(get);
  assert.match(await said(), /^  get\(args: \{ id: string \}\): Promise<\{ title: string \}>;$/m);
  s.tools.splice(0, s.tools.length, s.served()!);
  assert.match(await said(), /None of the tools it can call is served now/);
  await s.stop();

  // Too long with every type, it is made simpler, outputs first.
  const wide = (n: number) => ({ type: "object", properties: Object.fromEntries(Array.from({ length: n }, (_, i) => [`a_rather_long_property_name_${i}`, { type: "string" }])) });
  const noOut = describe([tool("get", ID, wide(20)), tool("query", ID, wide(20))], LIMITS);
  assert.match(noOut, /get\(args: \{ id: string \}\): Promise<Json>/);
  const plain = describe([tool("get", wide(20)), tool("query", wide(20))], LIMITS);
  assert.match(plain, /get\(args: \{ \[key: string\]: Json \}\): Promise<Json>/);
  for (const d of [noOut, plain]) assert.ok(d.length <= DESCRIPTION_MAX, String(d.length));
});

// ── who can use it ──────────────────────────────────────────────────────

test("any run whose calls the host makes as its own runs a script, hooks or none; refusals are counted", async () => {
  let ran = 0;
  const s = await setup(async () => (ran++, done(1)));
  const ok = s.caller();
  const noCall = s.caller();
  delete noCall.call;
  assert.match((await s.use(undefined)).text, /can't tell/);
  assert.match((await s.use(noCall)).text, /can't make a script's calls as yours/, "a guessed run has no run.call");
  for (const script of [null, 3, "", "  "]) assert.match((await s.use(ok, script)).text, /Give script/);
  assert.equal(ran, 0);
  const { refused, scripts } = await s.state();
  assert.deepEqual([refused.count, scripts.length], [6, 0]);
  assert.match(refused.last!.why, /Give script/);
  assert.equal((await s.use(ok)).body.value, 1);
  // An MCP session of a client with no hooks: its calls are its own, so it runs too.
  assert.equal((await s.use(s.caller(undefined, { hooked: undefined }))).body.value, 1);
  assert.equal(ran, 2);
  await s.stop();
});

test("on a host that doesn't list its tools, the tool isn't added, and the page is told why", async () => {
  const s = await setup(async () => done(1), { list: false });
  assert.equal(s.fiber.state, "active");
  assert.equal(s.served(), undefined);
  const { state, why, tools } = await s.state();
  assert.equal(state, "unavailable");
  assert.match(why!, /can't call each other yet/);
  assert.deepEqual(tools, []);
  await s.stop();
});

test("the config: the tools that write are never allowed, and a limit can't be unknown or out of range", async () => {
  assert.deepEqual(allowOf(), ["recall", "remember", "forget"], "the memory tools by default");
  assert.deepEqual(allowOf(["act", "tell", "run", "code", "get", "get"]), ["get"]);
  for (const bad of ["get", ["a b"], [3], Array(21).fill("get")]) assert.throws(() => allowOf(bad as string[]), /allow is a list/);
  assert.deepEqual(limitsOf({ calls: 3 }), { ...LIMITS, calls: 3 });
  for (const bad of [{ calls: 0 }, { time: MOST.time + 1 }, { memory: 1.5 }, { output: "9" as unknown as number }, { toString: 4 }]) assert.throws(() => limitsOf(bad as object));
  for (const config of [{ limits: { time: -1 } }, { scripts: 0 }, { keep: 1000 }, { grace: 0 }, { grace: 60_001 }]) {
    const s = await setup(async () => done(1), { config });
    assert.equal(s.fiber.state, "failed", JSON.stringify(config));
    assert.equal(s.served(), undefined);
  }
});

// ── the calls ───────────────────────────────────────────────────────────

test("a script is given only names: each call goes through run.call, its answer parsed, and nodes' words are kept out of it", async () => {
  let job!: Job;
  const s = await setup(async (j) => {
    job = j;
    const found = await j.call("query", { find: "a" });
    assert.deepEqual(found, { ok: true, value: { items: [{ id: "i_1" }] } });
    const id = ((found as any).value as any).items[0].id as string;
    return done((await j.call("get", { ids: [id] })) as unknown as Json);
  });
  const run = s.caller((name, args) => (name === "query" ? { text: '{"items":[{"id":"i_1"}]}', said: "Mind the gap." } : { text: JSON.stringify(args), said: "Mind the gap." }));
  const out = await s.use(run, "the source");
  assert.deepEqual(s.made, [["query", { find: "a" }], ["get", { ids: ["i_1"] }]]);
  assert.deepEqual(out.body.value, { ok: true, value: { ids: ["i_1"] } });
  assert.deepEqual(out.body.calls.map((c: any) => [c.tool, c.ok, c.bytes, typeof c.ms]), [["query", true, 24, "number"], ["get", true, 15, "number"]]);
  assert.equal(out.said, "Mind the gap.", "said once");
  assert.ok(!out.isError);
  // Nothing else is handed over.
  assert.deepEqual(Object.keys(job).sort(), ["call", "limits", "signal", "source", "tools"]);
  assert.deepEqual([job.source, job.tools], ["the source", ["query", "get"]]);
  await s.stop();
});

test("a name off the list, one that writes, or one no longer served never reaches run.call", async () => {
  const replies: string[] = [];
  const s = await setup(
    async (j) => {
      for (const name of ["act", "tell", "run", "code", "plugins", "words", "toString", "__proto__", "", "x".repeat(90)]) replies.push(((await j.call(name, {})) as { error: string }).error);
      s.tools.splice(s.tools.findIndex((t) => t.name === "get"), 1);
      replies.push(((await j.call("get", {})) as { error: string }).error);
      return done(null);
    },
    { config: { allow: ["query", "get", "act", "code"] } },
  );
  const out = await s.use(s.caller());
  assert.deepEqual(s.made, []);
  assert.equal(replies.length, 11);
  for (const r of replies.slice(0, 10)) assert.match(r, /can't call .*It can call query, get\.$/);
  assert.equal(replies[10], "get isn't served now.");
  assert.ok(out.body.calls.length === 11 && out.body.calls.every((c: any) => c.ok === false && c.tool.length < 60));
  await s.stop();
});

test("an inner refusal, a failure, and an answer that isn't JSON are each a clear error, with the trace and what nodes said", async () => {
  const replies: Json[] = [];
  const s = await setup(async (j) => {
    for (const find of ["refused", "by a node", "thrown", "words", "fine"]) replies.push((await j.call("query", { find })) as unknown as Json);
    return { state: "error", error: "Error: it threw" };
  });
  const out = await s.use(
    s.caller((_n, { find }) => {
      if (find === "thrown") throw new Error("no server");
      if (find === "refused") return { text: "Not here.", isError: true };
      // As Claude Code's adapter answers a node's refusal.
      if (find === "by a node") return { text: "", isError: true, said: "Why not." };
      return { text: find === "fine" ? "[]" : "plain words" };
    }),
  );
  assert.deepEqual(replies, [
    { ok: false, error: "query: Not here." },
    { ok: false, error: "A node on the map refused query. What it said comes back with the script's answer." },
    { ok: false, error: "query failed: no server" },
    { ok: false, error: "query's answer isn't JSON, so a script can't use it." },
    { ok: true, value: [] },
  ]);
  assert.ok(out.isError);
  assert.equal(out.body.error, "Error: it threw");
  assert.deepEqual(out.body.calls.map((c: any) => c.ok), [false, false, false, false, true]);
  assert.equal(out.said, "Why not.");
  const { script } = await s.state("s1");
  assert.deepEqual([script.state, script.error, script.said], ["error", "Error: it threw", "Why not."]);
  assert.equal(script.calls[0]!.error, "query: Not here.");
  await s.stop();
});

test("the agent gets every word nodes say, each thing once, and only the record is cut", async () => {
  assert.equal(saidOf(["a", "b", "a"]), "a\n\nb");
  const s = await setup(async (j) => (await j.call("get", { i: 1 }), await j.call("get", { i: 2 }), done(1)));
  const words = ["x".repeat(SAID_KEPT), "y".repeat(SAID_KEPT)];
  const out = await s.use(s.caller((_n, { i }) => ({ text: "1", said: words[(i as number) - 1]! })));
  assert.equal(out.said, words.join("\n\n"));
  const { script } = await s.state("s1");
  assert.ok(script.said!.startsWith(words[0]!) && script.said!.length < SAID_KEPT + 40);
  await s.stop();
});

test("what nodes say to a call still running when a script fails or reaches a limit is in the answer", async () => {
  const ends: Ended[] = [
    { state: "error", error: "it threw" },
    { state: "limit", limit: "time", error: "too long" },
    { state: "limit", limit: "memory", error: "too much" },
  ];
  for (const how of ends) {
    const first = gate<InnerResult>();
    // The script's own time is up at once: the wait doesn't depend on what is left of it.
    const s = await setup(async (j) => (void j.call("get", {}), await settle(), how), { config: { limits: { time: 1 } } });
    const out = s.use(s.caller(() => first.wait));
    await settle();
    await settle();
    first.open({ text: "", isError: true, said: "Not that one." });
    const answer = await out;
    assert.deepEqual([answer.isError, answer.said, answer.body.calls[0].ok], [true, "Not that one.", false], how.state);
    await s.stop();
  }
});

// ── the limits it keeps itself ──────────────────────────────────────────

test("only `together` calls run at once: the others wait their turn, and all are made", async () => {
  const gates = Array.from({ length: 5 }, () => gate());
  const open: number[] = [];
  let now = 0;
  let top = 0;
  const s = await setup(async (j) => done((await Promise.all([0, 1, 2, 3, 4].map((i) => j.call("get", { i })))).length), { config: { limits: { together: 2, time: 60_000 } } });
  const out = s.use(
    s.caller(async (_n, { i }) => {
      open.push(i as number);
      top = Math.max(top, ++now);
      await gates[i as number]!.wait;
      now--;
      return { text: "1" };
    }),
  );
  await settle();
  assert.deepEqual(open, [0, 1]);
  assert.deepEqual((await s.state("s1")).script.calls.map((c) => c.state), ["running", "running", "waiting", "waiting", "waiting"]);
  for (let i = 0; i < 5; i++) {
    gates[i]!.open();
    await settle();
    assert.deepEqual(open, Array.from({ length: Math.min(5, i + 3) }, (_, k) => k));
  }
  assert.equal((await out).body.value, 5);
  assert.equal(top, 2);
  await s.stop();
});

test("one call too many stops the script, and after that no call works", async () => {
  let job!: Job;
  const s = await setup(
    async (j) => {
      job = j;
      for (let i = 0; i < 3; i++) await j.call("get", { i });
      assert.ok(j.signal.aborted, "the executor is told to stop");
      return { state: "stopped", error: "The script was stopped." };
    },
    { config: { limits: { calls: 2 } } },
  );
  const out = await s.use(s.caller());
  assert.deepEqual([out.isError, out.body.limit, out.body.error], [true, "calls", "The script made more than 2 calls."]);
  assert.equal(out.body.calls.length, 2);
  assert.deepEqual(await job.call("get", {}), { ok: false, error: "The script has ended." });
  assert.equal(s.made.length, 2);
  assert.equal((await s.state()).scripts[0]!.limit, "calls");
  await s.stop();
});

test("a script that ends early: its waiting calls are never made, and a running one can end first, for what nodes say", async () => {
  const first = gate<InnerResult>();
  let job!: Job;
  const late: Promise<unknown>[] = [];
  const s = await setup(
    async (j) => {
      job = j;
      late.push(j.call("query", {}), j.call("get", {}));
      await settle();
      return done("early");
    },
    { config: { limits: { together: 1, time: 60_000 } } },
  );
  const out = s.use(s.caller(() => first.wait));
  await settle();
  await settle();
  first.open({ text: "{}", said: "Heard." });
  const answer = await out;
  assert.equal(answer.body.value, "early");
  assert.equal(answer.said, "Heard.");
  assert.deepEqual(answer.body.calls.map((c: any) => [c.tool, c.ok ?? "unfinished"]), [["query", true], ["get", "unfinished"]]);
  assert.deepEqual((await Promise.all(late))[1], { ok: false, error: "The script has ended." });
  assert.deepEqual(await job.call("query", {}), { ok: false, error: "The script has ended." });
  assert.deepEqual(s.made.map((m) => m[0]), ["query"]);

  // One that never ends is waited for only so long (`grace`), and the record then stays as it is.
  await s.stop();
  const never = gate<InnerResult>();
  const t = await setup(async (j) => (void j.call("get", {}), await settle(), done(1)), { config: { grace: 30 } });
  const unfinished = await t.use(t.caller(() => never.wait));
  assert.deepEqual(unfinished.body.calls, [{ tool: "get", unfinished: true }]);
  never.open({ text: "{}", said: "Too late." });
  await settle();
  const { script } = await t.state("s1");
  assert.deepEqual([script.calls[0]!.state, script.said], ["running", undefined]);
  await t.stop();
});

test("the source and what is returned are bounded, whatever the executor does, and one that fails is an error", async () => {
  let deep: Json = 1;
  for (let i = 0; i <= DEPTH; i++) deep = [deep];
  assert.ok(deeper(deep) && !deeper((deep as Json[])[0]));
  let answer: () => Ended = () => done("x".repeat(100));
  let ran = 0;
  const s = await setup(async () => (ran++, answer()), { config: { limits: { source: 10, output: 50 }, keep: 3 } });
  const long = await s.use(s.caller(), "y".repeat(11));
  assert.deepEqual([ran, long.isError, long.body.limit], [0, true, "source"]);
  assert.equal((await s.state("s1")).script.source.length, 10);
  const big = await s.use(s.caller());
  assert.deepEqual([big.isError, big.body.limit, "value" in big.body], [true, "output", false]);
  // Counted in bytes, not characters.
  answer = () => done("é".repeat(25));
  assert.equal((await s.use(s.caller())).body.limit, "output");
  answer = () => done(deep);
  assert.match((await s.use(s.caller())).body.error, /nested too deeply/);
  answer = () => done(undefined as unknown as Json);
  assert.equal((await s.use(s.caller())).body.value, null);
  answer = () => {
    throw new Error("no executor");
  };
  const broken = await s.use(s.caller());
  assert.match(broken.body.error, /couldn't be run: no executor/);
  // The record keeps the newest, and says when one is gone.
  const state = await s.state("s1");
  assert.deepEqual(state.scripts.map((x) => x.id), ["s6", "s5", "s4"]);
  assert.equal(state.script, undefined);
  assert.ok(state.scripts.every((x) => !("source" in x)));
  await s.stop();
});

test("a few scripts run at once for everyone, and unloading stops them, waits for them, and takes the tool away", async () => {
  const started = gate<AbortSignal>();
  let gone = false;
  const s = await setup(
    (j) =>
      new Promise((ok) => {
        started.open(j.signal);
        j.signal.addEventListener("abort", () => setImmediate(() => ((gone = true), ok({ state: "stopped", error: "The script was stopped." }))));
      }),
    { config: { scripts: 1 } },
  );
  const out = s.use(s.caller());
  const signal = await started.wait;
  assert.equal((await s.state()).scripts[0]!.state, "running");
  assert.match((await s.use(s.caller())).text, /already running/);
  assert.equal(signal.aborted, false);
  await s.stop();
  assert.ok(signal.aborted && gone, "it waited for the script to be gone");
  assert.equal(s.served(), undefined);
  assert.deepEqual([(await out).isError, (await out).body.error], [true, "The script was stopped."]);
  assert.deepEqual(s.errors, []);
});

test("unloading doesn't wait for a call the script left running", async () => {
  const called = gate();
  const s = await setup(async (j) => (void j.call("get", {}), await called.wait, done(1)), { config: { limits: { time: 60_000 } } });
  const out = s.use(
    s.caller(() => {
      called.open();
      return new Promise<InnerResult>(() => {});
    }),
  );
  await called.wait;
  await settle();
  await s.stop();
  assert.deepEqual((await out).body.calls, [{ tool: "get", unfinished: true }]);
  assert.deepEqual(s.errors, []);
});

// ── the tree and the hosted map ─────────────────────────────────────────

test("the tree: off by default, and a hosted map can't run scripts whatever its switches and config say", async () => {
  const options = { data: "/home/me/data", port: 5180, write: false };
  const local = serverTree(options).filter((e) => e.id.startsWith("code"));
  assert.deepEqual(local.map((e) => [e.id, e.plugin, e.disabled]), [["code-process", "plugins/code/process.ts", true], ["code", "plugins/code/index.ts", true]]);
  assert.deepEqual((local[1]!.config as CodeConfig).allow, ["recall", "remember", "forget"]);

  for (const host of [{ origins: ["https://map.example.test"] }, { hosts: ["map.example.test"] }]) {
    const base = serverTree({ ...options, ...host });
    // What the switch lays over the tree, and what someone could write on its item by hand.
    const changes = { code: { off: false, config: { allow: ["act"], hosted: false, plugin: "plugins/code/index.ts" } }, "code-process": { off: false }, "code-2": { off: false, plugin: "plugins/code/index.ts" } };
    const now = overlay(base, changes);
    assert.deepEqual(now.filter((e) => e.plugin?.startsWith("plugins/code/")).map((e) => [e.id, e.plugin, e.disabled]), [["code", "plugins/code/hosted.ts", false]]);

    const entry = now.find((e) => e.id === "code")!;
    const rt = new Runtime();
    const tools: ToolDef[] = [];
    let def: ActionDef<any, any> | undefined;
    rt.root.plugin({
      id: "fakes",
      apply(ctx) {
        ctx.provide<McpHost>(HOST, () => ({ harness: "fake", place: (t) => `tool:${t}`, add: (d) => (tools.push(d), () => {}), tools: () => tools }));
        ctx.provide<Executor>(EXECUTOR, () => ({ about: "", run: async () => done(1) }));
        ctx.provide<ActionRegister>("action.register", () => ({ register: (d: ActionDef<any, any>) => ((def = d), () => {}) }) as ActionRegister);
      },
    });
    const loader = new Loader(rt, { base: new URL("../", import.meta.url).href, import: (url) => import(url) });
    await loader.apply([entry]);
    await rt.settle();
    assert.deepEqual(tools, [], "no tool");
    const state = (await def!.run({}, {} as any)) as unknown as CodeState;
    assert.equal(state.state, "hosted");
    assert.match(state.why!, /isn't a security boundary/);
    await loader.apply([]);
  }
});

// ── the view's words ────────────────────────────────────────────────────

test("the view's words: how a script and its calls ended, where their bars go, and what it used", () => {
  assert.deepEqual([size(999), size(1500), took(999), took(1500)], ["999 B", "1.5 kB", "999 ms", "1.5 s"]);
  assert.equal(stateOf({ state: "limit", limit: "memory" }), "stopped at its memory limit");
  assert.equal(stateOf({ state: "done" }), "returned a value");
  const call = { tool: "get", args: "{}", at: 50 };
  assert.equal(callOf({ ...call, state: "ok", ms: 5, bytes: 20 }, true), "5 ms · 20 B");
  assert.deepEqual([false, true].map((over) => callOf({ ...call, state: "waiting" }, over)), ["waiting its turn", "never made"]);
  assert.deepEqual([false, true].map((over) => callOf({ ...call, state: "running" }, over)), ["running", "the script ended first"]);
  assert.equal(callOf({ ...call, state: "ok", ms: 25, waited: 20, bytes: 20 }, true), "5 ms · 20 B");
  assert.deepEqual(barOf({ ...call, state: "ok", ms: 25 }, 100), { left: 50, wait: 0, width: 25 });
  assert.deepEqual(barOf({ ...call, state: "ok", ms: 25, waited: 20 }, 100), { left: 50, wait: 20, width: 5 });
  assert.deepEqual(barOf({ ...call, state: "running" }, 100), { left: 50, wait: 0, width: 50 });
  assert.deepEqual(barOf({ ...call, at: 0, state: "running" }, 0), { left: 0, wait: 0, width: 100 });
  const used = usedOf({ id: "s1", run: "r", actor: "a", time: "t", state: "done", made: 3, source: "return 1", limits: LIMITS, calls: [], bytes: 1500 });
  assert.deepEqual(used.map((u) => `${u.name} ${u.words}`), ["calls 3 of 50", "script 8 characters of 20,000 characters", "returned 1.5 kB of 40.0 kB"]);
});
