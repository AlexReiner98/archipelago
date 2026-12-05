/**
 * The exchange plugin's record (ExchangeStore, in the map's database): runs
 * come last active first, a run's end counts only after its last begin, the
 * record outlives a restart, and an old journal file moves in. Events in,
 * runs out.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import exchange, { ExchangeStore } from "../plugins/exchange/index.ts";
import { importJournal } from "../plugins/exchange/journal.ts";
import type { ExchangeAppend, ExchangeEvent, ExchangeRead, ExchangeWatch } from "../spec/exchange.ts";
import { Runtime, type Plugin } from "../runtime/core.ts";
import { Loader } from "../runtime/loader.ts";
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
    assert.deepEqual(both.map((e) => e.seq).sort(), [2, 3, 4]);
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
  const loader = new Loader(rt, { base: BASE, import: async (url) => ({ default: modules[url.slice(BASE.length)]! }) });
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
  const loader = new Loader(rt, { base: BASE, import: async (url) => ({ default: modules[url.slice(BASE.length)]! }) });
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
  const loader = new Loader(rt, { base: BASE, import: async () => ({ default: exchange }) });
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
