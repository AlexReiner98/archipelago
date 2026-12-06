/**
 * The exchange plugin's record (Log): runs come last active first, and a
 * run's end counts only after its last begin. Events in, runs out.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import exchange, { FileLog, FORGET_RUN, KEEP_DAYS, Log, personOf, runKeyId, type RunSealer } from "../plugins/exchange/index.ts";
import exchangeAtRest from "../plugins/exchange/at-rest.ts";
import vault from "../plugins/vault/index.ts";
import { recordCodec } from "../plugins/vault/records.ts";
import action from "../plugins/action/index.ts";
import graph from "../plugins/graph/index.ts";
import types from "../plugins/types/index.ts";
import work from "../plugins/work/index.ts";
import type { ActionInvoke, Outcome } from "../spec/action.ts";
import type { Json } from "../spec/common.ts";
import type { Sealed, VaultForgotten, VaultSeal, VaultStore } from "../spec/vault.ts";
import type { ExchangeAppend, ExchangeEvent, ExchangePerson, ExchangeRead } from "../spec/exchange.ts";
import { Runtime, type Plugin } from "../runtime/core.ts";
import { Loader } from "../runtime/loader.ts";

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

test("runs come by their last event: a long run acting now is before one that began later and stopped", () => {
  const log = new Log();
  log.add(begin("long", "2026-11-18T09:00:00Z"));
  log.add(begin("short", "2026-11-21T09:00:00Z"));
  log.add(end("short", "2026-11-21T09:05:00Z"));
  assert.deepEqual([...log.order], ["long", "short"]);
  log.add(say("long", "2026-11-21T10:00:00Z"));
  assert.deepEqual([...log.order], ["short", "long"]);
});

test("a run that begins again after its end is open again", () => {
  const log = new Log();
  log.add(begin("r", "2026-11-21T09:00:00Z", "First"));
  log.add(end("r", "2026-11-21T09:10:00Z"));
  assert.equal(log.info("r")?.ended, "2026-11-21T09:10:00Z");
  log.add(begin("r", "2026-11-21T11:00:00Z", "Again"));
  const info = log.info("r");
  assert.equal(info?.ended, undefined);
  assert.equal(info?.started, "2026-11-21T09:00:00Z");
  assert.equal(info?.title, "Again");
  log.add(end("r", "2026-11-21T12:00:00Z"));
  assert.equal(log.info("r")?.ended, "2026-11-21T12:00:00Z");
});

test("a run says when it was last heard from: its latest event's time", () => {
  const log = new Log();
  log.add(begin("r", "2026-11-21T09:00:00Z", "First"));
  assert.equal(log.info("r")?.last, "2026-11-21T09:00:00Z");
  log.add(say("r", "2026-11-21T09:20:00Z"));
  assert.equal(log.info("r")?.last, "2026-11-21T09:20:00Z");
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

/** The plugin over a journal file, as a fresh start reads it. */
async function pluginOver(journal: string) {
  const rt = new Runtime();
  const probe: Plugin = { id: "probe", inject: ["exchange.append", "exchange.read"], apply() {} };
  const modules: Record<string, Plugin> = { "exchange.ts": exchange, "probe.ts": probe };
  const loader = new Loader(rt, { base: BASE, import: async (url) => ({ default: modules[url.slice(BASE.length)]! }) });
  await loader.apply([
    { id: "exchange", plugin: "exchange.ts", config: { journal } },
    { id: "probe", plugin: "probe.ts" },
  ]);
  const ctx = loader.fiber("probe")!.ctx;
  return { append: ctx.get<ExchangeAppend>("exchange.append"), read: ctx.get<ExchangeRead>("exchange.read") };
}

test("with a journal, an act's body stays in the file and a page reads it back whole, before and after a restart", async () => {
  const dir = mkdtempSync(join(tmpdir(), "exchange-"));
  try {
    const file = join(dir, "exchange.jsonl");
    const first = await pluginOver(file);
    await first.append.append(begin("r", "2026-11-24T09:00:00Z", "R"));
    await first.append.append(act("r", "2026-11-24T09:01:00Z", "ü".repeat(70_000)));
    await first.append.append(say("r", "2026-11-24T09:02:00Z"));
    await first.append.append(act("r", "2026-11-24T09:03:00Z", "second"));
    const before = (await first.read.events("r")).items;
    assert.equal((before[1]!.act as { output: string }).output.length, 70_000);
    assert.equal((before[3]!.act as { output: string }).output, "second");
    const again = await pluginOver(file);
    const after = (await again.read.events("r")).items;
    assert.deepEqual(after, before);
    assert.equal((await again.read.events("r", { after: "3", limit: 1 })).items[0]!.act !== undefined, true);
    // What memory keeps of the record is where each event's line is: numbers, never an event.
    const held = new FileLog(file);
    await held.load();
    assert.equal(held.count, 4);
    assert.deepEqual(held.runs.get("r"), [0, 1, 2, 3]);
    assert.deepEqual(held.info("r")?.title, "R");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("with a journal, reads come back from the file: by node newest first, a run's summary from its begins, and lines from before ids were written", async () => {
  const dir = mkdtempSync(join(tmpdir(), "exchange-"));
  try {
    const file = join(dir, "exchange.jsonl");
    // A line written before events carried an id and a seq.
    writeFileSync(file, JSON.stringify({ run: "old", time: "2026-11-20T09:00:00Z", direction: "to_agent", kind: "say", node: "words/a", text: "First" }) + String.fromCharCode(10));
    const p = await pluginOver(file);
    await p.append.append(begin("r", "2026-11-24T09:00:00Z", "R"));
    await p.append.append(say("r", "2026-11-24T09:01:00Z"));
    await p.append.append(end("r", "2026-11-24T09:02:00Z"));
    const said = (await p.read.said("words/a")).items;
    assert.deepEqual(said.map((e) => [e.run, e.id, e.seq]), [["r", "r:2", 2], ["old", "old:1", 1]]);
    const again = await pluginOver(file);
    const runs = (await again.read.runs()).items;
    assert.deepEqual(runs.map((r) => [r.run, r.title, r.ended, r.last]), [["r", "R", "2026-11-24T09:02:00Z", "2026-11-24T09:02:00Z"]]);
    assert.deepEqual((await again.read.events("old")).items.map((e) => e.text), ["First"]);
  } finally {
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

/** The plugin with a probe that injects exchange.person; over a journal when one is given. */
async function personal(journal?: string) {
  const rt = new Runtime();
  const probe: Plugin = { id: "probe", inject: ["exchange.append", "exchange.read", "exchange.person"], apply() {} };
  const modules: Record<string, Plugin> = { "exchange.ts": exchange, "probe.ts": probe };
  const loader = new Loader(rt, { base: BASE, import: async (url) => ({ default: modules[url.slice(BASE.length)]! }) });
  await loader.apply([
    { id: "exchange", plugin: "exchange.ts", ...(journal ? { config: { journal } } : {}) },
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

for (const where of ["in memory", "with a journal"]) {
  test(`exchange.person gives one person's runs only, ${where}: never a colleague's or a run with no person`, async () => {
    const dir = mkdtempSync(join(tmpdir(), "exchange-"));
    const p = await personal(where === "with a journal" ? join(dir, "exchange.jsonl") : undefined);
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
      rmSync(dir, { recursive: true, force: true });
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

test("a run is kept for keepDays after its last event, then dropped whole, in memory", async () => {
  const log = new Log();
  log.add(begin("old", "2026-01-01T09:00:00Z"));
  log.add(say("old", "2026-01-02T09:00:00Z"));
  log.add(begin("recent", "2026-01-01T09:00:00Z"));
  log.add(say("recent", "2026-03-01T09:00:00Z"));
  // Before 1 Feb: only the run last heard from in January goes, its node events with it.
  assert.deepEqual(await log.prune(Date.parse("2026-02-01T00:00:00Z")), ["old"]);
  assert.deepEqual([...log.order], ["recent"]);
  assert.equal(log.info("old"), undefined);
  assert.deepEqual((await log.said("words/a")).items.map((e) => e.run), ["recent"]);
  assert.deepEqual(await log.prune(Date.parse("2026-02-01T00:00:00Z")), []);
});

test("with a journal, a prune writes the file again without the old runs, and what is queued meanwhile lands after", async () => {
  const dir = mkdtempSync(join(tmpdir(), "exchange-"));
  try {
    const file = join(dir, "exchange.jsonl");
    const log = new FileLog(file);
    await log.load();
    log.append(begin("old", "2026-01-01T09:00:00Z", "Old"));
    log.append(act("old", "2026-01-01T09:01:00Z", "old output"));
    log.append(begin("kept", "2026-01-01T09:00:00Z", "Kept"));
    log.append(say("old", "2026-01-02T09:00:00Z"));
    log.append(say("kept", "2026-03-01T09:00:00Z"));
    const pruned = log.prune(Date.parse("2026-02-01T00:00:00Z"));
    // Queued after the prune: indexed now, past the end, and written once it is done.
    const late = log.append(act("kept", "2026-03-02T09:00:00Z", "late"));
    assert.deepEqual(await pruned, ["old"]);
    await late.done;
    assert.equal(log.info("old"), undefined);
    assert.deepEqual((await log.events("old")).items, []);
    assert.deepEqual((await log.events("kept")).items.map((e) => [e.seq, e.kind]), [[1, "begin"], [2, "say"], [3, "act"]]);
    assert.equal(((await log.events("kept")).items[2]!.act as { output: string }).output, "late");
    assert.deepEqual((await log.said("words/a")).items.map((e) => e.run), ["kept"]);
    assert.ok(!readFileSync(file, "utf8").includes("old output"));
    // The file and its index agree, after a restart and after more is appended.
    const again = new FileLog(file);
    await again.load();
    assert.equal(again.count, 3);
    assert.deepEqual((await again.events("kept")).items, (await log.events("kept")).items);
    await log.append(say("kept", "2026-03-03T09:00:00Z")).done;
    assert.deepEqual((await log.events("kept")).items.map((e) => e.seq), [1, 2, 3, 4]);
    const third = new FileLog(file);
    await third.load();
    assert.deepEqual((await third.events("kept")).items, (await log.events("kept")).items);
    // A run heard from since a prune was queued is no longer old when its turn comes.
    const second = log.prune(Date.parse("2026-03-10T00:00:00Z"));
    log.append(say("kept", "2026-03-11T09:00:00Z"));
    assert.deepEqual(await second, []);
    assert.equal((await log.events("kept")).items.length, 5);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the plugin drops runs older than keepDays when it loads, 90 days by default, and keeps every run with 0", async () => {
  const dir = mkdtempSync(join(tmpdir(), "exchange-"));
  try {
    const file = join(dir, "exchange.jsonl");
    const at = (daysAgo: number) => new Date(Date.now() - daysAgo * DAY).toISOString();
    const write = async () => {
      rmSync(file, { force: true });
      const log = new FileLog(file);
      for (const [run, ago] of [["a-year-ago", 365], ["last-month", 30], ["last-week", 7]] as const) {
        await log.append(begin(run, at(ago))).done;
        await log.append(say(run, at(ago))).done;
      }
    };
    const runsWith = async (config: Record<string, unknown>) => {
      const rt = new Runtime();
      const probe: Plugin = { id: "probe", inject: ["exchange.read"], apply() {} };
      const modules: Record<string, Plugin> = { "exchange.ts": exchange, "probe.ts": probe };
      const loader = new Loader(rt, { base: BASE, import: async (url) => ({ default: modules[url.slice(BASE.length)]! }) });
      await loader.apply([
        { id: "exchange", plugin: "exchange.ts", config: { journal: file, ...config } },
        { id: "probe", plugin: "probe.ts" },
      ]);
      const runs = (await loader.fiber("probe")!.ctx.get<ExchangeRead>("exchange.read").runs()).items.map((r) => r.run);
      await loader.apply([]);
      return runs;
    };
    assert.equal(KEEP_DAYS, 90);
    await write();
    assert.deepEqual(await runsWith({}), ["last-week", "last-month"]);
    await write();
    assert.deepEqual(await runsWith({ keepDays: 14 }), ["last-week"]);
    await write();
    assert.deepEqual(await runsWith({ keepDays: 0 }), ["last-week", "last-month", "a-year-ago"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** A RunSealer in memory: a run's key is a flag, its content kept beside the line by a token; forgetting drops them all. */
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

test("with a sealer, an event's content is sealed with its run's key: read back opened, its run's title from a sealed begin after a restart", async () => {
  const dir = mkdtempSync(join(tmpdir(), "exchange-"));
  try {
    const file = join(dir, "exchange.jsonl");
    const { sealer } = fakeSealer();
    const log = new FileLog(file, undefined, sealer);
    await log.load();
    await log.append(beginAs("r", "2026-12-06T09:00:00Z", "acc_pat")).done;
    await log.append(act("r", "2026-12-06T09:01:00Z", "the tool's secret output")).done;
    await log.append(say("r", "2026-12-06T09:02:00Z")).done;
    const text = readFileSync(file, "utf8");
    // What was said and done is not in the line; what routes it is.
    assert.ok(!text.includes("secret") && !text.includes("acc_pat"));
    assert.ok(text.includes('"node":"words/a"') && text.includes('"kind":"act"'));
    const events = (await log.events("r")).items;
    assert.equal((events[1]!.act as { output: string }).output, "the tool's secret output");
    assert.equal(events[2]!.text, "x");
    const again = new FileLog(file, undefined, sealer);
    await again.load();
    assert.equal(again.info("r")?.title, "r");
    assert.equal(personOf(again.info("r")), "acc_pat");
    assert.deepEqual((await again.events("r")).items, events);
    // A file with sealed events and no way to open them says so.
    await assert.rejects(new FileLog(file).load(), /no vault/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("forgetting a run destroys its key and takes its lines out; a copy made before can't open it, and what it sends after isn't kept", async () => {
  const dir = mkdtempSync(join(tmpdir(), "exchange-"));
  try {
    const file = join(dir, "exchange.jsonl");
    const { sealer, forgotten } = fakeSealer();
    const log = new FileLog(file, undefined, sealer);
    await log.load();
    await log.append(beginAs("gone", "2026-12-06T09:00:00Z", "acc_pat")).done;
    await log.append(act("gone", "2026-12-06T09:01:00Z", "forget me")).done;
    await log.append(beginAs("kept", "2026-12-06T09:00:00Z", "acc_pat")).done;
    await log.append(say("kept", "2026-12-06T09:02:00Z")).done;
    const backup = join(dir, "backup.jsonl");
    writeFileSync(backup, readFileSync(file));
    await log.forget("gone");
    assert.ok(forgotten.has("gone"));
    assert.deepEqual([...log.order], ["kept"]);
    assert.equal(log.info("gone"), undefined);
    assert.deepEqual((await log.events("gone")).items, []);
    assert.equal(log.count, 2);
    assert.equal(readFileSync(file, "utf8").split("\n").filter(Boolean).length, 2);
    // Anything more it sends is not kept.
    assert.equal(await log.append(say("gone", "2026-12-06T09:03:00Z")).done, false);
    assert.deepEqual((await log.events("gone")).items, []);
    // The copy keeps its lines, and none of what they said opens.
    const old = new FileLog(backup, undefined, sealer);
    await old.load();
    assert.equal(old.info("gone")?.title, undefined);
    const lost = (await old.events("gone")).items;
    assert.equal(lost.length, 2);
    assert.ok(lost.every((e) => e.act === undefined && e.detail === undefined));
    assert.equal((await old.events("kept")).items[1]!.text, "x");
    // After a restart the vault still refuses the run's key: its events still aren't kept.
    const again = new FileLog(file, undefined, sealer);
    await again.load();
    assert.equal(await again.append(say("gone", "2026-12-06T09:04:00Z")).done, false);
    assert.deepEqual([...again.order], ["kept"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("exchange.forget at rest: on a person's word, their own run only; the vault tombstones the run's key and what it sealed reads as its digest", async () => {
  const dir = mkdtempSync(join(tmpdir(), "exchange-"));
  const rt = new Runtime();
  const probe: Plugin = { id: "probe", inject: ["exchange.append", "exchange.read", "action.invoke", "vault.seal", "vault.forgotten"], apply() {} };
  const modules: Record<string, Plugin> = { vault: vault as Plugin, graph: graph as Plugin, types, work, action, exchange: exchangeAtRest as Plugin, probe };
  const loader = new Loader(rt, { base: BASE, import: async (url) => ({ default: modules[url.slice(BASE.length, -3)]! }) });
  const file = join(dir, "exchange.jsonl");
  try {
    await loader.apply([
      { id: "vault", plugin: "vault.ts" },
      { id: "graph", plugin: "graph.ts" },
      { id: "types", plugin: "types.ts" },
      { id: "work", plugin: "work.ts" },
      { id: "action", plugin: "action.ts" },
      { id: "exchange", plugin: "exchange.ts", config: { journal: file } },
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
    // The line's content is sealed with the run's key, inside the store's own sealing.
    const key = await loader.fiber("exchange")!.ctx.get<VaultStore>("vault.store").key("exchange.jsonl");
    const codec = recordCodec(key.key, "exchange.jsonl", file);
    const lines = readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(codec.decode(l)) as { run: string; $s?: Sealed; act?: unknown });
    const sealed = lines[1]!;
    assert.ok(sealed.$s && sealed.act === undefined);
    const seal = ctx.get<VaultSeal>("vault.seal");
    const place = { id: runKeyId("pat-1"), field: "exchange.event", value: sealed.$s! };
    assert.ok("value" in (await seal.open([place]))[0]!);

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
    // Its key is gone for good, what it sealed reads as its digest, and its lines are out of the journal.
    assert.deepEqual(await ctx.get<VaultForgotten>("vault.forgotten").has([runKeyId("pat-1")]), [runKeyId("pat-1")]);
    assert.ok("digest" in (await seal.open([place]))[0]!);
    assert.deepEqual((await ctx.get<ExchangeRead>("exchange.read").runs()).items.map((r) => r.run), ["sam-1"]);
    assert.equal(readFileSync(file, "utf8").split("\n").filter(Boolean).length, 1);
  } finally {
    await loader.apply([]);
    rmSync(dir, { recursive: true, force: true });
  }
});
