/**
 * history.forget (spec/vault.md, "Forget", edition 15): the item's content,
 * its links' and the chosen sets' reasons gone for good. Every file of the
 * map's Postgres folder is decrypted with the database key here (the
 * tables, their free space and the write-ahead log alike), and the vault's
 * own store page by page, and searched for what was forgotten.
 */
import assert from "node:assert/strict";
import { createDecipheriv, randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { ActionContext, ActionInvoke, ActionRegister, Outcome } from "../spec/action.ts";
import type { Fact } from "../spec/changeset.ts";
import type { Json } from "../spec/common.ts";
import type { GraphForget, GraphRead } from "../spec/graph.ts";
import type { VaultForgotten } from "../spec/vault.ts";
import { CODES, FORGET, isDigest } from "../spec/vault.ts";
import { Runtime, type Plugin } from "../runtime/core.ts";
import { Loader, type Entry as TreeEntry } from "../runtime/loader.ts";
import { openStore } from "../runtime/sqlite.ts";
import { map as mapAt, unlock, type Sql } from "../runtime/store.ts";
import { dbKey } from "../plugins/vault/db.ts";
import { EncryptedFs, readClear } from "../plugins/vault/pgfs.ts";
import action from "../plugins/action/index.ts";
import graphAtRest from "../plugins/graph/at-rest.ts";
import historyAtRest from "../plugins/history/at-rest.ts";
import { Journal } from "../plugins/history/journal.ts";
import schemaAtRest from "../plugins/schema/at-rest.ts";
import types from "../plugins/types/index.ts";
import vault from "../plugins/vault/index.ts";
import { storeKey } from "../plugins/vault/crypto.ts";
import { openChain, rootKey } from "../plugins/vault/keys.ts";
import work from "../plugins/work/index.ts";

const BASE = "mem:/plugins/";
const SECRET = "Settlement owed to Pat Client";
const NOTE = "Pat's account number is in the drawer";
const WHY = "Pat Client asked for it";
const KEPT = "A note on the other item, kept";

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

const clean = (dir: string) => {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  } catch {}
};

async function setup(data: string, keys: string, root: string) {
  const rt = new Runtime();
  const errors: unknown[] = [];
  rt.onError = (_f, e) => errors.push(e);
  const modules: Record<string, Plugin> = {
    "vault.ts": vault,
    "graph.ts": graphAtRest,
    "types.ts": types,
    "work.ts": work,
    "action.ts": action,
    "history.ts": historyAtRest,
    "schema.ts": schemaAtRest,
    "probe.ts": probe,
  };
  const loader = new Loader(rt, { base: BASE, import: async (url) => ({ default: modules[url.slice(BASE.length)] }) });
  const tree: TreeEntry[] = [
    { id: "vault", plugin: "vault.ts", config: { data, keys, root } },
    { id: "graph", plugin: "graph.ts", config: { store: { dir: join(data, "postgres") } } },
    { id: "types", plugin: "types.ts" },
    { id: "work", plugin: "work.ts" },
    { id: "action", plugin: "action.ts" },
    { id: "history", plugin: "history.ts", config: { store: { dir: join(data, "postgres") } } },
    { id: "schema", plugin: "schema.ts", config: { store: { dir: join(data, "postgres") } } },
    { id: "probe", plugin: "probe.ts" },
  ];
  await loader.apply(tree);
  await rt.settle();
  const states = loader.status().filter((s) => s.state !== "active");
  if (states.length) assert.fail(`not active: ${JSON.stringify(states)} ${errors.map(String).join("; ")}`);
  const ctx = loader.fiber("probe")!.ctx.intercept({ actor: { id: "person:me", kind: "human" } });
  const invoke = ctx.get<ActionInvoke>("action.invoke");
  const call = <O extends Json = Json>(name: string, input: Json, opts: { reason?: string; of?: "human" | "agent"; basis?: string } = {}): Promise<Outcome<O>> =>
    invoke.invoke<O>({ action: name, input, authority: { of: opts.of ?? "human", basis: opts.basis ?? "said on the page" }, reason: opts.reason ?? "a test" });
  const write = (facts: Fact[], reason?: string) => call("probe.write", { facts } as unknown as Json, { ...(reason ? { reason } : {}) });
  const ok = async <O extends Json>(p: Promise<Outcome<O>>) => {
    const o = await p;
    if (!o.ok) assert.fail(`refused: ${o.refused.code} ${o.refused.message}`);
    return o;
  };
  const refused = async (p: Promise<Outcome>, code: string) => {
    const o = await p;
    assert.ok(!o.ok, `expected ${code}, it went through`);
    assert.equal(o.refused.code, code, o.refused.message);
    return o.refused;
  };
  const read = rt.root.get<GraphRead>("graph.read");
  return { rt, errors, call, write, ok, refused, read, stop: () => loader.apply([]) };
}

function keyFor(data: string, keys: string, root: string, store: string): string {
  const chain = openChain({ data, keys, root: rootKey({ keys, given: root }), create: false });
  return storeKey(chain.dataKey, chain.map, store).toString("hex");
}

/**
 * Every page of a store decrypted with its key (SQLCipher 4: AES-256-CBC,
 * a 16-byte salt before page 1, an IV and HMAC in each page's last 80
 * bytes), in use or free, then every frame of its write-ahead log.
 */
function pages(file: string, keyHex: string): Buffer {
  const SIZE = 4096;
  const RESERVE = 80;
  const key = Buffer.from(keyHex, "hex");
  const dec = (page: Buffer, n: number) => {
    const iv = page.subarray(SIZE - RESERVE, SIZE - RESERVE + 16);
    const d = createDecipheriv("aes-256-cbc", key, iv);
    d.setAutoPadding(false);
    return Buffer.concat([d.update(page.subarray(n === 1 ? 16 : 0, SIZE - RESERVE)), d.final()]);
  };
  const out: Buffer[] = [];
  if (existsSync(file)) {
    const b = readFileSync(file);
    for (let i = 0; (i + 1) * SIZE <= b.length; i++) out.push(dec(b.subarray(i * SIZE, (i + 1) * SIZE), i + 1));
  }
  if (existsSync(`${file}-wal`)) {
    const w = readFileSync(`${file}-wal`);
    for (let o = 32; o + 24 + SIZE <= w.length; o += 24 + SIZE) out.push(dec(w.subarray(o + 24, o + 24 + SIZE), w.readUInt32BE(o)));
  }
  return Buffer.concat(out);
}

/** The map's database key, as the vault derives it. */
function databaseKey(data: string, keys: string, root: string): Buffer {
  const chain = openChain({ data, keys, root: rootKey({ keys, given: root }), create: false });
  try {
    return dbKey(chain.dataKey, chain.map);
  } finally {
    chain.dataKey.fill(0);
  }
}

/** Every file under `dir`. */
const filesOf = (dir: string): string[] =>
  existsSync(dir) ? readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? filesOf(join(dir, n)) : [join(dir, n)])) : [];

/** Every file of the map's Postgres folder decrypted: tables, free space, the write-ahead log, all of it. */
function database(data: string, key: Buffer): Buffer {
  return Buffer.concat(filesOf(join(data, "postgres")).map((f) => readClear(f, key)));
}

/** The map's database opened from outside its server, unlocked with its key as the vault does: a map's stores. */
async function opened(data: string, keys: string, root: string): Promise<{ store: (name: string) => Promise<Sql>; done: () => void }> {
  const dir = join(data, "postgres");
  const key = databaseKey(data, keys, root);
  const done = unlock(dir, () => new EncryptedFs(dir, key));
  return { store: mapAt({ dir }), done };
}

/** Writes what the open database holds in memory to its files, so the files can be searched. */
async function flushed(data: string): Promise<void> {
  const s = await mapAt({ dir: join(data, "postgres") })("graph");
  await s.exec("CHECKPOINT");
  await s.close();
}

const STORES = ["postgres", "vault.sqlite"];

test("forget: the item's content, its links' and the chosen reasons are gone from every store's pages, the free ones and the write-ahead log too", async () => {
  const home = mkdtempSync(join(tmpdir(), "forget-"));
  const data = join(home, "maps", "m");
  const keys = join(home, "keys");
  const root = randomBytes(32).toString("hex");
  try {
    const h = await setup(data, keys, root);
    await h.ok(h.write([["+", "w1", "type", "work"], ["+", "w1", "title", SECRET], ["+", "w1", "status", "todo"], ["+", "w1", "note", NOTE]], WHY));
    await h.ok(h.write([["+", "w2", "type", "work"], ["+", "w2", "title", "Other work"], ["+", "w2", "status", "todo"], ["+", "w2", "note", KEPT]]));
    await h.ok(h.write([["+", "l1", "type", "relates"], ["+", "l1", "from", "w2"], ["+", "l1", "to", "w1"], ["+", "l1", "note", `tied to ${SECRET}`]], "tie them"));
    // A title changed: the old one stays in the log, sealed with the item's key.
    await h.ok(h.write([["-", "w1", "title", SECRET], ["+", "w1", "title", `${SECRET} (revised)`]], `the w1 title was short`));
    const status = await h.ok(h.write([["-", "w1", "status", "todo"], ["+", "w1", "status", "doing"]], "begun"));

    const vaultKey = keyFor(data, keys, root, "vault.sqlite");
    const dbk = databaseKey(data, keys, root);
    const holds = (needle: string | Buffer) => STORES.filter((s) => (s === "postgres" ? database(data, dbk) : pages(join(data, s), vaultKey)).includes(needle));
    await flushed(data);
    // Before: the database holds the content in clear inside its encrypted files; nothing is in clear on disk.
    assert.ok(holds(SECRET).includes("postgres"), "the decryption reads the files: the database holds the title before");
    for (const f of filesOf(join(data, "postgres"))) assert.ok(!readFileSync(f).includes(SECRET), `${f} holds the title in clear`);
    // The journal's sealed forms of w1's title, and the wrapped key, as their bytes sit in the stores.
    const j0 = await Journal.open({ dir: join(data, "postgres") }, { sealed: true });
    const sealedTitle = (await j0.get("c1"))!.facts.find((f) => f[2] === "title")![3] as unknown as { $c: string };
    const sealedWhy = (await j0.get("c1"))!.header.reason as unknown as { $c: string };
    await j0.close();
    assert.ok(holds(sealedTitle.$c).includes("postgres"));
    const vdb = openStore(join(data, "vault.sqlite"), { key: vaultKey, readOnly: true });
    const wrapped = (vdb.prepare("SELECT wrapped FROM keys WHERE id = 'w1'").get() as { wrapped: string }).wrapped;
    vdb.close();
    assert.ok(holds(JSON.parse(wrapped).c).includes("vault.sqlite"));

    // What would go and stay, and the reasons that name it: by id or by title.
    const plan = (await h.ok(h.call<Json>("history.forgetting", { item: "w1" }))).output as any;
    assert.deepEqual(plan.goes.map((g: any) => `${g.id}.${g.field}`).sort(), ["l1.note", "w1.note", "w1.title"]);
    assert.ok(plan.stays.some((s: any) => s.id === "w1" && s.field === "status"));
    assert.deepEqual(plan.links.map((l: any) => l.id), ["l1"]);
    assert.deepEqual(plan.mentions.items.map((m: any) => m.id).sort(), ["c4"], "the reason naming w1 by id");
    // An agent alone can't forget.
    await h.refused(h.call(FORGET, { item: "w1" }, { of: "agent" }), CODES.authority);

    const done = await h.ok(h.call<Json>(FORGET, { item: "w1", sets: ["c1", "c4"] }, { reason: "asked to be forgotten" }));
    assert.deepEqual(done.output, { item: "w1", fields: 3, links: 1, sets: 2 } as unknown as Json);
    const forgetSet = done.change!;

    // The graph: content gone, structure kept.
    const [w1] = await h.read.get(["w1"]);
    assert.deepEqual(w1!.fields, { status: "doing", forgotten: true });
    const [l1] = await h.read.get(["l1"]);
    assert.deepEqual(l1!.fields, { from: "w2", to: "w1" });

    // Every store, decrypted, page by page, free pages and the write-ahead log too: no plaintext, no sealed form, no key.
    await flushed(data);
    for (const needle of [SECRET, NOTE, WHY, sealedTitle.$c, sealedWhy.$c, JSON.parse(wrapped).c]) {
      assert.deepEqual(holds(needle), [], `${needle.slice(0, 24)}: still held while open`);
    }
    // What was not forgotten is still there: the check reads what it should.
    assert.ok(holds(KEPT).includes("postgres"));

    // Reads give digests.
    const first = (await h.ok(h.call<any>("history.get", { change: "c1" }))).output;
    assert.ok(isDigest(first.facts.find((f: Fact) => f[2] === "title")[3]));
    assert.ok(isDigest(first.header.reason), "the chosen set's reason is forgotten");
    assert.equal(first.facts.find((f: Fact) => f[2] === "status")[3], "todo", "clear fields stay");
    const other = (await h.ok(h.call<any>("history.get", { change: "c2" }))).output;
    assert.equal(other.facts.find((f: Fact) => f[2] === "note")[3], KEPT);
    const tie = (await h.ok(h.call<any>("history.get", { change: "c3" }))).output;
    assert.equal(tie.header.reason, "tie them", "a set not chosen keeps its reason");
    assert.ok(isDigest(tie.facts.find((f: Fact) => f[2] === "note")[3]));
    const since = (await h.ok(h.call<any>("history.since", {}))).output;
    assert.ok(!JSON.stringify(since).includes(SECRET));
    const kept = await h.read.since({ limit: 500 });
    assert.ok(!JSON.stringify(kept).includes(SECRET) && !JSON.stringify(kept).includes(WHY), "the graph's kept sets are digested");

    // Undo: refused where it would write a forgotten value back, the forget's own set included; a clear-field undo applies.
    const r1 = await h.refused(h.call("history.undo", { change: "c1" }), CODES.forgotten);
    assert.ok(JSON.stringify(r1.detail).includes("title"));
    await h.refused(h.call("history.undo", { change: forgetSet }), CODES.forgotten);
    await h.ok(h.call("history.undo", { change: status.change! }));
    // Writing a sealed field of a forgotten item (or link) is refused before the journal; a clear one is not.
    await h.refused(h.write([["+", "w1", "title", "back again"]]), CODES.forgotten);
    await h.refused(h.write([["+", "l1", "note", "again"]]), CODES.forgotten);
    await h.refused(h.write([["-", "w1", "forgotten", true]]), CODES.forgotten);
    await h.ok(h.write([["-", "w1", "status", "todo"], ["+", "w1", "status", "done"]]));
    // Forgotten once.
    await h.refused(h.call(FORGET, { item: "w1" }), CODES.forgotten);

    // The log still replays to the graph.
    const v = (await h.ok(h.call<any>("history.verify", {}))).output;
    assert.equal(v.differ, 0, JSON.stringify(v.examples));
    assert.equal(v.broken, 0);
    assert.deepEqual(h.errors, []);

    await h.stop();
    for (const needle of [SECRET, NOTE, WHY, sealedTitle.$c, JSON.parse(wrapped).c]) assert.deepEqual(holds(needle), [], `${needle.slice(0, 24)}: held after closing`);
    // Restarted: the same, and verify still passes.
    const again = await setup(data, keys, root);
    const v2 = (await again.ok(again.call<any>("history.verify", {}))).output;
    assert.equal(v2.differ, 0, JSON.stringify(v2.examples));
    await again.stop();
  } finally {
    clean(home);
  }
});

test("forget: a crash between its set and its keys is finished on the next start", async () => {
  const home = mkdtempSync(join(tmpdir(), "forget-"));
  const data = join(home, "maps", "m");
  const keys = join(home, "keys");
  const root = randomBytes(32).toString("hex");
  try {
    const h = await setup(data, keys, root);
    await h.ok(h.write([["+", "w1", "type", "work"], ["+", "w1", "title", SECRET], ["+", "w1", "status", "todo"]], WHY));
    const graphForget = h.rt.root.get<GraphForget>("graph.forget");
    await assert.rejects(graphForget.forget([]), /Only history/, "graph.forget is history's alone");
    await h.stop();

    // The stores as a crash between the forget's commit and its keys leaves them: the set in the graph and the
    // journal, the item marked, the chosen sets kept as pending; no key destroyed, nothing digested.
    const db = await opened(data, keys, root);
    const g = await db.store("graph");
    const [row] = await g.query<{ fields: Record<string, Json> }>(`SELECT fields FROM ${g.t("items")} WHERE id = 'w1'`);
    const fields = { ...row!.fields };
    delete fields.title;
    fields.forgotten = true;
    await g.query(`UPDATE ${g.t("items")} SET fields = $1::json WHERE id = 'w1'`, [JSON.stringify(fields)]);
    const j = await Journal.open(await db.store("history"), { sealed: true });
    const c1 = (await j.get("c1"))!;
    const title = c1.facts.find((f) => f[2] === "title")![3];
    await j.record({
      id: "c2",
      seq: 2,
      committed: new Date().toISOString(),
      header: { ...c1.header, action: FORGET, reason: "forget it" },
      facts: [["-", "w1", "title", title], ["+", "w1", "forgotten", true]],
    });
    await j.forgetting("w1", ["c1"]);
    await j.close();
    // The graph's seq and kept sets as the commit left them.
    await g.query(`INSERT INTO ${g.t("changes")} (seq, body) VALUES (2, $1::json)`, [
      JSON.stringify({ id: "c2", seq: 2, committed: new Date().toISOString(), header: { ...c1.header, action: FORGET, reason: "forget it" }, facts: [["-", "w1", "title", SECRET], ["+", "w1", "forgotten", true]] }),
    ]);
    await g.query(`UPDATE ${g.t("meta")} SET value = 2 WHERE key = 'seq'`);
    await g.close();
    db.done();

    const again = await setup(data, keys, root);
    assert.deepEqual(await again.rt.root.get<VaultForgotten>("vault.forgotten").has(["w1", "c1"]).then((x) => x.sort()), ["c1", "w1"], "the keys are destroyed on start");
    const first = (await again.ok(again.call<any>("history.get", { change: "c1" }))).output;
    assert.ok(isDigest(first.facts.find((f: Fact) => f[2] === "title")[3]));
    assert.ok(isDigest(first.header.reason));
    const kept = await again.read.since({ limit: 500 });
    assert.ok(!JSON.stringify(kept).includes(SECRET), "the graph's kept sets are digested on start");
    const v = (await again.ok(again.call<any>("history.verify", {}))).output;
    assert.equal(v.differ, 0, JSON.stringify(v.examples));
    await again.refused(again.call("history.undo", { change: "c2" }), CODES.forgotten);
    await flushed(data);
    await again.stop();
    assert.ok(!database(data, databaseKey(data, keys, root)).includes(SECRET), "the database after resume");
    // Nothing left pending.
    const db2 = await opened(data, keys, root);
    const j2 = await Journal.open(await db2.store("history"), { sealed: true });
    assert.deepEqual(await j2.pendingForgets(), []);
    await j2.close();
    db2.done();
  } finally {
    clean(home);
  }
});

test("forget: a pending forget whose set never committed is dropped on start, and nothing is forgotten", async () => {
  const home = mkdtempSync(join(tmpdir(), "forget-"));
  const data = join(home, "maps", "m");
  const keys = join(home, "keys");
  const root = randomBytes(32).toString("hex");
  try {
    const h = await setup(data, keys, root);
    await h.ok(h.write([["+", "w1", "type", "work"], ["+", "w1", "title", SECRET], ["+", "w1", "status", "todo"]]));
    await h.stop();
    const db = await opened(data, keys, root);
    const j = await Journal.open(await db.store("history"), { sealed: true });
    await j.forgetting("w1", []);
    await j.close();
    db.done();
    const again = await setup(data, keys, root);
    assert.deepEqual(await again.rt.root.get<VaultForgotten>("vault.forgotten").has(["w1"]), []);
    const [w1] = await again.read.get(["w1"]);
    assert.equal(w1!.fields.title, SECRET);
    await again.stop();
    const db2 = await opened(data, keys, root);
    const j2 = await Journal.open(await db2.store("history"), { sealed: true });
    assert.deepEqual(await j2.pendingForgets(), []);
    await j2.close();
    db2.done();
  } finally {
    clean(home);
  }
});

test("forget view: the confirm's lines group what goes and stays by item; only the title typed again confirms", async () => {
  const { planLines, confirmed } = await import("../plugins/history/forget-view.ts");
  const lines = planLines({
    item: { id: "w1", type: "work", title: "T" },
    goes: [{ id: "w1", field: "title" }, { id: "w1", field: "note" }, { id: "l1", field: "note" }],
    stays: [{ id: "w1", field: "type" }, { id: "w1", field: "status" }, { id: "l1", field: "from" }],
    links: [{ id: "l1", type: "part_of", from: "w1", to: "w2" }],
  });
  assert.deepEqual(lines.goes, ["this item: title, note", "link part of: note"]);
  assert.deepEqual(lines.stays, ["this item: type, status", "link part of: from"]);
  assert.ok(confirmed("  settlement   owed ", "Settlement owed"));
  assert.ok(!confirmed("", ""));
  assert.ok(!confirmed("Settlement", "Settlement owed"));
});
