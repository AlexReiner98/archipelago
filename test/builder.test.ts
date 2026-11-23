import assert from "node:assert/strict";
import { test } from "node:test";
import type { ActionInvoke } from "../spec/action.ts";
import type { AgentRun } from "../spec/agent.ts";
import type { ExchangeEvent } from "../spec/exchange.ts";
import type { GraphRead } from "../spec/graph.ts";
import type { ProfileRead } from "../spec/profile.ts";
import { Runtime, type Pack } from "../runtime/core.ts";
import { Loader, type Entry } from "../runtime/loader.ts";
import action from "../packs/action/index.ts";
import agent from "../packs/agent/index.ts";
import exchange from "../packs/exchange/index.ts";
import graph from "../packs/graph/index.ts";
import types from "../packs/types/index.ts";
import record from "../packs/record/index.ts";
import links from "../packs/links/index.ts";
import items from "../packs/items/index.ts";
import words from "../packs/words/index.ts";
import profile from "../packs/profile/index.ts";
import builder from "../packs/builder/index.ts";
import schema from "../packs/schema/index.ts";
import { adoptProblems, compare, measure, SOURCE_SEED, tellsStep, tourStep, VOICE_SEED } from "../packs/builder/model.ts";

const T = "2026-11-22T10:00:00.000Z";

// --- The rules, pure ---

test("the tour says one step per session, in order, and stops once the person has a profile", () => {
  assert.equal(tourStep({ 1: 0, 2: 0, 3: 0 }, false), 1);
  assert.equal(tourStep({ 1: 1, 2: 0, 3: 0 }, false), 2);
  assert.equal(tourStep({ 1: 2, 2: 1, 3: 0 }, false), 3);
  assert.equal(tourStep({ 1: 1, 2: 1, 3: 1 }, false), null);
  assert.equal(tourStep({ 1: 0, 2: 0, 3: 0 }, true), null, "a profile of their own ends the tour");
});

test("a researched node needs a source and evidence, each with a web address, and a place of the spec", () => {
  const good = { title: "Ruff after edits", kind: "hook" as const, at: ["file:**/*.py"], words: "Run ruff check on the file you changed.", prevents: "lint errors", sources: [{ url: "https://docs.astral.sh/ruff/" }], evidence: [{ claim: "Ruff replaces Flake8 and isort.", url: "https://docs.astral.sh/ruff/" }] };
  assert.deepEqual(adoptProblems(good), []);
  assert.match(adoptProblems({ ...good, sources: [] }).join(" "), /sources: at least one/);
  assert.match(adoptProblems({ ...good, evidence: [{ claim: "it works", url: "trust me" }] }).join(" "), /not a web address/);
  assert.match(adoptProblems({ ...good, at: ["anywhere"] }).join(" "), /not a place/);
  assert.match(adoptProblems({ ...good, prevents: "" }).join(" "), /prevents/);
});

test("a reply tells the step when it names the profile, anywhere in it", () => {
  assert.equal(tellsStep("It is a shop.\n\nThis session uses the starter Profile builder."), true);
  assert.equal(tellsStep("It is a shop."), false);
  assert.equal(tellsStep(undefined), false);
});

test("every seeded source is a web address, and every voice its own", () => {
  for (const s of SOURCE_SEED) assert.match(s.url, /^https:\/\//);
  assert.equal(new Set(VOICE_SEED.map((v) => v.voice)).size, VOICE_SEED.length);
});

const ev = (seq: number, e: Partial<ExchangeEvent>): ExchangeEvent => ({ id: `e${seq}`, run: "r", seq, time: T, direction: "from_agent", kind: "act", ...e });

test("a bench's runs are measured from their events and compared: the check first, then failures", () => {
  const tool = (seq: number, command: string, ok: boolean, time = T) => ev(seq, { time, place: "tool:Bash", act: { kind: "tool", by: "agent", input: { command }, ok } });
  const a = measure("ra", [ev(1, { kind: "begin" }), tool(2, "ls", true), tool(3, "npm test", false), tool(4, "npm test", true, "2026-11-22T10:01:00.000Z"), ev(5, { kind: "end" })], "npm test");
  const b = measure("rb", [ev(1, { kind: "begin" }), tool(2, "npm test", false), ev(3, { kind: "end" })], "npm test");
  assert.deepEqual([a.check, a.acts, a.failed, a.seconds, a.ended], ["passed", 3, 1, 60, true]);
  assert.equal(b.check, "failed");
  const c = compare(a, b);
  assert.equal(c.better, "a");
  assert.equal(c.rows.find((r) => r.key === "check")?.better, "a");
  assert.equal(c.rows.find((r) => r.key === "failed")?.better, "even", "one failed call each");
  assert.equal(compare(b, b).better, "even");
  assert.equal(compare({ ...b, seconds: 15 }, { ...b, seconds: 14 }).better, "even", "a second in fifteen is even");
  assert.equal(compare({ ...b, seconds: 15 }, { ...b, seconds: 14 }, 0).better, "b", "unless the config says so");
});

// --- On a map, through the agent ---

const probe: Pack = { id: "probe", inject: ["agent.run", "action.invoke", "graph.read", "exchange.read", "profile.read"], apply() {} };

async function setup(before: string[] = []) {
  const rt = new Runtime();
  const errors: unknown[] = [];
  rt.onError = (_f, e) => errors.push(e);
  const modules: Record<string, Pack> = { graph, action, types, schema, record, links, items, exchange, agent, words, profile, builder, probe } as Record<string, Pack>;
  const BASE = "mem:/packs/";
  const loader = new Loader(rt, { base: BASE, import: async (url) => ({ default: modules[url.slice(BASE.length)] }) });
  const tree: Entry[] = ["graph", "action", "types", "schema", "record", "links", "items", "exchange", "agent", "words", "profile", "builder", "probe"].map((id) => ({ id, pack: id }));
  await loader.apply(tree);
  await rt.settle();
  const ctx = (run: string) => loader.fiber("probe")!.ctx.intercept({ actor: { id: "e_agent", kind: "agent" }, run });
  const act = async <O = Record<string, unknown>>(run: string, a: string, input: Record<string, unknown>) => {
    const out = await ctx(run).get<ActionInvoke>("action.invoke").invoke({ action: a, input: input as never, authority: { of: "agent", basis: "test" }, reason: "test" });
    return out as { ok: true; output: O } | { ok: false; refused: { code: string; message: string } };
  };
  const must = async <O = Record<string, unknown>>(run: string, a: string, input: Record<string, unknown>) => {
    const out = await act<O>(run, a, input);
    assert.ok(out.ok, JSON.stringify(out));
    return (out as { output: O }).output;
  };
  for (const title of before) await must("setup", "items.create", { type: "profile", title });
  const g = ctx("probe").get<GraphRead>("graph.read");
  const session = async (run: string, extra: Record<string, unknown> = {}) => {
    const r = ctx(run).get<AgentRun>("agent.run");
    await r.begin({ run, agent: { id: "e_agent", kind: "agent" }, harness: "test", reaches: [], cwd: "C:/work/shop", facts: { cwd: "C:/work/shop" }, ...extra });
    await r.reach({ run, places: ["session_start"], time: T });
    const said = await r.reach({ run, places: ["prompt"], time: T, input: "hello" });
    return { r, said: said.said.map((s) => s.text) };
  };
  return { rt, errors, act, must, graph: g, session, read: ctx("probe").get<ProfileRead>("profile.read"), runs: () => ctx("probe").get<import("../spec/exchange.ts").ExchangeRead>("exchange.read") };
}

test("a new map's first run seeds the builder; three sessions hear the tour; a profile of their own leads to research, then a benchmark", async () => {
  const { rt, errors, act, must, graph, session, read, runs } = await setup();
  assert.equal((await graph.of("profile", { limit: 10 })).items.length, 0, "nothing before the first run: Field keeps its connect card");

  const s1 = await session("r1");
  const [starter] = (await graph.of("profile", { limit: 10 })).items;
  assert.equal(starter?.fields.title, "Profile builder");
  assert.equal(starter?.fields.fallback, true);
  assert.ok(s1.said.some((t) => t.includes("first session")), "step 1 at the first session");
  assert.ok(!s1.said.some((t) => t.includes("Second session")));
  const asked = await s1.r.reach({ run: "r1", places: ["reply_end"], time: T, input: "It is a shop." });
  assert.equal(asked.refused?.code, "ask", "a reply that leaves the step out is asked for it");
  assert.match(asked.refused!.text, /what the map does for you/);
  assert.equal((await s1.r.reach({ run: "r1", places: ["reply_end"], time: T, input: "Still a shop." })).refused, undefined, "once");
  await s1.r.end("r1", T);

  assert.ok((await session("r2")).said.some((t) => t.includes("Second session")), "step 2");
  const s3 = await session("r3");
  assert.ok(s3.said.some((t) => t.includes("builder.make")), "step 3");

  const made = await must<{ profile: string }>("r3", "builder.make", { title: "Shop", about: "A Python web shop" });
  const s4 = await session("r4");
  assert.ok(!s4.said.some((t) => /session on this map/.test(t)), "the tour is over");
  const research = s4.said.find((t) => t.includes("builder.adopt"));
  assert.ok(research?.includes("Shop") && research.includes("https://docs.astral.sh/ruff/"), "research names the profile and the starting sources");
  const info = (await runs().runs({ limit: 20 })).items.find((r) => r.run === "r4")!;
  assert.deepEqual((await read.of(info)).map((p) => p.title), ["Shop", "Profile builder"], "their profile, and the builder it is part of");

  const refused = await act("r4", "builder.adopt", { title: "Ruff", kind: "hook", at: ["file:**/*.py"], words: "Run ruff.", prevents: "lint errors", sources: [], evidence: [] });
  assert.ok(!refused.ok && refused.refused.code === "builder.adopt", "no sources, no node");
  const adopted = await must<{ node: string; profile: string }>("r4", "builder.adopt", {
    title: "Ruff after edits", kind: "hook", at: ["file:**/*.py"], words: "Run ruff check on the file you changed.", prevents: "lint errors",
    sources: [{ url: "https://docs.astral.sh/ruff/", title: "Ruff" }], evidence: [{ claim: "Ruff replaces Flake8, Black and isort.", url: "https://docs.astral.sh/ruff/" }],
  });
  assert.equal(adopted.profile, made.profile);
  const [node] = await graph.get([adopted.node]);
  assert.deepEqual([node?.fields.status, node?.fields.from, node?.fields.misses], ["trial", "research", "lint errors"]);

  const corrected = await must<{ node: string }>("r4", "builder.correct", { said: "don't run the whole suite", place: "tool:Bash", words: "Run only the tests for the file you changed." });
  const [c] = await graph.get([corrected.node]);
  assert.equal(c?.fields.from, "correction");

  // The next session is offered a benchmark.
  const s5 = await session("r5");
  assert.ok(s5.said.some((t) => t.includes("builder.version")), "a bench is offered once research and trials are in");

  const b = await must<{ profile: string }>("r5", "builder.version", { profile: made.profile });
  const bench = await must<{ bench: string }>("r5", "builder.bench", { task: "Add a product", check: "pytest", a: made.profile, b: b.profile });
  await must("r5", "builder.side", { bench: bench.bench, side: "a" });
  const sa = await session("r5:a", { parent: "r5", facts: { cwd: "C:/work/shop", parent: "r5" } });
  await must("r5", "builder.side", { bench: bench.bench, side: "b" });
  const sb = await session("r5:b", { parent: "r5", facts: { cwd: "C:/work/shop", parent: "r5" } });
  const infoOf = async (run: string) => (await runs().runs({ limit: 20 })).items.find((r) => r.run === run)!;
  assert.deepEqual((await read.of(await infoOf("r5:a"))).map((p) => p.title), ["Shop", "Profile builder"]);
  assert.deepEqual((await read.of(await infoOf("r5:b"))).map((p) => p.title), ["Shop · B", "Profile builder"], "side B is in the version only");
  assert.ok(!sa.said.some((t) => t.includes("builder.version")), "a subagent is no new session");
  await sa.r.act({ run: "r5:a", place: "tool:Bash", time: T, kind: "tool", by: "agent", input: { command: "pytest -q" }, ok: true });
  await sb.r.act({ run: "r5:b", place: "tool:Bash", time: T, kind: "tool", by: "agent", input: { command: "pytest -q" }, ok: false });
  await sa.r.end("r5:a", T);
  await sb.r.end("r5:b", T);
  await rt.settle();
  await new Promise((r) => setTimeout(r, 30));
  const [done] = await graph.get([bench.bench]);
  assert.equal(done?.fields.status, "done");
  assert.equal((done?.fields.result as { better: string }).better, "a");

  const st = await must<{ steps: { key: string; done: boolean }[]; profiles: { title: string; nodes: { origin: string }[] }[]; sources: unknown[]; benches: { status: string }[] }>("r5", "builder.state", {});
  assert.deepEqual(st.steps.filter((s) => s.done).map((s) => s.key), ["connected", "told", "profile", "own", "research", "bench"], "no keep pack here: no feed yet");
  assert.deepEqual(st.profiles.map((p) => p.title), ["Shop", "Shop · B"]);
  assert.deepEqual(st.profiles[0]!.nodes.map((n) => n.origin).sort(), ["correction", "research"]);
  assert.equal(st.sources.length, SOURCE_SEED.length);
  assert.deepEqual(errors, []);
});

test("a map that has profiles is left as it is; the seed can be asked for once", async () => {
  const { errors, must, act, graph, session } = await setup(["Mine"]);
  const s = await session("r1");
  assert.ok(!s.said.some((t) => t.includes("first session")));
  assert.equal((await graph.of("profile", { limit: 10 })).items.length, 1);
  await must("r1", "builder.seed", {});
  const again = await act("r1", "builder.seed", {});
  assert.ok(!again.ok && again.refused.code === "builder.seeded");
  assert.deepEqual(errors, []);
});
