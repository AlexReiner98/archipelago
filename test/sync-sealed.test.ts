/**
 * Sync between two maps at rest (spec/vault.md, "Sync and export"): each
 * sends its log opened and the other seals what it takes with its own
 * keys; a forgotten value reaches the other as its digest and writes
 * nothing; a forget reaching the other runs history.forget there, and wins
 * over the other's changes to the item, whatever their time.
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { ActionInvoke } from "../spec/action.ts";
import type { Fact } from "../spec/changeset.ts";
import type { Actor, Json } from "../spec/common.ts";
import { META } from "../spec/common.ts";
import type { GraphRead } from "../spec/graph.ts";
import { FORGET, isDigest, isSealed } from "../spec/vault.ts";
import { Runtime, type Context, type Plugin } from "../runtime/core.ts";
import { Loader } from "../runtime/loader.ts";
import action from "../plugins/action/index.ts";
import graphAtRest from "../plugins/graph/at-rest.ts";
import historyAtRest from "../plugins/history/at-rest.ts";
import interchange from "../plugins/interchange/index.ts";
import schemaAtRest from "../plugins/schema/at-rest.ts";
import syncAtRest from "../plugins/sync/at-rest.ts";
import { syncMaps, type End } from "../plugins/sync/run.ts";
import types from "../plugins/types/index.ts";
import vault from "../plugins/vault/index.ts";
import work from "../plugins/work/index.ts";

const BASE = "mem:/plugins/";
const OWNER: Actor = { id: "person:owner", kind: "person" };
const SECRET = "Settlement owed to Pat Client";
const tick = () => new Promise((r) => setTimeout(r, 3));

/** A map at rest in its own folder, with its own keys: an End onto it, and helpers to change it as a person. */
async function map(home: string, name: string) {
  const data = join(home, name, "data");
  const keys = join(home, name, "keys");
  const root = randomBytes(32).toString("hex");
  const rt = new Runtime();
  const errors: unknown[] = [];
  rt.onError = (_f, e) => errors.push(e);
  let probe!: Context;
  const p: Plugin = { id: "probe", inject: ["graph.read", "action.invoke"], apply(ctx) { probe = ctx; } };
  const modules: Record<string, Plugin> = {
    "vault.ts": vault,
    "graph.ts": graphAtRest,
    "types.ts": types,
    "work.ts": work,
    "action.ts": action,
    "history.ts": historyAtRest,
    "schema.ts": schemaAtRest,
    "interchange.ts": interchange,
    "sync.ts": syncAtRest,
    "probe.ts": p,
  };
  const loader = new Loader(rt, { base: BASE, import: async (url) => ({ default: modules[url.slice(BASE.length)] }) });
  await loader.apply([
    { id: "vault", plugin: "vault.ts", config: { data, keys, root } },
    { id: "graph", plugin: "graph.ts", config: { store: { dir: join(data, "postgres") } } },
    { id: "types", plugin: "types.ts" },
    { id: "work", plugin: "work.ts" },
    { id: "action", plugin: "action.ts" },
    { id: "history", plugin: "history.ts", config: { store: { dir: join(data, "postgres") } } },
    { id: "schema", plugin: "schema.ts", config: { store: { dir: join(data, "postgres") } } },
    { id: "interchange", plugin: "interchange.ts" },
    { id: "sync", plugin: "sync.ts", config: { name, store: { dir: join(data, "postgres") } } },
    { id: "probe", plugin: "probe.ts" },
  ]);
  await rt.settle();
  assert.deepEqual(errors, []);
  const as = (who: Actor) => probe.intercept({ [META.actor]: who });
  const end: End = {
    async call<T>(key: string, method: string, args: unknown[], who?: Actor): Promise<T> {
      const cap = as(who ?? OWNER).get<Record<string, (...a: unknown[]) => unknown>>(key);
      return (await cap[method]!(...args)) as T;
    },
  };
  const read = probe.get<GraphRead>("graph.read");
  const invoke = (a: string, input: Json, reason = `${name}: ${a}`) =>
    as(OWNER).get<ActionInvoke>("action.invoke").invoke({ action: a, input, authority: { of: "human", basis: "said on the page" }, reason });
  const write = async (facts: Fact[], reason?: string) => {
    const r = await invoke("interchange.import", { facts: facts as unknown as Json }, reason);
    assert.ok(r.ok, JSON.stringify(r));
    await tick();
  };
  const fields = async (id: string) => {
    const [it] = await read.get([id]);
    return it ? ({ type: it.type, ...it.fields } as Record<string, Json>) : null;
  };
  const set = async (id: string, field: string, value: Json) => {
    const cur = (await fields(id))?.[field];
    await write([...(cur !== undefined ? ([["-", id, field, cur]] as Fact[]) : []), ["+", id, field, value]]);
  };
  /** The journal's own rows: what is stored, sealed or digested. */
  const stored = async () => {
    const r = await invoke("history.since", { limit: 100 });
    assert.ok(r.ok);
    return r.output as unknown as { items: { id: string; header: { action: string; reason: Json; actor: Actor }; facts: Fact[] }[] };
  };
  const verify = async () => {
    const r = await invoke("history.verify", {});
    assert.ok(r.ok, JSON.stringify(r));
    return r.output as { differ: number; examples: Json };
  };
  return { data, end, read, invoke, write, fields, set, stored, verify, errors, stop: () => loader.apply([]) };
}

const make = (id: string, title: string, note?: string): Fact[] => [["+", id, "type", "work"], ["+", id, "title", title], ["+", id, "status", "todo"], ...(note ? ([["+", id, "note", note]] as Fact[]) : [])];

/** No file of a map's folder holds `needle` in clear. */
const inClear = (data: string, needle: string) =>
  (readdirSync(data, { recursive: true }) as string[]).filter((f) => statSync(join(data, f)).isFile() && readFileSync(join(data, f)).includes(needle));

test("sync between two maps at rest: each takes the other's changes opened, and seals them with its own keys", async () => {
  const home = mkdtempSync(join(tmpdir(), "sync-sealed-"));
  try {
    const a = await map(home, "local"), b = await map(home, "hosted");
    await a.write(make("x", SECRET, "a note made on local"));
    await b.write(make("y", "Made on hosted"));
    const r = await syncMaps(a.end, b.end);
    assert.deepEqual([r.a.sent, r.b.sent, r.refused.length], [1, 1, 0], JSON.stringify(r.refused));
    assert.equal((await b.fields("x"))?.title, SECRET);
    assert.equal((await a.fields("y"))?.title, "Made on hosted");

    // After the join: a change goes over, and the taker's journal holds it sealed under its own key.
    await a.set("x", "title", `${SECRET}, revised`);
    await b.set("y", "status", "doing");
    const r2 = await syncMaps(a.end, b.end);
    assert.deepEqual([r2.refused.length, r2.conflicts.length], [0, 0]);
    assert.equal((await b.fields("x"))?.title, `${SECRET}, revised`);
    assert.equal((await a.fields("y"))?.status, "doing");
    for (const m of [a, b]) assert.equal((await m.verify()).differ, 0);

    // Each journal seals with its own keys: the same value, sealed on each, is two ciphertexts.
    const page = await b.invoke("history.since", { limit: 100 });
    assert.ok(page.ok && JSON.stringify(page.output).includes(`${SECRET}, revised`), "the log is read opened");
    assert.deepEqual([...inClear(a.data, SECRET), ...inClear(b.data, SECRET)], [], "no file holds the content in clear");
    // The keys never travelled: each map's vault has its own map id.
    const ids = [a.data, b.data].map((d) => JSON.parse(readFileSync(join(d, "vault.json"), "utf8")).map as string);
    assert.notEqual(ids[0], ids[1]);
    assert.deepEqual([...a.errors, ...b.errors], []);
    await a.stop();
    await b.stop();
  } finally {
    rmSync(home, { recursive: true, force: true, maxRetries: 3 });
  }
});

test("a forget syncs: the other map forgets the item, the forget wins over its later change, and a digest writes nothing", async () => {
  const home = mkdtempSync(join(tmpdir(), "sync-forget-"));
  try {
    const a = await map(home, "local"), b = await map(home, "hosted");
    await a.write(make("x", SECRET, "the drawer"));
    await a.write(make("k", "Kept on both"));
    await syncMaps(a.end, b.end);
    assert.equal((await b.fields("x"))?.title, SECRET);

    // On local, the item is changed and then forgotten; on hosted, a person changes it after the forget.
    await a.set("x", "status", "doing");
    // A link made since, its note forgotten with the item: it reaches hosted with its ends, not the note.
    await a.write([["+", "l1", "type", "relates"], ["+", "l1", "from", "k"], ["+", "l1", "to", "x"], ["+", "l1", "note", `tied to ${SECRET}`]]);
    const f = await a.invoke(FORGET, { item: "x" }, "Pat asked us to forget it");
    assert.ok(f.ok, JSON.stringify(f));
    await tick();
    await b.set("x", "title", "Hosted's later title");
    await b.set("k", "status", "done");
    // Local's log now holds digests where x's values were.
    const since = await a.stored();
    assert.ok(since.items.some((c) => c.facts.some(([, id, , v]) => id === "x" && isDigest(v))));

    const dry = await syncMaps(a.end, b.end, { dry: true });
    assert.deepEqual(dry.forgotten, [{ to: "b", item: "x", ok: true }]);
    assert.equal((await b.fields("x"))?.title, "Hosted's later title", "dry writes nothing");

    const r = await syncMaps(a.end, b.end);
    assert.deepEqual(r.forgotten, [{ to: "b", item: "x", ok: true }]);
    assert.deepEqual(r.refused, []);
    // Forgotten on hosted, its later title gone too: the forget wins, whatever the time.
    const xb = await b.fields("x");
    assert.equal(xb?.forgotten, true);
    assert.equal(xb?.title, undefined);
    assert.equal(xb?.note, undefined);
    // Hosted's change to x didn't reach local, and its other change did.
    const xa = await a.fields("x");
    assert.deepEqual([xa?.forgotten, xa?.title], [true, undefined]);
    assert.equal((await a.fields("k"))?.status, "done");
    const lb = await b.fields("l1");
    assert.deepEqual([lb?.from, lb?.to, lb?.note], ["k", "x", undefined]);

    // The forget on hosted ran there, on local's set's authority, as the sync from local.
    const forget = (await b.stored()).items.find((c) => c.header.action === FORGET)!;
    assert.match(forget.header.actor.id, /^agent:sync\//);
    assert.equal(forget.header.reason, "From local: Pat asked us to forget it");
    // No digest was written as a value on hosted: what it holds of x is its own, digested by its own forget.
    for (const c of (await b.stored()).items) {
      for (const [, id, field, v] of c.facts) if (field !== "forgotten" && id !== "x") assert.ok(!isDigest(v), `${c.id} carries a digest for ${id}.${field}`);
    }
    for (const m of [a, b]) assert.equal((await m.verify()).differ, 0, JSON.stringify(await m.verify()));
    assert.deepEqual([...inClear(a.data, SECRET), ...inClear(b.data, SECRET)], []);

    // Synced again: nothing goes back and forth, nothing is refused, and nothing writes to x.
    const again = await syncMaps(a.end, b.end);
    assert.deepEqual([again.refused, again.forgotten ?? []], [[], []]);
    await b.write([["+", "z", "type", "work"], ["+", "z", "title", "After the forget"]]);
    const third = await syncMaps(a.end, b.end);
    assert.deepEqual(third.refused, []);
    assert.equal((await a.fields("z"))?.title, "After the forget");
    assert.deepEqual([...a.errors, ...b.errors], []);
    await a.stop();
    await b.stop();
  } finally {
    rmSync(home, { recursive: true, force: true, maxRetries: 3 });
  }
});

test("a forget before the first sync: the join copies nothing of the item, and forgets the one the other map has", async () => {
  const home = mkdtempSync(join(tmpdir(), "sync-forget-join-"));
  try {
    const a = await map(home, "local"), b = await map(home, "hosted");
    // Both have x (the same id, as a copy of one map would); local forgets it before they ever sync.
    await a.write(make("x", SECRET));
    await b.write(make("x", SECRET, "hosted's note"));
    await a.write(make("w", "Only on local, forgotten"));
    assert.ok((await a.invoke(FORGET, { item: "x" }, "forget it")).ok);
    assert.ok((await a.invoke(FORGET, { item: "w" }, "and this")).ok);
    const r = await syncMaps(a.end, b.end);
    assert.deepEqual(r.refused, []);
    assert.deepEqual(r.forgotten, [{ to: "b", item: "x", ok: true }]);
    const xb = await b.fields("x");
    assert.deepEqual([xb?.forgotten, xb?.title, xb?.note], [true, undefined, undefined]);
    // A forgotten item local alone had is not copied as a husk.
    assert.equal(await b.fields("w"), null);
    for (const m of [a, b]) assert.equal((await m.verify()).differ, 0);
    // Values sealed on hosted are its own: sealed, never a digest from local.
    const j = (await b.stored()).items.flatMap((c) => c.facts).filter(([, id]) => id !== "x");
    assert.ok(j.every(([, , , v]) => !isDigest(v)));
    void isSealed;
    await a.stop();
    await b.stop();
  } finally {
    rmSync(home, { recursive: true, force: true, maxRetries: 3 });
  }
});
