import assert from "node:assert/strict";
import { test } from "node:test";
import type { ActionInvoke, ActionRegister } from "../spec/action.ts";
import type { AgentRun } from "../spec/agent.ts";
import type { Dispose, Json } from "../spec/common.ts";
import type { GraphRead } from "../spec/graph.ts";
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
import mcp from "../plugins/mcp/index.ts";
import type { McpHost } from "../plugins/mcp/host.ts";
import origin, { type Origin } from "../plugins/origin/index.ts";
import { EVENTS_MAX, firstMade, JOURNAL_MAX, resultIn, type JournalEntry } from "../plugins/origin/find.ts";
import { limit, words } from "../plugins/origin/words.ts";
import question from "../plugins/question/index.ts";
import record from "../plugins/record/index.ts";
import schema from "../plugins/schema/index.ts";
import sync from "../plugins/sync/index.ts";
import types from "../plugins/types/index.ts";
import work from "../plugins/work/index.ts";

// ── pure ────────────────────────────────────────────────────────────────

const set = (id: string, facts: JournalEntry["facts"], header: Partial<JournalEntry["header"]> = {}): JournalEntry =>
  ({ id, seq: Number(id.slice(1)), committed: "2026-01-01T00:00:00Z", facts, header: { actor: { id: "a", kind: "agent" }, authority: { of: "agent", basis: "b" }, plugin: { id: "p" }, action: "x.y", reason: "r", time: "2026-01-01T00:00:00Z", ...header } }) as JournalEntry;

test("resultIn: a call's result as an adapter keeps it, a string or text blocks, with what the map said after it; nothing else", () => {
  const said = '{"id":"i_a","change":"c1"}';
  const want = { id: "i_a", change: "c1" };
  assert.deepEqual(resultIn(said), want);
  assert.deepEqual(resultIn(`${said}\n\n[A node] words`), want);
  assert.deepEqual(resultIn([{ type: "text", text: `${said}\n\n[A node] {"id":"i_b","change":"c2"}` }]), want);
  assert.deepEqual(resultIn({ content: [{ type: "text", text: said }] }), want);
  // Through the act tool, the action's output is inside.
  assert.deepEqual(resultIn('{"output":{"id":"i_a"},"change":"c1"}'), want);
  for (const none of [null, undefined, 3, "", "not json", '{"id":"i_a"}', '{"change":"c1"}', '{"items":[{"id":"i_a","change":"c1"}]}', [{ type: "image" }], "i_a c1"]) assert.equal(resultIn(none as Json), undefined, JSON.stringify(none));
});

test("firstMade: the oldest set that made the item, not a new type, a later set, or one that put it back", () => {
  const made = set("c1", [["+", "i", "type", "record"], ["+", "i", "title", "T"]]);
  const other = set("c2", [["+", "j", "type", "record"], ["+", "i", "title", "U"]]);
  const retyped = set("c3", [["-", "i", "type", "record"], ["+", "i", "type", "finding"]]);
  const back = set("c5", [["+", "i", "type", "record"]], { undoes: "c4" });
  // Newest first, as the journal gives them.
  assert.equal(firstMade("i", [back, retyped, other, made])?.id, "c1");
  assert.equal(firstMade("i", [retyped, other]), undefined);
  assert.equal(firstMade("j", [retyped, other, made])?.id, "c2");
  // Only a put-back is left: what made it first isn't in the journal.
  assert.equal(firstMade("i", [back, retyped]), undefined);
});

test("words: each answer says what is known, and never more", () => {
  const base: Origin = { item: "i", state: "call", made: { change: "c1", time: "t", action: "mcp.tell", actor: { id: "claude-code", kind: "agent" } }, run: "run-1", call: { seq: 4, place: "tool:x__tell", time: "t" } };
  // A seq counts every event of the run, not only its calls.
  assert.equal(words(base), "Told in its run: the call is event 4.");
  assert.match(words({ ...base, state: "run", call: undefined, read: { events: 9, whole: true } }), /none of the run's 9 saved events/i);
  assert.match(words({ ...base, state: "run", call: undefined, read: { events: EVENTS_MAX, whole: false } }), new RegExp(`first ${EVENTS_MAX} events`));
  assert.match(words({ ...base, state: "run", call: undefined, read: { events: 0, whole: true } }), /no saved events/i);
  assert.match(words({ ...base, state: "copied", run: undefined, call: undefined }), /original run wasn't saved/);
  assert.match(words({ ...base, state: "other", call: undefined, made: { ...base.made!, action: "items.create" } }), /items\.create/);
  for (const why of ["journal_limit", "journal_missing", "no_journal"] as const) assert.ok(words({ item: "i", state: "unknown", why }).length > 10, why);
  // A copy's change says when it came here, not where it was made.
  assert.match(limit(base), /where it was made, not what it's based on/);
  assert.match(limit({ ...base, state: "copied" }), /copied here, not where it was first made or what it's based on/);
  // Where it came from isn't whether it's true.
  for (const s of ["call", "run", "copied", "other"] as const) assert.doesNotMatch(words({ ...base, state: s, read: { events: 1, whole: true } }), /proof|proves|verified|supports|true/i);
});

// ── the action ──────────────────────────────────────────────────────────

const BASE = "mem:/plugins/";
const RUN = "run-1";
const AGENT = { id: "claude-code", kind: "agent" as const };
const TELL = "tool:mcp__archipelago__remember";
const ALL = ["graph", "action", "types", "work", "question", "record", "actor", "links", "items", "schema", "history", "sync", "exchange", "agent", "host", "mcp", "origin", "fake", "probe"];

/** How far origin reads in these tests (its config): past a page of each (100 sets, LIMIT_MAX events), well short of the defaults. */
const LIMITS = { journalMax: 200, eventsMax: 1_100 };

async function setup(ids = ALL) {
  const host: Plugin = {
    id: "host",
    inject: ["agent.run", "action.invoke"],
    apply(ctx: Context) {
      ctx.provide<McpHost>("mcp.host", (_c, from) => ({ harness: "test", place: (t) => `tool:mcp__archipelago__${t}`, add: (): Dispose => from.effect(() => () => undefined) }));
    },
  };
  // Makes a record through an action of its own, and edits one many times.
  const fake: Plugin = {
    id: "fake",
    inject: ["action.register"],
    apply(ctx: Context) {
      ctx.get<ActionRegister>("action.register").register({
        name: "fake.many",
        title: "Change a title back and forth",
        input: { type: "object", properties: { id: { type: "string" }, from: { type: "string" }, to: { type: "string" } } },
        async run(i: { id: string; from: string; to: string }, call) {
          call.write([["-", i.id, "title", i.from], ["+", i.id, "title", i.to]]);
          return {};
        },
      });
    },
  };
  const probe: Plugin = { id: "probe", inject: ["graph.read", "action.invoke"], apply() {} };
  const modules: Record<string, Plugin> = { graph, action, types, work, question, record, actor, links, items, schema, history, sync, exchange, agent, host, mcp, origin, fake, probe };
  const rt = new Runtime();
  const errors: unknown[] = [];
  rt.onError = (_f, e) => errors.push(e);
  const loader = new Loader(rt, { base: BASE, import: async (url) => ({ default: modules[url.slice(BASE.length, -3)] }) });
  const tree: Entry[] = ids.map((id) => ({ id, plugin: `${id}.ts`, ...(id === "origin" ? { config: LIMITS } : {}) }));
  await loader.apply(tree);
  await rt.settle();
  const inRun = (run?: string) => loader.fiber("probe")!.ctx.intercept({ actor: AGENT, ...(run ? { run } : {}) }).get<ActionInvoke>("action.invoke");
  const agentIn = (run: string) => loader.fiber("host")!.ctx.intercept({ actor: AGENT, run }).get<AgentRun>("agent.run");
  const act = async (name: string, input: Json, run?: string) => {
    const out = await inRun(run).invoke<any>({ action: name, input, authority: { of: "agent", basis: "a private basis" }, reason: "a private reason" });
    if (!out.ok) throw new Error(`${out.refused.code}: ${out.refused.message}`);
    return out;
  };
  return {
    rt, loader, tree, errors, act,
    begin: (run = RUN, facts?: Record<string, Json>) => agentIn(run).begin({ run, agent: AGENT, harness: "test", reaches: [], ...(facts ? { facts } : {}) } as never),
    /** What an adapter records of a call. */
    record: (run: string, place: string, output: Json, over: { input?: Json; ok?: boolean } = {}) =>
      agentIn(run).act({ run, place, time: new Date().toISOString(), kind: "tool", by: "agent", input: over.input ?? { said: "private words" }, output, ok: over.ok ?? true }),
    /** An item remembered in a run, as the remember tool makes it. */
    tell: async (input: { said: string }, run: string | undefined = RUN) => {
      const out = await act("mcp.remember", { title: input.said, text: input.said }, run);
      return { id: out.output.id as string, change: out.change as string };
    },
    of: async (item: string) => (await act("origin.of", { item })).output as Origin,
    graph: () => loader.fiber("probe")!.ctx.get<GraphRead>("graph.read"),
    close: () => loader.apply([]),
  };
}

test("origin.of: a told claim's run and call, by both ids in its result, with none of its words, and nothing written", async () => {
  const s = await setup();
  try {
    await s.begin();
    const one = await s.tell({ said: "private words" });
    const two = await s.tell({ said: "other words" });
    // A refused tell, one whose ids are another's, and another tool naming both: none is the call.
    await s.record(RUN, TELL, JSON.stringify(one), { ok: false });
    await s.record(RUN, TELL, JSON.stringify({ id: two.id, change: one.change }));
    await s.record(RUN, TELL, JSON.stringify({ id: one.id, change: two.change }));
    await s.record(RUN, "tool:Bash", JSON.stringify(one));
    await s.record(RUN, TELL, [{ type: "text", text: `${JSON.stringify(one)}\n\n[A node] private words` }]);

    const before = (await s.act("history.state", {})).output;
    const got = await s.of(one.id);
    assert.deepEqual([got.state, got.run, got.made?.change, got.made?.action, got.made?.actor, got.edited], ["call", RUN, one.change, "mcp.remember", AGENT, false]);
    assert.deepEqual([got.call?.place, got.call?.seq], [TELL, 6], "the fifth act, after the run's begin");
    assert.doesNotMatch(JSON.stringify(got), /private/, "no reason, basis, input, output or title");
    assert.deepEqual((await s.act("history.state", {})).output, before, "nothing was written");

    // Told, but its call wasn't recorded.
    const none = await s.of(two.id);
    assert.deepEqual([none.state, none.run, none.call, none.read], ["run", RUN, undefined, { events: 6, whole: true }]);
    assert.deepEqual(s.errors, []);
  } finally {
    await s.close();
  }
});

test("origin.of: an older map's tell, or act with mcp.tell, counts, and a copy in a replay's run never does", async () => {
  const s = await setup();
  try {
    await s.begin();
    const told = await s.tell({ said: "private words" });
    // Another run holds the same call, as a replay of this one does.
    await s.begin("replay-1", { replay_of: RUN });
    await s.record("replay-1", TELL, JSON.stringify(told));
    assert.deepEqual([(await s.of(told.id)).state, (await s.of(told.id)).run], ["run", RUN]);
    await s.record(RUN, "tool:mcp__archipelago__act", JSON.stringify({ output: { id: told.id }, change: told.change }), { input: { action: "items.create" } });
    assert.equal((await s.of(told.id)).state, "run", "another action's result isn't the tell");
    await s.record(RUN, "tool:mcp__archipelago__act", JSON.stringify({ output: { id: told.id }, change: told.change }), { input: { action: "mcp.tell" } });
    const got = await s.of(told.id);
    assert.deepEqual([got.state, got.run, got.call?.place], ["call", RUN, "tool:mcp__archipelago__act"]);

    // The tell tool itself, as a run before #129 called it.
    const older = await s.tell({ said: "older words" });
    await s.record(RUN, "tool:mcp__archipelago__tell", JSON.stringify(older));
    assert.deepEqual([(await s.of(older.id)).state, (await s.of(older.id)).call?.place], ["call", "tool:mcp__archipelago__tell"]);
  } finally {
    await s.close();
  }
});

test("origin.of: it stops after so many events, and says it hasn't read the whole run", async () => {
  const s = await setup();
  try {
    assert.deepEqual([JOURNAL_MAX, EVENTS_MAX], [1000, 10_000], "the defaults, where the config says none");
    await s.begin();
    const told = await s.tell({ said: "private words" });
    for (let i = 0; i < LIMITS.eventsMax; i++) await s.record(RUN, "tool:Read", "x", { input: {} });
    await s.record(RUN, TELL, JSON.stringify(told));
    const got = await s.of(told.id);
    assert.deepEqual([got.state, got.call, got.read], ["run", undefined, { events: LIMITS.eventsMax, whole: false }]);
  } finally {
    await s.close();
  }
});

test("origin.of: a run with no saved events, a tell outside a run, and one made another way", async () => {
  const s = await setup();
  try {
    const lost = await s.tell({ said: "private words" }, "run-gone");
    assert.deepEqual([(await s.of(lost.id)).state, (await s.of(lost.id)).run, (await s.of(lost.id)).read], ["run", "run-gone", { events: 0, whole: true }]);

    const alone = (await s.act("mcp.remember", { title: "private words", text: "private words" })).output.id;
    const a = await s.of(alone);
    assert.deepEqual([a.state, a.run, a.made?.action], ["other", undefined, "mcp.remember"]);

    const made = (await s.act("items.create", { type: "record", title: "private words", fields: { kind: "said" } }, RUN)).output.id;
    const m = await s.of(made);
    assert.deepEqual([m.state, m.made?.action, m.run, m.call], ["other", "items.create", RUN, undefined], "its kind says told; its change doesn't");
  } finally {
    await s.close();
  }
});

test("origin.of: a synced copy says it is one, with no run guessed from its words", async () => {
  const s = await setup();
  try {
    const whole = { type: "record", status: "current", title: "private words", kind: "said" };
    const out = await s.act("sync.apply", { writes: [{ id: "i_copied01", whole }] });
    assert.ok(out.change);
    const got = await s.of("i_copied01");
    assert.deepEqual([got.state, got.run, got.call, got.made?.action], ["copied", undefined, undefined, "sync.apply"]);
    assert.doesNotMatch(JSON.stringify(got), /private/);
  } finally {
    await s.close();
  }
});

test("origin.of: told, undone and put back, the first tell is still its origin; an edit since then shows", async () => {
  const s = await setup();
  try {
    await s.begin();
    const told = await s.tell({ said: "private words" });
    await s.record(RUN, TELL, JSON.stringify(told));
    const undo = (await s.act("history.undo", { change: told.change })).change!;
    assert.equal((await s.graph().get([told.id]))[0], null);
    await s.act("history.undo", { change: undo });
    const back = await s.of(told.id);
    assert.deepEqual([back.state, back.made?.change, back.edited], ["call", told.change, false]);

    await s.act("items.set", { id: told.id, fields: { status: "superseded" } });
    assert.equal((await s.of(told.id)).edited, false, "a status isn't what it says");
    const edit = (await s.act("items.set", { id: told.id, fields: { title: "new private words" } })).change!;
    assert.equal((await s.of(told.id)).edited, true);
    await s.act("history.undo", { change: edit });
    assert.equal((await s.of(told.id)).edited, false, "undone, it says what it said");
  } finally {
    await s.close();
  }
});

test("origin.of: a long journal is read so far, and says so; no item, no journal, and the plugin unloaded", async () => {
  const s = await setup();
  try {
    const id = (await s.act("items.create", { type: "record", title: "a" })).output.id;
    for (let i = 0; i < LIMITS.journalMax; i++) await s.act("fake.many", { id, from: i % 2 ? "b" : "a", to: i % 2 ? "a" : "b" });
    const long = await s.of(id);
    assert.deepEqual([long.state, long.why, long.made], ["unknown", "journal_limit", undefined]);
    const none = await s.of("i_none0001");
    assert.deepEqual([none.state, none.why], ["unknown", "journal_missing"]);

    await s.loader.apply(s.tree.filter((e) => e.id !== "history"));
    await s.rt.settle();
    const gone = await s.of(id);
    assert.deepEqual([gone.state, gone.why], ["unknown", "no_journal"]);

    await s.loader.apply(s.tree.filter((e) => e.id !== "origin"));
    await s.rt.settle();
    await assert.rejects(s.of(id), /action\.unknown/);
    assert.deepEqual(s.errors, []);
  } finally {
    await s.close();
  }
});
