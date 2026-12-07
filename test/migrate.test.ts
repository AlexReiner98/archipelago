/**
 * Moving a map kept in SQLite files into its Postgres database, encrypted
 * at rest (spec/vault.md, Migration; plugins/vault/migrate.ts): a map made
 * in the SQLite layouts (in clear, and encrypted with its store keys),
 * moved, checked as before, searched for its content in every file of the
 * database, and its SQLite files kept apart until the person deletes them.
 *
 * The history, schema and sync plugins give their own movers
 * (`fromSqlite` in `plugins/<plugin>/move.ts`); here the journal is a
 * stand-in, moved and checked by hooks the test gives, so the move itself
 * is what is tested. The graph is moved by its real mover.
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Json } from "../spec/common.ts";
import { openStore, type Db } from "../runtime/sqlite.ts";
import { Store } from "../plugins/graph/store.ts";
import { storeKey } from "../plugins/vault/crypto.ts";
import { dbKey, openMap, type MapDb } from "../plugins/vault/db.ts";
import { Keys, unmovedMap } from "../plugins/vault/index.ts";
import { MIGRATING, openChain, rootKey, type Chain } from "../plugins/vault/keys.ts";
import { check, DATABASE, KEPT, linesOf, migrate, type Checked, type MoveHooks } from "../plugins/vault/migrate.ts";
import { folderState } from "../plugins/vault/pgfs.ts";
import { recordCodec } from "../plugins/vault/records.ts";
import { ExchangeStore, runSealer } from "../plugins/exchange/index.ts";
import type { VaultForget, VaultSeal } from "../spec/vault.ts";

const SECRET = "Settlement owed to Pat Client";
const NOTE = "The account number is in the drawer";
const EXCH = "Exchanged note about the settlement";

/** The graph's SQLite layout before it moved to Postgres. */
const GRAPH_SQLITE = `
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE items (n INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, type TEXT, src TEXT, dst TEXT, fields TEXT NOT NULL);
CREATE TABLE changes (seq INTEGER PRIMARY KEY, body TEXT NOT NULL);
CREATE TABLE seen (id TEXT PRIMARY KEY, type TEXT NOT NULL);
`;

type F = [string, string, string, Json];

/** The sets the map was made by, and the items they make. */
const SETS: F[][] = [
  [["+", "w1", "type", "work"], ["+", "w1", "title", "Draft"], ["+", "w1", "note", NOTE]],
  [["-", "w1", "title", "Draft"], ["+", "w1", "title", SECRET]],
  [["+", "p1", "type", "person"], ["+", "p1", "title", "Pat"]],
  [["+", "l1", "type", "about"], ["+", "l1", "from", "w1"], ["+", "l1", "to", "p1"]],
];

/** A map in the SQLite layouts in `data`: its graph and a journal, each with `keyOf`'s key or in clear. */
function sqliteMap(data: string, keyOf: (store: string) => string | undefined = () => undefined): void {
  mkdirSync(data, { recursive: true });
  const open = (name: string): Db => {
    const key = keyOf(name);
    return openStore(join(data, name), key ? { key } : {});
  };
  const items = new Map<string, Record<string, Json>>();
  for (const set of SETS) {
    for (const [op, id, field, value] of set) {
      const it = items.get(id) ?? {};
      if (op === "+") it[field] = value;
      else delete it[field];
      items.set(id, it);
    }
  }
  const g = open("graph.sqlite");
  g.exec(GRAPH_SQLITE);
  g.prepare("INSERT INTO meta (key, value) VALUES ('seq', ?)").run(String(SETS.length));
  for (const [id, f] of items) {
    const { type, from, to } = f as { type: string; from?: string; to?: string };
    g.prepare("INSERT INTO items (id, type, src, dst, fields) VALUES (?, ?, ?, ?, ?)").run(id, type, from ?? null, to ?? null, JSON.stringify(f));
    g.prepare("INSERT INTO seen (id, type) VALUES (?, ?)").run(id, type);
  }
  SETS.forEach((facts, i) => g.prepare("INSERT INTO changes (seq, body) VALUES (?, ?)").run(i + 1, JSON.stringify({ seq: i + 1, facts })));
  g.close();
  const j = open("history.sqlite");
  j.exec("CREATE TABLE entries (seq INTEGER PRIMARY KEY, facts TEXT NOT NULL)");
  SETS.forEach((facts, i) => j.prepare("INSERT INTO entries (seq, facts) VALUES (?, ?)").run(i + 1, JSON.stringify(facts)));
  j.close();
}

/** A stand-in journal's mover and check: its entries into the history schema; the log replayed and compared with the moved graph. */
const hooks: MoveHooks = {
  exchange: false,
  movers: {
    "history.sqlite": async (old, sql) => {
      await sql.exec(`CREATE TABLE ${sql.t("entries")} (seq bigint PRIMARY KEY, facts json NOT NULL)`);
      for (const r of old.prepare("SELECT seq, facts FROM entries ORDER BY seq").all() as { seq: number; facts: string }[]) {
        await sql.query(`INSERT INTO ${sql.t("entries")} (seq, facts) VALUES ($1, $2::json)`, [r.seq, r.facts]);
      }
    },
  },
  async verify(db: MapDb): Promise<Checked> {
    const h = await db.store("history");
    const rows = await h.query<{ facts: F[] }>(`SELECT facts FROM ${h.t("entries")} ORDER BY seq`);
    const log = new Map<string, Record<string, Json>>();
    for (const { facts } of rows) {
      for (const [op, id, field, value] of facts) {
        const it = log.get(id) ?? {};
        if (op === "+") it[field] = value;
        else if (JSON.stringify(it[field]) === JSON.stringify(value)) delete it[field];
        log.set(id, it);
      }
    }
    const store = await Store.open(await db.store("graph"));
    const got = await store.get([...log.keys()]);
    let differ = 0;
    [...log.values()].forEach((f, k) => {
      const it = got[k];
      const table = it ? { type: it.type, ...it.fields } : {};
      if (JSON.stringify(Object.entries(f).sort()) !== JSON.stringify(Object.entries(table).sort())) differ++;
    });
    const counts = await store.counts();
    await store.close();
    return { sets: rows.length, items: log.size, differ, tables: counts.items };
  },
};

/** Every file in a folder, its bytes. */
const files = (dir: string) =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => ({ file: join(e.parentPath, e.name), bytes: readFileSync(join(e.parentPath, e.name)) }));

const clean = (dir: string) => {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  } catch {}
};

function place() {
  const home = mkdtempSync(join(tmpdir(), "migrate-"));
  const data = join(home, "maps", "m");
  const keys = join(home, "keys");
  const root = rootKey({ keys, given: randomBytes(32).toString("hex") });
  return { home, data, keys, root };
}

/** The moved map's database, opened with its key, and its graph's items. */
async function moved(data: string, keys: string, root: ReturnType<typeof rootKey>): Promise<{ chain: Chain; db: MapDb; items: Map<string, Json> }> {
  const chain = openChain({ data, keys, root, create: false });
  const db = await openMap(join(data, DATABASE), dbKey(chain.dataKey, chain.map));
  const store = await Store.open(await db.store("graph"));
  const got = await store.get(["w1", "p1", "l1"]);
  const items = new Map<string, Json>(got.map((it, k) => [["w1", "p1", "l1"][k]!, it as unknown as Json]));
  await store.close();
  return { chain, db, items };
}

test("migrate: a map kept in SQLite in clear moves into its database, checks as before, holds nothing in clear, and its SQLite files are kept apart", async () => {
  const { home, data, keys, root } = place();
  try {
    sqliteMap(data);
    writeFileSync(join(data, "exchange.jsonl"), [JSON.stringify({ kind: "note", text: EXCH }), ""].join("\n"));
    assert.match(unmovedMap(data)!, /npm run vault -- migrate --data/, "the vault refuses to serve it until it is moved");
    const lines: string[] = [];
    const done = await migrate({ data, keys, root, hooks, say: (l) => lines.push(l) });
    assert.deepEqual(done.checked, { sets: 4, items: 3, differ: 0, tables: 3 });
    assert.deepEqual(done.moved, ["graph.sqlite", "history.sqlite"]);
    assert.equal(done.keptInClear, true);
    assert.equal(unmovedMap(data), undefined);
    assert.equal(folderState(join(data, DATABASE)), "encrypted");
    assert.ok(!existsSync(join(data, MIGRATING)));
    // The SQLite files are kept, as they were, until the person deletes them.
    for (const f of ["graph.sqlite", "history.sqlite", "exchange.jsonl", "README.txt"]) assert.ok(existsSync(join(data, KEPT, f)), f);
    assert.ok(!existsSync(join(data, "graph.sqlite")));
    // Nothing the map says is in clear in its database, its vault or its exchange.
    for (const { file, bytes } of files(data).filter((f) => !f.file.includes(`${join(data, KEPT)}`))) {
      for (const needle of [SECRET, NOTE, EXCH]) assert.ok(!bytes.includes(needle), `${needle} in clear in ${file}`);
    }
    const { chain, db, items } = await moved(data, keys, root);
    assert.equal((items.get("w1") as { fields: { title: string } }).fields.title, SECRET);
    assert.equal((items.get("l1") as { from: string }).from, "w1");
    // The graph goes on where it was: its seq, and its items' numbers.
    const g = await db.store("graph");
    assert.deepEqual(await g.query(`SELECT value FROM ${g.t("meta")} WHERE key = 'seq'`), [{ value: 4 }]);
    const store = await Store.open(g);
    const next = await store.apply({ facts: [["+", "x1", "type", "work"]] } as never);
    assert.equal((next as { seq: number }).seq, 5);
    await store.close();
    // The exchange was sealed a record a line with its store key.
    const codec = recordCodec(storeKey(chain.dataKey, chain.map, "exchange.jsonl").toString("hex"), "exchange.jsonl", join(data, "exchange.jsonl"));
    assert.equal(JSON.parse(codec.decode([...linesOf(join(data, "exchange.jsonl"))][0]!)).text, EXCH);
    await db.close();
    // Run again, it is refused: the database is there.
    await assert.rejects(migrate({ data, keys, root, hooks }), /has its Postgres database already/);
  } finally {
    clean(home);
  }
});

test("migrate: a map encrypted in SQLite moves with its own keys, and its vault's keys stay a store apart", async () => {
  const { home, data, keys, root } = place();
  try {
    const chain = openChain({ data, keys, root, create: true });
    const keyOf = (s: string) => storeKey(chain.dataKey, chain.map, s).toString("hex");
    sqliteMap(data, keyOf);
    openStore(join(data, "vault.sqlite"), { key: keyOf("vault.sqlite") }).close();
    const done = await migrate({ data, keys, root, hooks });
    assert.equal(done.map, chain.map, "the same map, the same data key");
    assert.equal(done.keptInClear, false);
    assert.deepEqual(done.checked, { sets: 4, items: 3, differ: 0, tables: 3 });
    assert.ok(existsSync(join(data, "vault.sqlite")), "the item keys stay beside the map, apart from its database");
    const { db, items } = await moved(data, keys, root);
    assert.equal((items.get("w1") as { fields: { title: string } }).fields.title, SECRET);
    await db.close();
  } finally {
    clean(home);
  }
});

test("migrate: a sealed journal is checked with its values opened, as history.verify opens them: the graph holds them in clear", () => {
  const { home, data, keys, root } = place();
  try {
    const chain = openChain({ data, keys, root, create: true });
    const keyOf = (s: string) => storeKey(chain.dataKey, chain.map, s).toString("hex");
    sqliteMap(data, keyOf);
    // The journal sealed as a map's first load under encryption at rest seals it: titles and notes with their item's key,
    // a retraction naming the very sealed form it removes.
    const vault = new Keys(chain.map, chain.dataKey, join(data, "vault.sqlite"));
    const forms = new Map<string, Json>();
    const sealed = (id: string, field: string, value: Json): Json => {
      if (field !== "title" && field !== "note") return value;
      const at = JSON.stringify([id, field, value]);
      if (!forms.has(at)) forms.set(at, vault.seal([{ id, field, value }])[0] as unknown as Json);
      return forms.get(at)!;
    };
    const j = openStore(join(data, "history.sqlite"), { key: keyOf("history.sqlite") });
    j.exec("DELETE FROM entries");
    SETS.forEach((facts, i) => j.prepare("INSERT INTO entries (seq, facts) VALUES (?, ?)").run(i + 1, JSON.stringify(facts.map(([op, id, field, value]) => [op, id, field, sealed(id, field, value)]))));
    j.close();
    const journal = openStore(join(data, "history.sqlite"), { readOnly: true, key: keyOf("history.sqlite") });
    const graph = openStore(join(data, "graph.sqlite"), { readOnly: true, key: keyOf("graph.sqlite") });
    try {
      assert.equal(check(journal, graph).differ, 2, "compared in their sealed forms, the sealed items differ");
      assert.deepEqual(check(journal, graph, (places) => vault.open(places as never)), { sets: 4, items: 3, differ: 0, tables: 3 });
      // A value that doesn't open differs.
      const breakW1 = (places: { id: string; field: string; value: Json }[]) => vault.open(places as never).map((o, k) => (places[k]!.id === "w1" && places[k]!.field === "title" ? { broken: true as const } : o));
      assert.equal(check(journal, graph, breakW1).differ, 1);
    } finally {
      journal.close();
      graph.close();
      vault.close();
    }
  } finally {
    clean(home);
  }
});

test("migrate: where the exchange's plugin moves its journal into the database, it does, and the file is kept with the SQLite files", async () => {
  const { home, data, keys, root } = place();
  try {
    sqliteMap(data);
    writeFileSync(join(data, "exchange.jsonl"), JSON.stringify({ kind: "note", text: EXCH }) + "\n");
    const given: { path: string; key: string | undefined }[] = [];
    const done = await migrate({
      data,
      keys,
      root,
      hooks: {
        ...hooks,
        exchange: async (path, key, sql) => {
          given.push({ path, key });
          await sql.exec(`CREATE TABLE ${sql.t("events")} (line text)`);
          for (const line of linesOf(path)) await sql.query(`INSERT INTO ${sql.t("events")} VALUES ($1)`, [line]);
          return 1;
        },
      },
    });
    assert.deepEqual(given, [{ path: join(data, "exchange.jsonl"), key: undefined }], "a map in clear: its journal read with no key");
    assert.equal(done.exchangeMoved, true);
    assert.ok(done.moved.includes("exchange.jsonl"));
    assert.ok(existsSync(join(data, KEPT, "exchange.jsonl")) && !existsSync(join(data, "exchange.jsonl")));
    const { db } = await moved(data, keys, root);
    const ex = await db.store("exchange");
    assert.equal((await ex.query<{ line: string }>(`SELECT line FROM ${ex.t("events")}`))[0]!.line.includes(EXCH), true);
    await db.close();
  } finally {
    clean(home);
  }
});

test("migrate: an encrypted map whose exchange holds runs sealed with their own keys moves them, opened with the map's vault, and they read as before", async () => {
  const { home, data, keys, root } = place();
  try {
    const chain = openChain({ data, keys, root, create: true });
    const keyOf = (s: string) => storeKey(chain.dataKey, chain.map, s).toString("hex");
    sqliteMap(data, keyOf);
    // The running map sealed each run's content under its own key in the vault (plugins/exchange at-rest), and each line with the journal's store key.
    const vault = new Keys(chain.map, chain.dataKey, join(data, "vault.sqlite"));
    const at = (id: string, value: Json) => vault.seal([{ id, field: "exchange.event", value }])[0]!;
    const begin = at("run:r1", { detail: { run: "r1", title: "Settle with Pat", started: "2026-12-01T10:00:00.000Z" } });
    const note = at("run:r1", { text: EXCH });
    vault.close();
    const file = join(data, "exchange.jsonl");
    const codec = recordCodec(keyOf("exchange.jsonl"), "exchange.jsonl", file);
    const lines = [
      { kind: "begin", run: "r1", time: "2026-12-01T10:00:00.000Z", $s: begin },
      { kind: "note", run: "r1", time: "2026-12-01T10:01:00.000Z", $s: note },
      { kind: "end", run: "r1", time: "2026-12-01T10:02:00.000Z" },
    ];
    writeFileSync(file, lines.map((l) => codec.encode(JSON.stringify(l)) + "\n").join(""));

    const { exchange: _, ...real } = hooks;
    const done = await migrate({ data, keys, root, hooks: real });
    assert.equal(done.exchangeMoved, true);

    const { db } = await moved(data, keys, root);
    const k = new Keys(chain.map, chain.dataKey, join(data, "vault.sqlite"));
    const v = { map: async () => chain.map, seal: async (x: never) => k.seal(x), open: async (x: never) => k.open(x), forget: async (ids: string[]) => k.forget(ids) };
    const store = await ExchangeStore.open(await db.store("exchange"), runSealer(v as unknown as VaultSeal, v as unknown as VaultForget));
    assert.equal((await store.info("r1"))?.title, "Settle with Pat");
    const events = (await store.events("r1")).items;
    assert.deepEqual(events.map((e) => e.kind), ["begin", "note", "end"]);
    assert.equal(events[1]!.text, EXCH);
    // Nothing of the run is in clear in the database.
    assert.equal(files(join(data, DATABASE)).filter((f) => f.bytes.includes(EXCH) || f.bytes.includes("Settle with Pat")).length, 0);
    k.close();
    await db.close();
  } finally {
    clean(home);
  }
});

test("migrate: every store's plugin gives its mover (fromSqlite in plugins/<plugin>/move.ts), so none is refused", async () => {
  for (const plugin of ["history", "schema", "sync"]) {
    const mod = (await import(`../plugins/${plugin}/move.ts`)) as { fromSqlite?: unknown };
    assert.equal(typeof mod.fromSqlite, "function", plugin);
  }
});

test("migrate: a check that differs refuses the move and drops its copy", async () => {
  const { home, data, keys, root } = place();
  try {
    sqliteMap(data);
    await assert.rejects(migrate({ data, keys, root, hooks: { ...hooks, verify: async () => ({ sets: 4, items: 3, differ: 1, tables: 3 }) } }), /checks otherwise than the SQLite one/);
    assert.ok(!existsSync(join(data, MIGRATING)));
    assert.ok(existsSync(join(data, "graph.sqlite")));
    assert.equal(folderState(join(data, DATABASE)), "empty");
  } finally {
    clean(home);
  }
});

test("migrate: stopped after its copy, the map doesn't open; run again, it finishes", async () => {
  const { home, data, keys, root } = place();
  try {
    sqliteMap(data);
    await assert.rejects(migrate({ data, keys, root, hooks, stopAt: "ready" }), /stopped after the copy/);
    assert.throws(() => openChain({ data, keys, root }), /move was stopped/);
    const done = await migrate({ data, keys, root, hooks });
    assert.equal(done.finished, true);
    const { db, items } = await moved(data, keys, root);
    assert.equal((items.get("w1") as { fields: { title: string } }).fields.title, SECRET);
    await db.close();
  } finally {
    clean(home);
  }
});

test("migrate: linesOf gives a file's whole lines as a split would, whatever the size of the pieces it reads", () => {
  const home = mkdtempSync(join(tmpdir(), "migrate-lines-"));
  try {
    const file = join(home, "exchange.jsonl");
    // Characters of two, three and four bytes, blank lines, a line ended by \r\n, and a last line no newline ends.
    const text = `{"a":"é"}\n\n{"b":"日本語"}\r\n   \n{"c":"🜂🜂"}\n${"x".repeat(50)}\n{"cut":"sh`;
    writeFileSync(file, text);
    const whole = text.slice(0, text.lastIndexOf("\n") + 1).split("\n").filter((l) => l.trim());
    for (const chunk of [1, 2, 3, 5, 7, 64, 1 << 20]) assert.deepEqual([...linesOf(file, chunk)], whole, `pieces of ${chunk} bytes`);
    writeFileSync(file, "");
    assert.deepEqual([...linesOf(file)], []);
  } finally {
    clean(home);
  }
});
