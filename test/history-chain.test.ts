/**
 * The journal's chain (plugins/history/chain.ts): each set holds the hash
 * of the one before and is signed; snapshots and checkpoints are signed
 * too; `history.verify` names the first place that doesn't hold. Each test
 * changes the database outside the log, as someone with the database and
 * not the key would, and shows verify catches it.
 */
import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { ActionContext, ActionInvoke, ActionRegister, Outcome } from "../spec/action.ts";
import type { Committed, Fact } from "../spec/changeset.ts";
import type { Json } from "../spec/common.ts";
import type { GraphRead } from "../spec/graph.ts";
import type { TypesRead } from "../spec/types.ts";
import { isDigest, isSealed, type Digest, type Sealed, type VaultSeal } from "../spec/vault.ts";
import { Runtime, type Plugin } from "../runtime/core.ts";
import { Loader } from "../runtime/loader.ts";
import action from "../plugins/action/index.ts";
import graph from "../plugins/graph/index.ts";
import history from "../plugins/history/index.ts";
import { canonical, chainKey, hashOf, setHash, type ChainReport } from "../plugins/history/chain.ts";
import { Journal } from "../plugins/history/journal.ts";
import { Sealer } from "../plugins/history/seal.ts";
import { sealLog } from "../plugins/history/upgrade.ts";
import { digestOf } from "../plugins/vault/crypto.ts";

const pem = () => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  return { key: privateKey.export({ type: "pkcs8", format: "pem" }).toString(), pub: publicKey.export({ type: "spki", format: "pem" }).toString() };
};

let seqs = 0;
const set = (seq: number, facts: Fact[], extra: Partial<Committed["header"]> = {}): Committed => ({
  id: `c${seq}`,
  seq,
  committed: new Date(Date.UTC(2026, 11, 5, 12, 0, ++seqs)).toISOString(),
  header: { actor: { id: "agent:test", kind: "agent" }, authority: { of: "agent", basis: "test" }, plugin: { id: "probe" }, action: "probe.write", reason: "a test", time: "t", ...extra },
  facts,
});

/** A journal in memory with four sets on two items, signed with `key`. */
async function four(key = pem().key): Promise<Journal> {
  const j = await Journal.open({}, { key: chainKey({ key }) });
  await j.record(set(1, [["+", "e1", "type", "task"], ["+", "e1", "status", "todo"]]));
  await j.record(set(2, [["-", "e1", "status", "todo"], ["+", "e1", "status", "doing"]]));
  await j.record(set(3, [["+", "e2", "type", "task"]]));
  await j.record(set(4, [["-", "e1", "status", "doing"], ["+", "e1", "status", "done"]]));
  return j;
}

test("canonical form: keys sorted, sealed values as their digests, undefined gone", () => {
  const sealed: Sealed = { $k: 1, $n: randomBytes(12).toString("base64"), $c: randomBytes(20).toString("base64") };
  assert.equal(canonical({ b: 1, a: [{ d: 2, c: undefined }] }), '{"a":[{"d":2}],"b":1}');
  assert.equal(canonical({ v: sealed }), JSON.stringify({ v: digestOf(sealed) }));
  assert.equal(hashOf({ v: sealed }), hashOf({ v: digestOf(sealed) }), "forgetting a value leaves the hash as it was");
});

test("each set holds the hash of the one before and is signed; verify says the chain holds", async () => {
  const j = await four();
  try {
    const r = await j.verifyChain();
    assert.deepEqual(r, { holds: true, checked: 4, signed: 4, unsigned: 0 });
    const rows = await j.sql.query<{ seq: number; prev: string; hash: string; sig: string }>(`SELECT seq, prev, hash, sig FROM ${j.tables.entries} ORDER BY seq`);
    assert.equal(rows[0]!.prev, "", "the first set is chained to the start");
    for (let i = 1; i < rows.length; i++) assert.equal(rows[i]!.prev, rows[i - 1]!.hash);
    assert.ok(rows.every((r) => r.sig));
  } finally {
    await j.close();
  }
});

test("a fact changed in the database: verify names that set, its signature doesn't hold", async () => {
  const j = await four();
  try {
    await j.sql.query(`UPDATE ${j.tables.facts} SET value = '"done"'::json WHERE seq = 2 AND n = 1`);
    const r = await j.verifyChain();
    assert.equal(r.holds, false);
    assert.equal(r.broken!.at, "c2");
    assert.match(r.broken!.why, /signature doesn't hold/);
  } finally {
    await j.close();
  }
});

test("unsigned, a set changed and its hash written again breaks the chain at the set after it", async () => {
  const j = await Journal.open({});
  try {
    for (const s of [set(1, [["+", "e1", "type", "task"]]), set(2, [["+", "e1", "title", "A"]]), set(3, [["+", "e2", "type", "task"]])]) await j.record(s);
    assert.deepEqual(await j.verifyChain(), { holds: true, checked: 3, signed: 0, unsigned: 3 });
    // Changed: its stored hash no longer matches what it holds.
    await j.sql.query(`UPDATE ${j.tables.facts} SET value = '"B"'::json WHERE seq = 2`);
    let r = await j.verifyChain();
    assert.deepEqual([r.broken!.at, /isn't what its hash says/.test(r.broken!.why)], ["c2", true]);
    // And its hash written again to match: the next set was chained to the hash it had.
    const [row] = await j.sql.query<{ committed: string; header: Json; prev: string }>(`SELECT committed, header, prev FROM ${j.tables.entries} WHERE seq = 2`);
    const h = setHash({ id: "c2", seq: 2, committed: row!.committed, header: row!.header, facts: [["+", "e1", "title", "B"]], prev: row!.prev });
    await j.sql.query(`UPDATE ${j.tables.entries} SET hash = $1 WHERE seq = 2`, [h]);
    r = await j.verifyChain();
    assert.equal(r.broken!.at, "c3");
    assert.match(r.broken!.why, /isn't chained to c2/);
  } finally {
    await j.close();
  }
});

test("a set removed from the middle, or its signature taken off, is named", async () => {
  let j = await four();
  try {
    await j.sql.query(`DELETE FROM ${j.tables.facts} WHERE seq = 2`);
    await j.sql.query(`DELETE FROM ${j.tables.entries} WHERE seq = 2`);
    const r = await j.verifyChain();
    assert.deepEqual([r.broken!.at, /isn't chained to c1/.test(r.broken!.why)], ["c3", true]);
  } finally {
    await j.close();
  }
  j = await four();
  try {
    await j.sql.query(`UPDATE ${j.tables.entries} SET sig = NULL, signer = NULL WHERE seq = 3`);
    const r = await j.verifyChain();
    assert.deepEqual([r.broken!.at, /isn't signed/.test(r.broken!.why)], ["c3", true]);
  } finally {
    await j.close();
  }
});

test("signatures hold only by a key the map trusts: an earlier key is trusted by naming it", async () => {
  const a = pem();
  const j = await four(a.key);
  try {
    const other = Journal.within(j, j.sql);
    Object.assign(other, { key: chainKey({ key: pem().key }) });
    const r = await other.verifyChain();
    assert.deepEqual([r.broken!.at, /doesn't trust/.test(r.broken!.why)], ["c1", true]);
    Object.assign(other, { key: chainKey({ key: pem().key, trust: [a.pub] }) });
    assert.equal((await other.verifyChain()).holds, true);
  } finally {
    await j.close();
  }
});

test("an undo mark changed outside the log is named", async () => {
  const j = await four();
  try {
    await j.record(set(5, [["-", "e1", "status", "done"], ["+", "e1", "status", "doing"]], { undoes: "c4", action: "history.undo" }));
    assert.equal((await j.get("c4"))!.undoneBy, "c5");
    assert.equal((await j.verifyChain()).holds, true);
    await j.sql.query(`UPDATE ${j.tables.entries} SET undone_by = NULL WHERE seq = 4`);
    const r = await j.verifyChain();
    assert.deepEqual([r.broken!.at, /undone by c5/.test(r.broken!.why)], ["c4", true]);
  } finally {
    await j.close();
  }
});

test("folds keep the chain: the snapshot takes the folded sets' place, and a snapshot changed is named", async () => {
  const j = await four();
  try {
    const s = await j.compact(1, 2);
    assert.deepEqual([s!.first, s!.last], [1, 2]);
    assert.deepEqual(await j.verifyChain(), { holds: true, checked: 3, signed: 3, unsigned: 0 });
    await j.sql.query(`UPDATE ${j.tables.snapshot_facts} SET value = '"todo"'::json WHERE snap = $1 AND field = 'status'`, [s!.n]);
    const r = await j.verifyChain();
    assert.deepEqual([r.broken!.at, /signature/.test(r.broken!.why)], [`snapshot ${s!.n} (c1–c2)`, true]);
  } finally {
    await j.close();
  }
});

test("a checkpoint's items are signed: one changed is named", async () => {
  const j = await four();
  try {
    const draft = j.beginCheckpoint();
    await j.addCheckpointItems(draft, [["e1", { type: "task", status: "done" }], ["e2", { type: "task" }]]);
    const cp = await j.endCheckpoint(draft, 4);
    assert.equal((await j.verifyChain()).holds, true);
    await j.sql.query(`UPDATE ${j.tables.checkpoint_items} SET fields = '{"type":"task","status":"todo"}'::json WHERE n = $1 AND item = 'e1'`, [cp.n]);
    const r = await j.verifyChain();
    assert.deepEqual([r.broken!.at, /items aren't the ones/.test(r.broken!.why)], [`checkpoint ${cp.n} (c4)`, true]);
  } finally {
    await j.close();
  }
});

test("forgetting a value (sealed to digest) leaves the chain whole", async () => {
  const j = await Journal.open({}, { sealed: true, key: chainKey({ key: pem().key }) });
  try {
    const sealed: Sealed = { $k: 1, $n: randomBytes(12).toString("base64"), $c: randomBytes(24).toString("base64") };
    const why: Sealed = { $k: 1, $n: randomBytes(12).toString("base64"), $c: randomBytes(24).toString("base64") };
    await j.record({ ...set(1, [["+", "w1", "type", "work"], ["+", "w1", "title", sealed as unknown as Json]]), header: { ...set(1, []).header, reason: why as unknown as string } });
    await j.record(set(2, [["+", "w2", "type", "work"]]));
    const changes = await j.digest(["w1", "c1"]);
    assert.equal(changes.length, 1);
    assert.deepEqual(changes[0]!.facts, [[1, digestOf(sealed)]]);
    assert.deepEqual(changes[0]!.reason, digestOf(why));
    const e = (await j.get("c1"))!;
    assert.ok(isDigest(e.facts[1]![3]) && isDigest(e.header.reason));
    assert.deepEqual(await j.verifyChain(), { holds: true, checked: 2, signed: 2, unsigned: 0 });
  } finally {
    await j.close();
  }
});

// ── Through the plugin: history.verify on a map's database ──────────────────

const BASE = "mem:/plugins/";
const probe: Plugin = {
  id: "probe",
  inject: ["action.invoke", "action.register"],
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

test("history.verify on a map: the journal in its database, a value edited there outside the log, named by verify", async () => {
  const dir = await mkdtemp(join(tmpdir(), "history-chain-"));
  const { key } = pem();
  const rt = new Runtime();
  const errors: unknown[] = [];
  rt.onError = (_f, e) => errors.push(e);
  const modules: Record<string, Plugin> = { "graph.ts": graph, "action.ts": action, "history.ts": history, "probe.ts": probe };
  const loader = new Loader(rt, { base: BASE, import: async (url) => ({ default: modules[url.slice(BASE.length)] }) });
  try {
    await loader.apply([
      { id: "graph", plugin: "graph.ts", config: { store: { dir } } },
      { id: "action", plugin: "action.ts" },
      { id: "history", plugin: "history.ts", config: { store: { dir }, sign: { key } } },
      { id: "probe", plugin: "probe.ts" },
    ]);
    const invoke = loader.fiber("probe")!.ctx.intercept({ actor: { id: "agent:test", kind: "agent" } }).get<ActionInvoke>("action.invoke");
    const call = async (name: string, input: Json = {}): Promise<Outcome> => invoke.invoke({ action: name, input, authority: { of: "agent", basis: "test" }, reason: "a test" });
    const ok = async (name: string, input: Json = {}) => {
      const o = await call(name, input);
      if (!o.ok) assert.fail(`${o.refused.code} ${o.refused.message}`);
      return o.output as Record<string, Json>;
    };
    await ok("probe.write", { facts: [["+", "inv7", "type", "work"], ["+", "inv7", "amount", 4200]] } as unknown as Json);
    await ok("probe.write", { facts: [["+", "inv8", "type", "work"], ["+", "inv8", "amount", 900]] } as unknown as Json);
    await ok("probe.write", { facts: [["-", "inv7", "amount", 4200], ["+", "inv7", "amount", 4300]] } as unknown as Json);
    let v = await ok("history.verify");
    assert.deepEqual([(v.chain as unknown as ChainReport).holds, (v.chain as unknown as ChainReport).signed, v.differ], [true, 3, 0]);

    // Someone with the database, not the key: the amount the second set wrote, made smaller.
    const j = await Journal.open({ dir });
    await j.sql.query(`UPDATE ${j.tables.facts} SET value = '90'::json WHERE seq = 2 AND field = 'amount'`);
    await j.close();
    v = await ok("history.verify");
    const chain = v.chain as unknown as ChainReport;
    assert.equal(chain.holds, false);
    assert.equal(chain.broken!.at, "c2");
    assert.match(chain.broken!.why, /changed after it was signed/);
    assert.deepEqual(errors, []);
  } finally {
    await loader.apply([]);
    await rm(dir, { recursive: true, force: true });
  }
});

test("a journal kept in clear, sealed in place on load: its chain checked first, then chained and signed again; a broken one is left in clear", async () => {
  // A stand-in vault: a value sealed as its JSON, nonce from a counter, so the test reads it back.
  let n = 0;
  const vault: VaultSeal = {
    map: async () => "m",
    seal: async (values) => values.map((v) => ({ $k: 1, $n: Buffer.from(String(++n)).toString("base64"), $c: Buffer.from(JSON.stringify(v.value)).toString("base64") })),
    open: async (values) => values.map((v) => (isSealed(v.value) ? { value: JSON.parse(Buffer.from(v.value.$c, "base64").toString()) as Json } : { digest: v.value as Digest })),
  };
  const types = { all: () => ({ types: [], links: [] }), get: () => undefined, watch: () => () => {} } as unknown as TypesRead;
  const noGraph = { get: async (ids: string[]) => ids.map(() => null) } as unknown as GraphRead;
  const { key } = pem();
  const sets = [
    set(1, [["+", "w1", "type", "work"], ["+", "w1", "title", "Draft"]]),
    set(2, [["-", "w1", "title", "Draft"], ["+", "w1", "title", "Final"]]),
    set(3, [["+", "w2", "type", "work"], ["+", "w2", "note", "kept"]]),
  ];
  const dir = await mkdtemp(join(tmpdir(), "history-seal-"));
  try {
    const clear = await Journal.open({ dir }, { key: chainKey({ key }) });
    for (const s of sets) await clear.record(s);
    const before = (await clear.replay()).items;
    await clear.close();

    const j = await Journal.open({ dir }, { sealed: true, upgrade: true, key: chainKey({ key }) });
    try {
      assert.equal(j.needsSealing, true);
      const done = await sealLog(j, new Sealer(vault, types, noGraph, j));
      assert.deepEqual(done, { sets: 3, items: 2 });
      assert.equal(j.sealed, true);
      const c2 = (await j.get("c2"))!;
      const c1 = (await j.get("c1"))!;
      assert.ok(isSealed(c2.facts[0]![3]) && isSealed(c2.header.reason));
      assert.deepEqual(c2.facts[0]![3], c1.facts[1]![3], "the retraction carries its assertion's sealed form");
      assert.equal(c1.facts[0]![3], "work", "a clear field stays clear");
      assert.deepEqual(await j.verifyChain(), { holds: true, checked: 3, signed: 3, unsigned: 0 });
      const opened = await new Sealer(vault, types, noGraph, j).openItems([...(await j.replay()).items].map(([id, fields]) => ({ id, fields })));
      assert.deepEqual(new Map(opened.map((o) => [o.id, o.fields])), before);
    } finally {
      await j.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }

  // A journal in clear whose chain was broken outside it is not sealed over: it stays as it was.
  const dir2 = await mkdtemp(join(tmpdir(), "history-seal-"));
  try {
    const clear = await Journal.open({ dir: dir2 }, { key: chainKey({ key }) });
    for (const s of sets) await clear.record(s);
    await clear.sql.query(`UPDATE ${clear.tables.facts} SET value = '"Forged"'::json WHERE seq = 2 AND n = 1`);
    await clear.close();
    const j = await Journal.open({ dir: dir2 }, { sealed: true, upgrade: true, key: chainKey({ key }) });
    try {
      await assert.rejects(sealLog(j, new Sealer(vault, types, noGraph, j)), /doesn't hold its chain at c2.*left in clear/);
      assert.equal(j.needsSealing, true);
      assert.equal((await j.get("c2"))!.facts[1]![3], "Forged");
    } finally {
      await j.close();
    }
  } finally {
    await rm(dir2, { recursive: true, force: true });
  }
});

test("a journal kept in SQLite is moved into the map's database: every row, seq and id kept, then chained and signed once", async () => {
  const { openStore } = await import("../runtime/sqlite.ts");
  const { openStore: pgStore } = await import("../runtime/store.ts");
  const { fromSqlite } = await import("../plugins/history/move.ts");
  // The old layout, as journal.ts made it before the move (a fixture).
  const old = openStore(":memory:");
  old.exec(`CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE entries (seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, run TEXT, committed TEXT NOT NULL, header TEXT NOT NULL, facts TEXT NOT NULL, inverse TEXT NOT NULL, undone_by TEXT);
    CREATE TABLE touches (id TEXT NOT NULL, seq INTEGER NOT NULL, PRIMARY KEY (id, seq)) WITHOUT ROWID;
    CREATE TABLE checkpoints (n INTEGER PRIMARY KEY AUTOINCREMENT, seq INTEGER NOT NULL, at TEXT NOT NULL, items INTEGER NOT NULL);
    CREATE TABLE checkpoint_items (n INTEGER NOT NULL, id TEXT NOT NULL, fields TEXT NOT NULL, PRIMARY KEY (n, id)) WITHOUT ROWID;
    CREATE TABLE snapshots (n INTEGER PRIMARY KEY AUTOINCREMENT, first INTEGER NOT NULL, last INTEGER NOT NULL, body TEXT NOT NULL);
    CREATE TABLE sealed (id TEXT NOT NULL, field TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (id, field)) WITHOUT ROWID;
    CREATE TABLE forgetting (item TEXT PRIMARY KEY, sets TEXT NOT NULL, at TEXT NOT NULL);
    CREATE TABLE digested (id TEXT PRIMARY KEY, at TEXT NOT NULL);
    INSERT INTO meta (key, value) VALUES ('layout', '1');`);
  const add = (c: Committed, undoneBy: string | null = null) =>
    old.prepare("INSERT INTO entries (seq, id, run, committed, header, facts, inverse, undone_by) VALUES (?, ?, ?, ?, ?, ?, '[]', ?)").run(c.seq, c.id, null, c.committed, JSON.stringify(c.header), JSON.stringify(c.facts), undoneBy);
  // Sets 1–2 folded into a snapshot; 3–5 kept, 5 undoing 4; a checkpoint at 3.
  old.prepare("INSERT INTO snapshots (first, last, body) VALUES (1, 2, ?)").run(JSON.stringify({ first: 1, last: 2, from: "a", to: "b", count: 2, actors: ["agent:test"], plugins: ["probe"], actions: ["probe.write"], facts: [["+", "e1", "type", "task"], ["+", "e1", "status", "doing"]] }));
  add(set(3, [["+", "e2", "type", "task"]]));
  add(set(4, [["-", "e1", "status", "doing"], ["+", "e1", "status", "done"]]), "c5");
  add(set(5, [["-", "e1", "status", "done"], ["+", "e1", "status", "doing"]], { undoes: "c4", action: "history.undo" }));
  old.prepare("INSERT INTO checkpoints (seq, at, items) VALUES (3, 't', 2)").run();
  old.prepare("INSERT INTO checkpoint_items (n, id, fields) VALUES (1, 'e1', ?), (1, 'e2', ?)").run(JSON.stringify({ type: "task", status: "doing" }), JSON.stringify({ type: "task" }));

  const sql = await pgStore("history");
  const { key } = pem();
  try {
    await fromSqlite(old, sql, { key: chainKey({ key }) });
    const j = await Journal.open(sql, { key: chainKey({ key }) });
    assert.deepEqual((await j.since({ limit: 10 })).items.map((e) => [e.id, e.seq, e.undoneBy ?? null]), [["c3", 3, null], ["c4", 4, "c5"], ["c5", 5, null]]);
    assert.deepEqual((await j.snapshots()).items.map((s) => [s.n, s.first, s.last, s.facts.length]), [[1, 1, 2, 2]]);
    assert.deepEqual(await j.checkpoint(), { n: 1, seq: 3, at: "t", items: 2 });
    assert.deepEqual((await j.entries({ item: "e1" })).items.map((e) => e.id), ["c5", "c4"]);
    assert.deepEqual((await j.replay()).items.get("e1"), { type: "task", status: "doing" });
    assert.deepEqual(await j.verifyChain(), { holds: true, checked: 5, signed: 5, unsigned: 0 });
    // The next set chains on, and new snapshot numbers come after the moved ones.
    await j.record(set(6, [["+", "e3", "type", "task"]]));
    assert.equal((await j.compact(1, 2))!.n, 2);
    assert.equal((await j.verifyChain()).holds, true);
    await assert.rejects(fromSqlite(old, sql), /holds a journal already/);
  } finally {
    old.close();
    await sql.close();
  }
});
