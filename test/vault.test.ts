import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { ActionContext, ActionInvoke, ActionRegister, Outcome } from "../spec/action.ts";
import type { Fact } from "../spec/changeset.ts";
import type { Json, Page } from "../spec/common.ts";
import type { ExchangeAppend, ExchangeRead } from "../spec/exchange.ts";
import type { GraphRead } from "../spec/graph.ts";
import type { VaultForget, VaultSeal, VaultStore } from "../spec/vault.ts";
import { aad, isDigest, isSealed, SQUEEZE_FROM } from "../spec/vault.ts";
import { Runtime, type Plugin } from "../runtime/core.ts";
import { Loader, type Entry as TreeEntry } from "../runtime/loader.ts";
import { inClear, openStore } from "../runtime/sqlite.ts";
import action from "../plugins/action/index.ts";
import exchangeAtRest from "../plugins/exchange/at-rest.ts";
import graphAtRest from "../plugins/graph/at-rest.ts";
import historyAtRest from "../plugins/history/at-rest.ts";
import { Journal, SEALED_LAYOUT, type Entry } from "../plugins/history/journal.ts";
import schemaAtRest from "../plugins/schema/at-rest.ts";
import syncAtRest from "../plugins/sync/at-rest.ts";
import types from "../plugins/types/index.ts";
import vault, { Keys } from "../plugins/vault/index.ts";
import status from "../plugins/vault/status.ts";
import { digestOf, open, sameStored, seal, squeeze, storeKey, unsqueeze } from "../plugins/vault/crypto.ts";
import { openChain, outside, restoreRecovery, rootKey, underRootLock, writeRecovery } from "../plugins/vault/keys.ts";
import { lineOf, rowsOf, type Status } from "../plugins/vault/view.ts";
import { dbKey, openMap, type MapDb } from "../plugins/vault/db.ts";
import { folderState } from "../plugins/vault/pgfs.ts";
import work from "../plugins/work/index.ts";

const BASE = "mem:/plugins/";
const SECRET = "Quarterly fee for Pat Client";
const FIGURE = 9876543;
const LONG = `${"The long note, said again and again. ".repeat(12)}LONG-NOTE-END`;

/** A plugin that writes the facts it is given, appends to the exchange, and may ask the vault for what it shouldn't. */
const probe: Plugin = {
  id: "probe",
  inject: ["action.invoke", "action.register", "graph.read"],
  apply(ctx) {
    ctx.get<ActionRegister>("action.register").register({
      name: "probe.write",
      title: "Write facts",
      input: { type: "object", required: ["facts"] },
      async run(input: { facts: Fact[] }, call: ActionContext) {
        call.write(input.facts);
        return null;
      },
    });
  },
};

const tmp = () => mkdtempSync(join(tmpdir(), "vault-"));
/** Takes a test folder away; a store a failed test left open keeps it, and the failure is what is reported. */
const clean = (dir: string) => {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  } catch {}
};

async function setup(opts: { data?: string; keys?: string; root?: string; more?: boolean } = {}) {
  const rt = new Runtime();
  const errors: unknown[] = [];
  rt.onError = (_f, e) => errors.push(e);
  const modules: Record<string, Plugin> = {
    "vault.ts": vault,
    "vault-status.ts": status,
    "graph.ts": graphAtRest,
    "types.ts": types,
    "work.ts": work,
    "action.ts": action,
    "history.ts": historyAtRest,
    "schema.ts": schemaAtRest,
    "sync.ts": syncAtRest,
    "exchange.ts": exchangeAtRest,
    "probe.ts": probe,
  };
  const loader = new Loader(rt, { base: BASE, import: async (url) => ({ default: modules[url.slice(BASE.length)] }) });
  const d = opts.data;
  // The map's database, encrypted at rest with its key, as the vault gives it to runtime/store.ts in a server (store-change note, pg-vault).
  let db: MapDb | undefined;
  if (d) {
    const chain = openChain({ data: d, keys: opts.keys!, root: rootKey({ keys: opts.keys!, ...(opts.root ? { given: opts.root } : {}) }) });
    db = await openMap(join(d, "postgres"), dbKey(chain.dataKey, chain.map));
  }
  const tree: TreeEntry[] = [
    { id: "vault", plugin: "vault.ts", config: d ? { data: d, keys: opts.keys, root: opts.root } : {} },
    { id: "vault-status", plugin: "vault-status.ts" },
    { id: "graph", plugin: "graph.ts", config: db ? { store: await db.store("graph") } : {} },
    { id: "types", plugin: "types.ts" },
    { id: "work", plugin: "work.ts" },
    { id: "action", plugin: "action.ts" },
    { id: "history", plugin: "history.ts", config: db ? { store: await db.store("history") } : {} },
    ...(opts.more
      ? [
          { id: "schema", plugin: "schema.ts", config: db ? { store: await db.store("schema") } : {} },
          { id: "sync", plugin: "sync.ts", config: db ? { store: await db.store("sync") } : {} },
          { id: "exchange", plugin: "exchange.ts", config: db ? { store: await db.store("exchange") } : {} },
        ]
      : []),
    { id: "probe", plugin: "probe.ts" },
  ];
  await loader.apply(tree);
  await rt.settle();
  const states = loader.status().filter((s) => s.state !== "active");
  if (states.length) assert.fail(`not active: ${JSON.stringify(states)} ${errors.map(String).join("; ")}`);
  const ctx = loader.fiber("probe")!.ctx.intercept({ actor: { id: "agent:test", kind: "agent" }, run: "r1" });
  const invoke = ctx.get<ActionInvoke>("action.invoke");
  const read = ctx.get<GraphRead>("graph.read");
  const call = <O extends Json = Json>(name: string, input: Json, reason = "a test", basis = "the test's word"): Promise<Outcome<O>> =>
    invoke.invoke<O>({ action: name, input, authority: { of: "agent", basis }, reason });
  const write = (facts: Fact[], reason?: string) => call("probe.write", { facts } as unknown as Json, reason);
  const ok = async <O extends Json>(p: Promise<Outcome<O>>) => {
    const o = await p;
    if (!o.ok) assert.fail(`refused: ${o.refused.code} ${o.refused.message}`);
    return o;
  };
  /** A capability as the kernel's root reaches it, or as a plugin that injected it. */
  const cap = <T>(key: string, from?: string) => (from ? loader.fiber(from)!.ctx : rt.root).get<T>(key);
  const stop = async () => {
    await loader.apply([]);
    await db?.close();
  };
  return { loader, rt, errors, call, write, ok, read, cap, stop };
}

/** Every file in a folder, its bytes. */
function files(dir: string): { file: string; bytes: Buffer }[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => join(e.parentPath, e.name))
    .map((file) => ({ file, bytes: readFileSync(file) }));
}

/** The store key of a map kept in `data`, read the way the vault reads it. */
function keyFor(data: string, keys: string, root: string, store: string): string {
  const chain = openChain({ data, keys, root: rootKey({ keys, given: root }), create: false });
  return storeKey(chain.dataKey, chain.map, store).toString("hex");
}

test("crypto: a value seals and opens bound to its place; long values are deflated; a digest matches its sealed form", () => {
  const key = randomBytes(32);
  const s = seal(key, 1, aad("m1", "i_1", "title"), SECRET);
  assert.ok(isSealed(s));
  assert.equal(open(key, aad("m1", "i_1", "title"), s), SECRET);
  for (const moved of [aad("m1", "i_2", "title"), aad("m1", "i_1", "note"), aad("m2", "i_1", "title")]) assert.throws(() => open(key, moved, s));
  assert.throws(() => open(randomBytes(32), aad("m1", "i_1", "title"), s));
  // Long JSON is squeezed behind a zero byte; short JSON is itself.
  assert.equal(squeeze(LONG)[0], 0);
  assert.ok(squeeze(LONG).length < Buffer.byteLength(JSON.stringify(LONG)));
  assert.notEqual(squeeze("short")[0], 0);
  assert.ok(Buffer.byteLength(JSON.stringify(LONG)) >= SQUEEZE_FROM);
  assert.equal(unsqueeze(squeeze(LONG)), LONG);
  assert.deepEqual(unsqueeze(squeeze({ a: [1, null, "x"] })), { a: [1, null, "x"] });
  // Sealed twice, a value is two different forms; its digest is its own.
  const t = seal(key, 1, aad("m1", "i_1", "title"), SECRET);
  assert.notDeepEqual(s, t);
  const d = digestOf(s);
  assert.ok(isDigest(d) && /^[0-9a-f]{64}$/.test(d.$h));
  const j = (x: unknown) => x as Json;
  assert.ok(sameStored(j(s), j(d)) && sameStored(j(d), j(s)) && sameStored(j(s), j({ ...s })));
  assert.ok(!sameStored(t as unknown as Json, d as unknown as Json));
});

test("the store module: a store opens with its key only; a store in clear is refused with a key, and one encrypted without", () => {
  const dir = tmp();
  try {
    const key = randomBytes(32).toString("hex");
    const f = join(dir, "s.sqlite");
    const db = openStore(f, { key });
    db.exec("CREATE TABLE t (v TEXT)");
    db.prepare("INSERT INTO t VALUES (?)").run(SECRET);
    db.close();
    assert.equal(inClear(f), false);
    assert.ok(!readFileSync(f).includes(SECRET));
    assert.throws(() => openStore(f, { key: randomBytes(32).toString("hex") }), /doesn't open with the key/);
    assert.throws(() => openStore(f), /encrypted at rest/);
    const again = openStore(f, { key });
    assert.equal((again.prepare("SELECT v FROM t").get() as { v: string }).v, SECRET);
    again.close();
    const plain = join(dir, "p.sqlite");
    const p = openStore(plain);
    p.exec("CREATE TABLE t (v TEXT)");
    p.close();
    assert.equal(inClear(plain), true);
    assert.throws(() => openStore(plain, { key }), /kept in clear/);
  } finally {
    clean(dir);
  }
});

test("at rest: no store in the data folder holds content in clear, nor the root key; the journal seals content and leaves structure clear", async () => {
  const home = tmp();
  const data = join(home, "maps", "m");
  const keys = join(home, "keys");
  const root = randomBytes(32).toString("hex");
  try {
    const h = await setup({ data, keys, root, more: true });
    const made = await h.ok(h.write([["+", "w1", "type", "work"], ["+", "w1", "title", SECRET], ["+", "w1", "status", "todo"], ["+", "w1", "tokens_used", FIGURE], ["+", "w1", "note", LONG]], `Because of ${SECRET}`));
    await h.ok(h.write([["-", "w1", "title", SECRET], ["+", "w1", "title", `${SECRET}, revised`]]));
    // A set the schema doesn't take is held whole in its quarantine.
    await h.write([["+", "w2", "type", "work"], ["+", "w2", "title", `${SECRET} held`], ["+", "w2", "status", "nonsense"]]);
    await h.cap<ExchangeAppend>("exchange.append").append({ run: "r1", kind: "say", text: `${SECRET} said` } as never);
    const status = (await h.ok(h.call<Json>("vault-status.keys", {}))).output as unknown as Status;
    assert.equal(status.atRest, true);
    assert.equal(status.root, "given");
    // Every store is a schema of the map's database, opened with the database key: no store key is given for any.
    assert.deepEqual(status.stores, []);
    assert.equal(folderState(join(data, "postgres")), "encrypted");
    // Every file's bytes, while the stores are open (their write-ahead logs hold the latest pages) and after they close.
    const scan = (when: string) => {
      const all = files(data);
      assert.ok(all.some((f) => f.file.includes("postgres")) && all.some((f) => f.file.endsWith("vault.sqlite")));
      for (const { file, bytes } of all) {
        for (const needle of [SECRET, String(FIGURE), "LONG-NOTE-END", root, Buffer.from(root, "hex").toString("base64")]) {
          assert.ok(!bytes.includes(needle), `${when}: ${file} holds ${needle.slice(0, 20)} in clear`);
        }
        if (file.endsWith(".sqlite")) assert.ok(!bytes.subarray(0, 16).toString("latin1").startsWith("SQLite format 3"), `${file} has a SQLite header`);
      }
      return all.length;
    };
    assert.ok(files(data).some((f) => /pg_wal/.test(f.file) && f.bytes.length > 0), "the write-ahead log is there to read");
    scan("open");
    await h.stop();
    scan("closed");
    // vault.json says which key, and nothing else.
    assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(data, "vault.json"), "utf8"))).sort(), ["key", "map"]);
    assert.ok(outside(data, keys));
    assert.ok(!files(keys).some((f) => f.bytes.includes(root)));

    // The journal itself: title, note, figures and reasons sealed; type, status and ids clear; a retraction is its assertion's bytes.
    const chain = openChain({ data, keys, root: rootKey({ keys, given: root }) });
    const db = await openMap(join(data, "postgres"), dbKey(chain.dataKey, chain.map));
    const j = await Journal.open(await db.store("history"), { sealed: true });
    try {
      const first = (await j.get(made.change!))!;
      const value = (f: string) => first.facts.find((x) => x[2] === f)![3];
      assert.equal(value("type"), "work");
      assert.equal(value("status"), "todo");
      for (const f of ["title", "tokens_used", "note"]) assert.ok(isSealed(value(f)), `${f} is sealed`);
      assert.ok(isSealed(first.header.reason) && isSealed(first.header.authority.basis));
      assert.equal(first.header.actor.id, "agent:test");
      const second = (await j.since({ after: String(first.seq) })).items.find((e) => e.facts.some((f) => f[1] === "w1"))!;
      assert.deepEqual(second.facts[0]![3], value("title"), "the retraction carries the very sealed form of its assertion");
      assert.deepEqual(first.inverse.find((f) => f[2] === "title")![3], value("title"));
      const [layout] = await j.sql.query<{ value: string }>(`SELECT value FROM ${j.tables.meta} WHERE key = 'layout'`);
      assert.equal(layout?.value, SEALED_LAYOUT);
    } finally {
      await j.close();
    }
    // A sealed journal never opens as one in clear.
    await assert.rejects(Journal.open(await db.store("history")), /layout 2/);
    await db.close();
  } finally {
    clean(home);
  }
});

test("reads open values for the reader; verify replays and opens; restarted, everything opens again with the same keys", async () => {
  const home = tmp();
  const data = join(home, "maps", "m");
  const keys = join(home, "keys");
  const root = randomBytes(32).toString("hex");
  try {
    let h = await setup({ data, keys, root });
    const a = await h.ok(h.write([["+", "w1", "type", "work"], ["+", "w1", "title", SECRET], ["+", "w1", "status", "todo"], ["+", "w1", "note", LONG]], "made it"));
    const b = await h.ok(h.write([["-", "w1", "title", SECRET], ["+", "w1", "title", "renamed"], ["-", "w1", "status", "todo"], ["+", "w1", "status", "doing"]], "renamed it"));
    const got = (await h.ok(h.call<Json>("history.get", { change: a.change! }))).output as unknown as Entry;
    assert.deepEqual(got.facts, [["+", "w1", "type", "work"], ["+", "w1", "title", SECRET], ["+", "w1", "status", "todo"], ["+", "w1", "note", LONG]]);
    assert.equal(got.header.reason, "made it");
    assert.equal(got.header.authority.basis, "the test's word");
    const list = (await h.ok(h.call<Json>("history.list", { item: "w1" }))).output as unknown as Page<Entry>;
    assert.deepEqual(list.items[0]!.facts[0], ["-", "w1", "title", SECRET]);
    assert.deepEqual(list.items[0]!.inverse.at(-1), ["+", "w1", "title", SECRET]);
    const at = (await h.ok(h.call<Json>("history.at", { at: a.change!, ids: ["w1"] }))).output as unknown as { items: { fields: Record<string, Json> }[] };
    assert.deepEqual(at.items[0]!.fields, { type: "work", title: SECRET, status: "todo", note: LONG });
    const diff = (await h.ok(h.call<Json>("history.diff", { from: a.change!, to: b.change! }))).output as unknown as { items: { title?: string; fields: Json[] }[] };
    assert.equal(diff.items[0]!.title, "renamed");
    assert.deepEqual(diff.items[0]!.fields, [{ field: "title", before: SECRET, after: "renamed" }, { field: "status", before: "todo", after: "doing" }]);
    const v = (await h.ok(h.call<Json>("history.verify", {}))).output as { complete: boolean; differ: number; sealed: boolean; broken: number };
    assert.deepEqual([v.complete, v.differ, v.sealed, v.broken], [true, 0, true, 0]);
    await h.stop();

    h = await setup({ data, keys, root });
    const again = (await h.ok(h.call<Json>("history.verify", {}))).output as { complete: boolean; differ: number };
    assert.deepEqual([again.complete, again.differ], [true, 0]);
    assert.equal((await h.read.get(["w1"]))[0]!.fields.title, "renamed");
    // A retraction after the restart still carries the sealed form the journal holds.
    await h.ok(h.write([["-", "w1", "title", "renamed"], ["+", "w1", "title", "third"]]));
    const third = (await h.ok(h.call<Json>("history.verify", {}))).output as { differ: number };
    assert.equal(third.differ, 0);
    await h.stop();

    // Another root key doesn't open the map's data key: the map is refused, saying so.
    const other = await setup({ data, keys, root: randomBytes(32).toString("hex") }).then(
      () => "opened",
      (e: Error) => e.message,
    );
    assert.match(other, /not active|doesn't open this map's data key/);
  } finally {
    clean(home);
  }
});

test("undo on a sealed journal: the inverse is opened to apply, and an undo of an undo redoes", async () => {
  const h = await setup();
  try {
    await h.ok(h.write([["+", "w1", "type", "work"], ["+", "w1", "title", SECRET], ["+", "w1", "status", "todo"]]));
    const b = await h.ok(h.write([["-", "w1", "title", SECRET], ["+", "w1", "title", "renamed"]]));
    const u = await h.ok(h.call<{ undoes: string }>("history.undo", { change: b.change! }));
    assert.equal((await h.read.get(["w1"]))[0]!.fields.title, SECRET);
    await h.ok(h.call("history.undo", { change: u.change! }));
    assert.equal((await h.read.get(["w1"]))[0]!.fields.title, "renamed");
    const v = (await h.ok(h.call<Json>("history.verify", {}))).output as { differ: number; complete: boolean };
    assert.deepEqual([v.complete, v.differ], [true, 0]);
    // Sealed again unchanged (the redo), a field is no change to a diff.
    const d = (await h.ok(h.call<Json>("history.diff", { from: b.change! }))).output as { total: number };
    assert.equal(d.total, 0);
  } finally {
    await h.stop();
  }
});

test("a checkpoint keeps the log's sealed forms, so a retraction after it still replays", async () => {
  const h = await setup();
  try {
    await h.ok(h.write([["+", "w1", "type", "work"], ["+", "w1", "title", SECRET], ["+", "w1", "status", "todo"]]));
    await h.ok(h.call("history.checkpoint", {}));
    const state = (await h.ok(h.call<Json>("history.state", {}))).output as { items: { id: string; fields: Record<string, Json> }[] };
    assert.equal(state.items.find((i) => i.id === "w1")!.fields.title, SECRET);
    await h.ok(h.write([["-", "w1", "title", SECRET], ["+", "w1", "title", "after"]]));
    const v = (await h.ok(h.call<Json>("history.verify", {}))).output as { differ: number };
    assert.equal(v.differ, 0);
  } finally {
    await h.stop();
  }
});

test("the vault: a forgotten key opens as the digest, refuses sealing, and is destroyed for history alone; a store's key is its first asker's", async () => {
  const h = await setup();
  try {
    const sealer = h.cap<VaultSeal>("vault.seal");
    const map = await sealer.map();
    const [s] = await sealer.seal([{ id: "i_9", field: "title", value: SECRET }]);
    assert.deepEqual(await sealer.open([{ id: "i_9", field: "title", value: s! }]), [{ value: SECRET }]);
    // Moved to another field, it doesn't open.
    assert.deepEqual(await sealer.open([{ id: "i_9", field: "note", value: s! }]), [{ broken: true }]);
    assert.equal(typeof map, "string");
    // vault.forget is history's (and the exchange's, for a run's key) alone: anyone else is refused.
    await assert.rejects(h.cap<VaultForget>("vault.forget").forget(["i_9"]), /Only history/);
    const keys = new Keys("m", randomBytes(32), undefined);
    try {
      const [k] = keys.seal([{ id: "i_1", field: "title", value: SECRET }]);
      keys.forget(["i_1"]);
      assert.deepEqual(keys.open([{ id: "i_1", field: "title", value: k! }]), [{ digest: digestOf(k!) }]);
      assert.throws(() => keys.seal([{ id: "i_1", field: "title", value: "again" }]), /forgotten/);
      assert.deepEqual(keys.since().items.map((t) => t.id), ["i_1"]);
      keys.forget(["i_1"]);
      assert.deepEqual(keys.since().items.map((t) => t.id), ["i_1"], "forgetting again is harmless");
      assert.equal(keys.db.prepare("SELECT count(*) AS n FROM keys WHERE id = 'i_1'").get() !== undefined, true);
      assert.equal((keys.db.prepare("SELECT count(*) AS n FROM keys WHERE id = 'i_1'").get() as { n: number }).n, 0);
    } finally {
      keys.close();
    }
    // A store's key is the first asker's: a name history asks first is history's, refused to graph and to the kernel.
    const mine = await h.cap<VaultStore>("vault.store", "history").key("history-extra.sqlite");
    assert.match(mine.key, /^[0-9a-f]{64}$/);
    await assert.rejects(h.cap<VaultStore>("vault.store", "graph").key("history-extra.sqlite"), /history's store/);
    await assert.rejects(h.cap<VaultStore>("vault.store").key("history-extra.sqlite"), /history.s store/);
  } finally {
    await h.stop();
  }
});

test("the exchange's events are in the map's encrypted database, read back after a restart", async () => {
  const home = tmp();
  const data = join(home, "maps", "m");
  const keys = join(home, "keys");
  const root = randomBytes(32).toString("hex");
  try {
    let h = await setup({ data, keys, root, more: true });
    const append = h.cap<ExchangeAppend>("exchange.append");
    await append.append({ run: "r1", kind: "say", text: `${SECRET} said` } as never);
    await h.stop();
    for (const { file, bytes } of files(data)) assert.ok(!bytes.includes(SECRET), `${file} holds what was said in clear`);
    h = await setup({ data, keys, root, more: true });
    const read = h.cap<ExchangeRead>("exchange.read");
    const events = await read.events("r1");
    assert.equal((events.items[0] as unknown as { text: string }).text, `${SECRET} said`);
    await h.stop();
  } finally {
    clean(home);
  }
});

test("keys: a map in clear is refused; a recovery copy opens the map on another machine; the keys folder is never inside the map", () => {
  const home = tmp();
  try {
    const data = join(home, "maps", "m");
    const keys = join(home, "keys");
    const rootA = rootKey({ keys, given: randomBytes(32).toString("hex") });
    const chain = openChain({ data, keys, root: rootA });
    assert.equal(chain.made, true);
    assert.equal(openChain({ data, keys, root: rootA }).dataKey.equals(chain.dataKey), true);
    assert.throws(() => openChain({ data, keys: join(data, "keys"), root: rootA }), /inside the data folder/);
    const out = join(home, "recovery.json");
    assert.throws(() => writeRecovery(chain, data, "short", out), /12 characters/);
    assert.throws(() => writeRecovery(chain, data, "a long enough secret", join(data, "r.json")), /outside the data folder/);
    writeRecovery(chain, data, "a long enough secret", out);
    assert.ok(!readFileSync(out).includes(chain.dataKey.toString("hex")));
    // Another machine: its own root key and keys folder.
    const keysB = join(home, "keys-b");
    const rootB = rootKey({ keys: keysB, given: randomBytes(32).toString("hex") });
    assert.throws(() => openChain({ data, keys: keysB, root: rootB }), /isn't in/);
    assert.throws(() => restoreRecovery(out, "the wrong secret!", keysB, rootB), /doesn't open/);
    restoreRecovery(out, "a long enough secret", keysB, rootB);
    assert.ok(openChain({ data, keys: keysB, root: rootB }).dataKey.equals(chain.dataKey));
    // A folder holding a store in clear, written before this edition, is refused.
    const old = join(home, "maps", "old");
    mkdirSync(old, { recursive: true });
    const db = openStore(join(old, "graph.sqlite"));
    db.exec("CREATE TABLE t (v)");
    db.close();
    assert.throws(() => openChain({ data: old, keys, root: rootA }), /kept in clear/);
    assert.ok(!existsSync(join(old, "vault.json")));
  } finally {
    clean(home);
  }
});

test("the root key from the system's key store: Windows keeps it as a DPAPI blob in the keys folder, and reads the same key back", { skip: process.platform !== "win32" }, () => {
  const keys = tmp();
  try {
    const env = {} as NodeJS.ProcessEnv;
    const a = rootKey({ keys, env });
    assert.equal(a.place, "windows");
    const blob = readFileSync(join(keys, "root.dpapi"), "utf8");
    assert.ok(!blob.includes(a.key.toString("hex")) && !blob.includes(a.key.toString("base64")));
    const b = rootKey({ keys, env });
    assert.ok(a.key.equals(b.key));
    assert.ok(statSync(join(keys, "root.dpapi")).size > 100);
  } finally {
    clean(keys);
  }
});

test("the root lock: one holder at a time, released after, and a lock left by a dead process is taken", () => {
  const keys = tmp();
  try {
    assert.equal(underRootLock(keys, () => existsSync(join(keys, "root.lock"))), true);
    assert.equal(existsSync(join(keys, "root.lock")), false);
    writeFileSync(join(keys, "root.lock"), "");
    const old = new Date(Date.now() - 120_000);
    utimesSync(join(keys, "root.lock"), old, old);
    assert.equal(underRootLock(keys, () => 7), 7);
    assert.throws(() => underRootLock(keys, () => { throw new Error("inside"); }), /inside/);
    assert.equal(existsSync(join(keys, "root.lock")), false);
  } finally {
    clean(keys);
  }
});

test("servers that start at once on a new machine all get the one root key, never each its own", { skip: process.platform !== "win32" }, async () => {
  const keys = tmp();
  const mod = new URL("../plugins/vault/keys.ts", import.meta.url).href;
  const code = `import { rootKey } from ${JSON.stringify(mod)}; console.log(rootKey({ keys: process.argv[1], env: {} }).key.toString("hex"));`;
  try {
    const one = () =>
      new Promise<string>((done, fail) => {
        const env = { ...process.env };
        delete env.ARCHIPELAGO_ROOT_KEY;
        const p = spawn(process.execPath, ["--input-type=module", "-e", code, keys], { env, windowsHide: true });
        let out = "";
        let err = "";
        p.stdout.on("data", (b) => (out += b));
        p.stderr.on("data", (b) => (err += b));
        p.on("close", (c) => (c === 0 ? done(out.trim()) : fail(new Error(err))));
      });
    const got = await Promise.all([one(), one(), one(), one()]);
    assert.equal(new Set(got).size, 1, "every process reads the same key");
    assert.ok(rootKey({ keys, env: {} as NodeJS.ProcessEnv }).key.equals(Buffer.from(got[0]!, "hex")));
    assert.equal(existsSync(join(keys, "root.lock")), false);
  } finally {
    clean(keys);
  }
});

test("the page: the top bar says no recovery copy until one is written, then encrypted; the vault's page says where the keys are", () => {
  const s: Status = { map: "v1", atRest: true, root: "windows", rootPlace: "Windows, under your sign-in", version: 1, stores: [{ store: "graph.sqlite", plugin: "graph" }] };
  assert.deepEqual([lineOf(s)!.text, lineOf(s)!.tone], ["No recovery copy", "todo"]);
  assert.match(lineOf(s)!.title, /kept in Windows, under your sign-in/);
  const kept = lineOf({ ...s, recovery: "2026-12-03T10:00:00.000Z" })!;
  assert.deepEqual([kept.text, kept.tone], ["Encrypted", "done"]);
  assert.match(kept.title, /Recovery copy made 2026-12-03/);
  assert.equal(lineOf(undefined), undefined);
  assert.deepEqual([lineOf({ ...s, atRest: false, root: "memory" })!.text, lineOf({ ...s, atRest: false, root: "memory" })!.tone], ["In memory", "off"]);
  const rows = rowsOf(s);
  assert.equal(rows.find((r) => r.label === "Recovery")!.warn, true);
  assert.equal(rowsOf({ ...s, recovery: "2026-12-03T10:00:00.000Z" }).find((r) => r.label === "Recovery")!.warn, undefined);
  // A map kept in clear: the header says so, and the Plugins view gives the command that moves it.
  const clear: Status = { ...s, atRest: false, root: "memory", migrate: "npm run vault -- migrate --data /home/me/maps/m" };
  assert.deepEqual([lineOf(clear)!.text, lineOf(clear)!.tone], ["Not encrypted", "bad"]);
  assert.match(lineOf(clear)!.title, /npm run vault -- migrate --data \/home\/me\/maps\/m/);
  const row = rowsOf(clear).find((r) => r.label === "Not encrypted")!;
  assert.equal(row.warn, true);
  assert.match(row.text, /migrate --data/);
  assert.deepEqual(rowsOf(clear).map((r) => r.label), ["Not encrypted"], "no keys yet to show");
});
