/**
 * The exchange plugin's record (ExchangeStore, in the map's database): runs
 * come last active first, a run's end counts only after its last begin, the
 * record outlives a restart, and an old journal file moves in. Events in,
 * runs out. Edition 17: one person's runs, runs kept for keepDays, each
 * run's content sealed with its own key at rest, and forgetting a run.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import exchange, { ExchangeStore, FORGET_RUN, KEEP_DAYS, personOf, runKeyId, type RunSealer } from "../plugins/exchange/index.ts";
import exchangeAtRest from "../plugins/exchange/at-rest.ts";
import action from "../plugins/action/index.ts";
import graph from "../plugins/graph/index.ts";
import types from "../plugins/types/index.ts";
import vault from "../plugins/vault/index.ts";
import work from "../plugins/work/index.ts";
import type { ActionInvoke, Outcome } from "../spec/action.ts";
import type { Json } from "../spec/common.ts";
import type { VaultForgotten } from "../spec/vault.ts";
import { importJournal } from "../plugins/exchange/journal.ts";
import type { ExchangeAppend, ExchangeEvent, ExchangePerson, ExchangeRead, ExchangeWatch } from "../spec/exchange.ts";
import { Runtime, type Plugin } from "../runtime/core.ts";
import { Loader } from "../runtime/loader.ts";
import { unloadAfter } from "./unload.ts";
import { map } from "../runtime/store.ts";

const BASE = "mem:/plugins/";

const begin = (run: string, time: string, title?: string): Omit<ExchangeEvent, "id" | "seq"> => ({
  run,
  time,
  direction: "to_agent",
  kind: "begin",
  detail: { run, started: time, ...(title ? { title } : {}) } as unknown as ExchangeEvent["detail"],
});
const say = (run: string, time: string): Omit<ExchangeEvent, "id" | "seq"> => ({ run, time, direction: "to_agent", kind: "say", node: "words/a", text: "x" });
const end = (run: string, time: string): Omit<ExchangeEvent, "id" | "seq"> => ({ run, time, direction: "to_agent", kind: "end" });

test("runs come by their last event: a long run acting now is before one that began later and stopped", async () => {
  const log = await ExchangeStore.open();
  try {
    await log.append(begin("long", "2026-11-18T09:00:00Z"));
    await log.append(begin("short", "2026-11-21T09:00:00Z"));
    await log.append(end("short", "2026-11-21T09:05:00Z"));
    assert.deepEqual((await log.runs()).items.map((r) => r.run), ["short", "long"]);
    await log.append(say("long", "2026-11-21T10:00:00Z"));
    assert.deepEqual((await log.runs()).items.map((r) => r.run), ["long", "short"]);
    // A page at a time, by the cursor.
    const first = await log.runs({ limit: 1 });
    assert.deepEqual(first.items.map((r) => r.run), ["long"]);
    assert.deepEqual((await log.runs({ limit: 1, after: first.next })).items.map((r) => r.run), ["short"]);
  } finally {
    await log.close();
  }
});

test("a run that begins again after its end is open again", async () => {
  const log = await ExchangeStore.open();
  try {
    await log.append(begin("r", "2026-11-21T09:00:00Z", "First"));
    await log.append(end("r", "2026-11-21T09:10:00Z"));
    assert.equal((await log.info("r"))?.ended, "2026-11-21T09:10:00Z");
    await log.append(begin("r", "2026-11-21T11:00:00Z", "Again"));
    const info = await log.info("r");
    assert.equal(info?.ended, undefined);
    assert.equal(info?.started, "2026-11-21T09:00:00Z");
    assert.equal(info?.title, "Again");
    await log.append(end("r", "2026-11-21T12:00:00Z"));
    assert.equal((await log.info("r"))?.ended, "2026-11-21T12:00:00Z");
  } finally {
    await log.close();
  }
});

test("a run says when it was last heard from: its latest event's time", async () => {
  const log = await ExchangeStore.open();
  try {
    await log.append(begin("r", "2026-11-21T09:00:00Z", "First"));
    assert.equal((await log.info("r"))?.last, "2026-11-21T09:00:00Z");
    await log.append(say("r", "2026-11-21T09:20:00Z"));
    assert.equal((await log.info("r"))?.last, "2026-11-21T09:20:00Z");
  } finally {
    await log.close();
  }
});

test("two records on one map, as two servers would open it, number one run's events in turn and keep one record", async () => {
  const at = map();
  const one = await ExchangeStore.open(await at("exchange"));
  const two = await ExchangeStore.open(await at("exchange"));
  try {
    await one.append(begin("r", "2026-11-21T09:00:00Z", "R"));
    const both = await Promise.all([one.append(say("r", "2026-11-21T09:01:00Z")), two.append(say("r", "2026-11-21T09:01:01Z")), one.append(say("r", "2026-11-21T09:01:02Z"))]);
    assert.deepEqual(both.map((a) => a.event.seq).sort(), [2, 3, 4]);
    assert.deepEqual((await two.events("r")).items.map((e) => e.seq), [1, 2, 3, 4]);
    assert.equal((await two.info("r"))?.title, "R");
  } finally {
    await one.close();
    await two.close();
  }
});

test("each event's row has the item its run took on", async () => {
  const log = await ExchangeStore.open();
  try {
    await log.append({ ...begin("r", "2026-11-21T09:00:00Z"), detail: { run: "r", started: "2026-11-21T09:00:00Z", task: "i_task" } as unknown as ExchangeEvent["detail"] });
    await log.append(say("r", "2026-11-21T09:01:00Z"));
    const rows = await log.sql.query<{ item: string | null }>(`SELECT item FROM ${log.sql.t("events")} ORDER BY n`);
    assert.deepEqual(rows.map((r) => r.item), ["i_task", "i_task"]);
  } finally {
    await log.close();
  }
});

test("exchange.read.runs is last active first, through the plugin", async () => {
  const rt = new Runtime();
  const probe: Plugin = { id: "probe", inject: ["exchange.append", "exchange.read"], apply() {} };
  const modules: Record<string, Plugin> = { "exchange.ts": exchange, "probe.ts": probe };
  const loader = unloadAfter(new Loader(rt, { base: BASE, import: async (url) => ({ default: modules[url.slice(BASE.length)]! }) }));
  await loader.apply([
    { id: "exchange", plugin: "exchange.ts" },
    { id: "probe", plugin: "probe.ts" },
  ]);
  const ctx = loader.fiber("probe")!.ctx;
  const append = ctx.get<ExchangeAppend>("exchange.append");
  const read = ctx.get<ExchangeRead>("exchange.read");
  await append.append(begin("long", "2026-11-18T09:00:00Z", "Long"));
  await append.append(begin("short", "2026-11-21T09:00:00Z", "Short"));
  await append.append(end("short", "2026-11-21T09:05:00Z"));
  assert.deepEqual((await read.runs()).items.map((r) => r.run), ["short", "long"]);
  await append.append(say("long", "2026-11-21T10:00:00Z"));
  const runs = (await read.runs()).items;
  assert.deepEqual(runs.map((r) => r.run), ["long", "short"]);
  assert.equal(runs[0]!.ended, undefined);
  assert.equal(runs[1]!.ended, "2026-11-21T09:05:00Z");
});

const act = (run: string, time: string, output: string): Omit<ExchangeEvent, "id" | "seq"> => ({
  run,
  time,
  direction: "from_agent",
  kind: "act",
  act: { kind: "tool", input: { q: "é" }, output } as unknown as ExchangeEvent["act"],
});

/** The plugin over a map's database in a folder, as a fresh start opens it. */
async function pluginOver(dir: string) {
  const rt = new Runtime();
  const probe: Plugin = { id: "probe", inject: ["exchange.append", "exchange.read", "exchange.watch"], apply() {} };
  const modules: Record<string, Plugin> = { "exchange.ts": exchange, "probe.ts": probe };
  const loader = unloadAfter(new Loader(rt, { base: BASE, import: async (url) => ({ default: modules[url.slice(BASE.length)]! }) }));
  await loader.apply([
    { id: "exchange", plugin: "exchange.ts", config: { store: { dir } } },
    { id: "probe", plugin: "probe.ts" },
  ]);
  const ctx = loader.fiber("probe")!.ctx;
  return { append: ctx.get<ExchangeAppend>("exchange.append"), read: ctx.get<ExchangeRead>("exchange.read"), watch: ctx.get<ExchangeWatch>("exchange.watch"), stop: () => loader.apply([]) };
}

test("in a folder, an act's body comes back whole, before and after a restart", async () => {
  const dir = mkdtempSync(join(tmpdir(), "exchange-"));
  try {
    const pg = join(dir, "postgres");
    const first = await pluginOver(pg);
    const heard: number[] = [];
    first.watch.watch({ run: "r" }, (e) => heard.push(e.seq));
    await first.append.append(begin("r", "2026-11-24T09:00:00Z", "R"));
    await first.append.append(act("r", "2026-11-24T09:01:00Z", "ü".repeat(70_000)));
    await first.append.append(say("r", "2026-11-24T09:02:00Z"));
    await first.append.append(act("r", "2026-11-24T09:03:00Z", "second"));
    assert.deepEqual(heard, [1, 2, 3, 4]);
    const before = (await first.read.events("r")).items;
    assert.equal((before[1]!.act as { output: string }).output.length, 70_000);
    assert.equal((before[3]!.act as { output: string }).output, "second");
    await first.stop();
    const again = await pluginOver(pg);
    const after = (await again.read.events("r")).items;
    assert.deepEqual(after, before);
    assert.equal((await again.read.events("r", { after: "3", limit: 1 })).items[0]!.act !== undefined, true);
    await again.stop();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("by node, newest first, a page at a time", async () => {
  const dir = mkdtempSync(join(tmpdir(), "exchange-"));
  try {
    const p = await pluginOver(join(dir, "postgres"));
    await p.append.append(begin("a", "2026-11-24T09:00:00Z", "A"));
    await p.append.append(say("a", "2026-11-24T09:01:00Z"));
    await p.append.append(begin("b", "2026-11-24T09:02:00Z", "B"));
    await p.append.append(say("b", "2026-11-24T09:03:00Z"));
    const page = await p.read.said("words/a", { limit: 1 });
    assert.deepEqual(page.items.map((e) => e.id), ["b:2"]);
    assert.deepEqual((await p.read.said("words/a", { after: page.next })).items.map((e) => e.id), ["a:2"]);
    await p.stop();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the old journal key is refused with words, not run on an empty record", async () => {
  const rt = new Runtime();
  const errors: unknown[] = [];
  rt.onError = (_f, e) => errors.push(e);
  const loader = unloadAfter(new Loader(rt, { base: BASE, import: async () => ({ default: exchange }) }));
  await loader.apply([{ id: "exchange", plugin: "exchange.ts", config: { journal: "exchange.jsonl" } }]);
  await rt.settle();
  assert.match(String(errors[0]), /config\.journal was the JSON lines file/);
});

test("an old journal moves in: lines from before ids were written get them, a run's summary from its begins, and it runs once", async () => {
  const dir = mkdtempSync(join(tmpdir(), "exchange-"));
  try {
    const file = join(dir, "exchange.jsonl");
    const line = (o: object) => JSON.stringify(o) + String.fromCharCode(10);
    // A line written before events carried an id and a seq.
    writeFileSync(
      file,
      line({ run: "old", time: "2026-11-20T09:00:00Z", direction: "to_agent", kind: "say", node: "words/a", text: "First" }) +
        line({ ...begin("r", "2026-11-24T09:00:00Z", "R"), seq: 1, id: "r:1" }) +
        line({ ...say("r", "2026-11-24T09:01:00Z"), seq: 2, id: "r:2" }) +
        line({ ...end("r", "2026-11-24T09:02:00Z"), seq: 3, id: "r:3" }),
    );
    const store = await ExchangeStore.open();
    try {
      assert.equal(await importJournal(file, store), 4);
      assert.deepEqual((await store.said("words/a")).items.map((e) => [e.run, e.id, e.seq]), [["r", "r:2", 2], ["old", "old:1", 1]]);
      assert.deepEqual((await store.runs()).items.map((r) => [r.run, r.title, r.ended, r.last]), [["r", "R", "2026-11-24T09:02:00Z", "2026-11-24T09:02:00Z"]]);
      assert.deepEqual((await store.events("old")).items.map((e) => e.text), ["First"]);
      await assert.rejects(importJournal(file, store), /already holds events/);
    } finally {
      await store.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("fromFile moves an old journal into the exchange's store, for npm run vault -- migrate", async () => {
  const { openStore } = await import("../runtime/store.ts");
  const { fromFile } = await import("../plugins/exchange/move.ts");
  const dir = mkdtempSync(join(tmpdir(), "exchange-"));
  const sql = await openStore("exchange");
  try {
    const file = join(dir, "exchange.jsonl");
    writeFileSync(file, JSON.stringify(begin("r", "2026-11-24T09:00:00Z", "R")) + String.fromCharCode(10));
    assert.equal(await fromFile(file, undefined, sql), 1);
    assert.deepEqual((await (await ExchangeStore.open(sql)).runs()).items.map((r) => r.title), ["R"]);
  } finally {
    await sql.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

/** A run's begin with the fact `person`, as the harness adapter gives it on a shared map. */
const beginAs = (run: string, time: string, person?: string): Omit<ExchangeEvent, "id" | "seq"> => ({
  run,
  time,
  direction: "from_agent",
  kind: "begin",
  detail: { run, started: time, title: run, ...(person ? { facts: { person } } : {}) } as unknown as ExchangeEvent["detail"],
});

/** The plugin with a probe that injects exchange.person; over a map's database in a folder when one is given. */
async function personal(dir?: string) {
  const rt = new Runtime();
  const probe: Plugin = { id: "probe", inject: ["exchange.append", "exchange.read", "exchange.person"], apply() {} };
  const modules: Record<string, Plugin> = { "exchange.ts": exchange, "probe.ts": probe };
  const loader = unloadAfter(new Loader(rt, { base: BASE, import: async (url) => ({ default: modules[url.slice(BASE.length)]! }) }));
  await loader.apply([
    { id: "exchange", plugin: "exchange.ts", ...(dir ? { config: { store: { dir } } } : {}) },
    { id: "probe", plugin: "probe.ts" },
  ]);
  const ctx = loader.fiber("probe")!.ctx;
  return {
    append: ctx.get<ExchangeAppend>("exchange.append"),
    read: ctx.get<ExchangeRead>("exchange.read"),
    person: ctx.get<ExchangePerson>("exchange.person"),
    close: () => loader.apply([]),
  };
}

for (const where of ["in memory", "in a folder"]) {
  test(`exchange.person gives one person's runs only, ${where}: never a colleague's or a run with no person`, async () => {
    const dir = mkdtempSync(join(tmpdir(), "exchange-"));
    const p = await personal(where === "in a folder" ? join(dir, "postgres") : undefined);
    try {
      await p.append.append(beginAs("pat-1", "2026-12-06T09:00:00Z", "acc_pat"));
      await p.append.append(beginAs("sam-1", "2026-12-06T09:01:00Z", "acc_sam"));
      await p.append.append(beginAs("none", "2026-12-06T09:02:00Z"));
      for (const run of ["pat-1", "sam-1", "none"]) await p.append.append(say(run, "2026-12-06T09:03:00Z"));
      await p.append.append(act("sam-1", "2026-12-06T09:04:00Z", "sam's secret"));
      // The map's own plugins still read the whole record.
      assert.deepEqual((await p.read.runs()).items.map((r) => r.run).sort(), ["none", "pat-1", "sam-1"]);
      // A person reads only the runs they began.
      assert.deepEqual((await p.person.runs("acc_pat")).items.map((r) => r.run), ["pat-1"]);
      assert.deepEqual((await p.person.runs("acc_sam")).items.map((r) => r.run), ["sam-1"]);
      assert.deepEqual((await p.person.runs("acc_kim")).items, []);
      assert.deepEqual((await p.person.runs("")).items, []);
      assert.equal((await p.person.events("acc_pat", "pat-1")).items.length, 2);
      assert.deepEqual(await p.person.events("acc_pat", "sam-1"), { items: [] });
      assert.deepEqual(await p.person.events("acc_pat", "none"), { items: [] });
      assert.deepEqual((await p.person.said("acc_pat", "words/a")).items.map((e) => e.run), ["pat-1"]);
      // Paged over the person's own events, not everyone's.
      const one = await p.person.said("acc_sam", "words/a", { limit: 1 });
      assert.deepEqual([one.items.map((e) => e.run), one.next], [["sam-1"], undefined]);
    } finally {
      await p.close();
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });
}

test("exchange.person's watch hears only the person's own runs, and stops when disposed", async () => {
  const p = await personal();
  try {
    await p.append.append(beginAs("pat-1", "2026-12-06T09:00:00Z", "acc_pat"));
    await p.append.append(beginAs("sam-1", "2026-12-06T09:00:00Z", "acc_sam"));
    const heard: string[] = [];
    const stop = p.person.watch("acc_pat", {}, (e) => heard.push(`${e.run}:${e.kind}`));
    await p.append.append(say("sam-1", "2026-12-06T09:01:00Z"));
    await p.append.append(say("pat-1", "2026-12-06T09:01:00Z"));
    await p.append.append(beginAs("pat-2", "2026-12-06T09:02:00Z", "acc_pat"));
    await p.append.append(beginAs("other", "2026-12-06T09:02:00Z"));
    assert.deepEqual(heard, ["pat-1:say", "pat-2:begin"]);
    await stop();
    await p.append.append(say("pat-1", "2026-12-06T09:03:00Z"));
    assert.equal(heard.length, 2);
  } finally {
    await p.close();
  }
});

const DAY = 86_400_000;

test("a run is kept for keepDays after its last event, then dropped whole, its node events with it", async () => {
  const log = await ExchangeStore.open();
  try {
    await log.append(begin("old", "2026-01-01T09:00:00Z"));
    await log.append(say("old", "2026-01-02T09:00:00Z"));
    await log.append(begin("recent", "2026-01-01T09:00:00Z"));
    await log.append(say("recent", "2026-03-01T09:00:00Z"));
    // Before 1 Feb: only the run last heard from in January goes.
    assert.deepEqual(await log.prune(Date.parse("2026-02-01T00:00:00Z")), ["old"]);
    assert.deepEqual((await log.runs()).items.map((r) => r.run), ["recent"]);
    assert.equal(await log.info("old"), undefined);
    assert.deepEqual((await log.events("old")).items, []);
    assert.deepEqual((await log.said("words/a")).items.map((e) => e.run), ["recent"]);
    assert.deepEqual(await log.prune(Date.parse("2026-02-01T00:00:00Z")), []);
  } finally {
    await log.close();
  }
});

test("the plugin drops runs older than keepDays when it loads, 90 days by default, and keeps every run with 0", async () => {
  const dir = mkdtempSync(join(tmpdir(), "exchange-"));
  try {
    const at = (daysAgo: number) => new Date(Date.now() - daysAgo * DAY).toISOString();
    let n = 0;
    const runsWith = async (config: Record<string, unknown>) => {
      // A fresh database each time, with three runs of different ages.
      const pg = join(dir, `postgres-${++n}`);
      const log = await ExchangeStore.open({ dir: pg });
      for (const [run, ago] of [["a-year-ago", 365], ["last-month", 30], ["last-week", 7]] as const) {
        await log.append(begin(run, at(ago)));
        await log.append(say(run, at(ago)));
      }
      await log.close();
      const rt = new Runtime();
      const probe: Plugin = { id: "probe", inject: ["exchange.read"], apply() {} };
      const modules: Record<string, Plugin> = { "exchange.ts": exchange, "probe.ts": probe };
      const loader = unloadAfter(new Loader(rt, { base: BASE, import: async (url) => ({ default: modules[url.slice(BASE.length)]! }) }));
      await loader.apply([
        { id: "exchange", plugin: "exchange.ts", config: { store: { dir: pg }, ...config } },
        { id: "probe", plugin: "probe.ts" },
      ]);
      const runs = (await loader.fiber("probe")!.ctx.get<ExchangeRead>("exchange.read").runs()).items.map((r) => r.run);
      await loader.apply([]);
      return runs;
    };
    assert.equal(KEEP_DAYS, 90);
    assert.deepEqual(await runsWith({}), ["last-week", "last-month"]);
    assert.deepEqual(await runsWith({ keepDays: 14 }), ["last-week"]);
    assert.deepEqual(await runsWith({ keepDays: 0 }), ["last-week", "last-month", "a-year-ago"]);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});

/** A RunSealer in memory: a run's key is a flag, its content kept beside the row by a token; forgetting drops them all. */
function fakeSealer() {
  const keys = new Map<string, Map<string, Json>>();
  const forgotten = new Set<string>();
  let n = 0;
  const sealer: RunSealer = {
    async seal(run, content) {
      if (forgotten.has(run)) return undefined;
      const k = keys.get(run) ?? new Map();
      keys.set(run, k);
      const token = `t${++n}`;
      k.set(token, content);
      return { $k: 1, $n: run, $c: token };
    },
    async open(items) {
      return items.map((i) => keys.get(i.run)?.get(i.value.$c));
    },
    async forget(run) {
      forgotten.add(run);
      keys.delete(run);
    },
  };
  return { sealer, forgotten };
}

/** Every row of the store, as text: what the database holds. */
const rowsOf = async (log: ExchangeStore) =>
  JSON.stringify([
    ...(await log.sql.query(`SELECT * FROM ${log.sql.t("events")}`)),
    ...(await log.sql.query(`SELECT * FROM ${log.sql.t("runs")}`)),
  ]);

test("with a sealer, an event's content and its run's begins are sealed with its run's key: read back opened, after a restart too", async () => {
  const dir = mkdtempSync(join(tmpdir(), "exchange-"));
  try {
    const pg = join(dir, "postgres");
    const { sealer } = fakeSealer();
    const log = await ExchangeStore.open({ dir: pg }, sealer);
    await log.append(beginAs("r", "2026-12-06T09:00:00Z", "acc_pat"));
    await log.append(act("r", "2026-12-06T09:01:00Z", "the tool's secret output"));
    await log.append(say("r", "2026-12-06T09:02:00Z"));
    const text = await rowsOf(log);
    // What was said and done is not in the rows; what routes it is, and the run's person, for the filter.
    assert.ok(!text.includes("secret") && !text.includes('"title"'));
    assert.ok(text.includes('"node":"words/a"') && text.includes('"kind":"act"'));
    const events = (await log.events("r")).items;
    assert.equal((events[1]!.act as { output: string }).output, "the tool's secret output");
    assert.equal(events[2]!.text, "x");
    await log.close();
    const again = await ExchangeStore.open({ dir: pg }, sealer);
    assert.equal((await again.info("r"))?.title, "r");
    assert.equal(personOf(await again.info("r")), "acc_pat");
    assert.deepEqual((await again.events("r")).items, events);
    await again.close();
    // A record with sealed events and no way to open them says so.
    const plain = await ExchangeStore.open({ dir: pg });
    await assert.rejects(plain.events("r"), /no vault/);
    await plain.close();
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("forgetting a run destroys its key and drops its rows; what it sends after isn't kept, after a restart too", async () => {
  const dir = mkdtempSync(join(tmpdir(), "exchange-"));
  try {
    const pg = join(dir, "postgres");
    const { sealer, forgotten } = fakeSealer();
    const log = await ExchangeStore.open({ dir: pg }, sealer);
    await log.append(beginAs("gone", "2026-12-06T09:00:00Z", "acc_pat"));
    await log.append(act("gone", "2026-12-06T09:01:00Z", "forget me"));
    await log.append(beginAs("kept", "2026-12-06T09:00:00Z", "acc_pat"));
    await log.append(say("kept", "2026-12-06T09:02:00Z"));
    await log.forget("gone");
    assert.ok(forgotten.has("gone"));
    assert.deepEqual((await log.runs()).items.map((r) => r.run), ["kept"]);
    assert.equal(await log.info("gone"), undefined);
    assert.deepEqual((await log.events("gone")).items, []);
    assert.equal(await log.count(), 2);
    // Anything more it sends is not kept.
    assert.equal((await log.append(say("gone", "2026-12-06T09:03:00Z"))).kept, false);
    assert.deepEqual((await log.events("gone")).items, []);
    await log.close();
    // After a restart it is still forgotten, and a run whose key the vault refuses is forgotten when it next sends.
    const again = await ExchangeStore.open({ dir: pg }, sealer);
    assert.equal((await again.append(say("gone", "2026-12-06T09:04:00Z"))).kept, false);
    forgotten.add("kept");
    assert.equal((await again.append(say("kept", "2026-12-06T09:05:00Z"))).kept, false);
    assert.equal((await again.append(say("kept", "2026-12-06T09:06:00Z"))).kept, false);
    assert.deepEqual((await again.runs()).items.map((r) => r.run), ["kept"]);
    await again.close();
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("forgetting a run in clear scrubs the database: what it said is in none of its files", async () => {
  const dir = mkdtempSync(join(tmpdir(), "exchange-"));
  try {
    const pg = join(dir, "postgres");
    const log = await ExchangeStore.open({ dir: pg });
    await log.append(beginAs("gone", "2026-12-06T09:00:00Z", "acc_pat"));
    await log.append(act("gone", "2026-12-06T09:01:00Z", "Settlement owed to Pat Client"));
    await log.append(beginAs("kept", "2026-12-06T09:00:00Z", "acc_pat"));
    await log.forget("gone");
    await log.close();
    const files = (readdirSync(pg, { recursive: true }) as string[]).filter((f) => statSync(join(pg, f)).isFile());
    assert.deepEqual(files.filter((f) => readFileSync(join(pg, f)).includes("Settlement owed")), []);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("exchange.forget at rest: on a person's word, their own run only; the vault tombstones the run's key and what it sealed reads as its digest", async () => {
  const rt = new Runtime();
  const probe: Plugin = { id: "probe", inject: ["exchange.append", "exchange.read", "action.invoke", "vault.seal", "vault.forgotten"], apply() {} };
  const modules: Record<string, Plugin> = { vault: vault as Plugin, graph: graph as Plugin, types, work, action, exchange: exchangeAtRest as Plugin, probe };
  const loader = unloadAfter(new Loader(rt, { base: BASE, import: async (url) => ({ default: modules[url.slice(BASE.length, -3)]! }) }));
  try {
    await loader.apply([
      { id: "vault", plugin: "vault.ts" },
      { id: "graph", plugin: "graph.ts" },
      { id: "types", plugin: "types.ts" },
      { id: "work", plugin: "work.ts" },
      { id: "action", plugin: "action.ts" },
      { id: "exchange", plugin: "exchange.ts" },
      { id: "probe", plugin: "probe.ts" },
    ]);
    await rt.settle();
    const waiting = loader.status().filter((s) => s.state !== "active");
    assert.deepEqual(waiting, []);
    const ctx = loader.fiber("probe")!.ctx;
    const append = ctx.get<ExchangeAppend>("exchange.append");
    await append.append(beginAs("pat-1", "2026-12-06T09:00:00Z", "acc_pat"));
    await append.append(act("pat-1", "2026-12-06T09:01:00Z", "pat's tool output"));
    await append.append(beginAs("sam-1", "2026-12-06T09:00:00Z", "acc_sam"));
    // The row's content is sealed with the run's key.
    const read = ctx.get<ExchangeRead>("exchange.read");
    assert.equal(((await read.events("pat-1")).items[1]!.act as { output: string }).output, "pat's tool output");

    const as = (id: string, of: "human" | "agent" = "human") =>
      ctx.intercept({ actor: { id, kind: of === "human" ? "person" : "agent" } }).get<ActionInvoke>("action.invoke");
    const forget = (id: string, run: string, of: "human" | "agent" = "human") =>
      as(id, of).invoke({ action: FORGET_RUN, input: { run }, authority: { of, basis: "they chose Forget" }, reason: "forget a run" });
    const refused = async (p: Promise<Outcome>) => {
      const o = await p;
      return o.ok ? "ok" : o.refused.code;
    };
    assert.equal(await refused(forget("agent:x", "pat-1", "agent")), "exchange.authority");
    assert.equal(await refused(forget("person:acc_sam", "pat-1")), "exchange.not_yours");
    assert.equal(await refused(forget("person:acc_pat", "nope")), "exchange.unknown");
    const out = await forget("person:acc_pat", "pat-1");
    assert.ok(out.ok);
    assert.deepEqual(out.ok && out.output, { forgotten: "pat-1" });
    // Its key is gone for good, and its rows are out of the record.
    assert.deepEqual(await ctx.get<VaultForgotten>("vault.forgotten").has([runKeyId("pat-1")]), [runKeyId("pat-1")]);
    assert.deepEqual((await read.runs()).items.map((r) => r.run), ["sam-1"]);
    assert.deepEqual((await read.events("pat-1")).items, []);
  } finally {
    await loader.apply([]);
  }
});
