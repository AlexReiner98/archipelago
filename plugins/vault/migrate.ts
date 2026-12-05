/**
 * Moving a map kept in clear to encryption at rest (spec/vault.md,
 * Migration): `npm run vault -- migrate --data <folder>`, with its server
 * stopped. Run once; stopped anywhere, run it again.
 *
 * 1. Each store is checkpointed (its write-ahead log folded in), and the
 *    log is checked against the graph as `history.verify` does: what it
 *    gave before.
 * 2. A data key is made, and each store is copied into a new file in
 *    `<data>/migrating/`, encrypted with its store key (graph, journal,
 *    schema, sync); the exchange's journal is written again a sealed
 *    record a line; `vault.sqlite` and `vault.json` are made there too.
 * 3. The copies are checked the same way: the same result, or the move is
 *    refused, the copies and the new key deleted, the old files as they
 *    were.
 * 4. `migrating/READY` says the copies are whole. Then each copy replaces
 *    its old file (the old file and its write-ahead log deleted), and the
 *    folder goes. Run again after a stop here, it finishes the switch; a
 *    stop before READY starts again from the old files.
 *
 * While `migrating/` is there the map doesn't open (keys.ts openChain), so
 * it is never half on one layout and half on the other. The journal's
 * content is sealed per item by the history plugin the first time it
 * loads the moved journal (plugins/history/upgrade.ts), when the types
 * that decide what is sealed are known. Node only.
 */
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, renameSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import type { Json } from "../../spec/common.ts";
import { openStore, type Db } from "../../runtime/sqlite.ts";
import { storeKey } from "./crypto.ts";
import { Keys } from "./index.ts";
import { clearStores, MIGRATING, OLD_STORES, openChain, type Root } from "./keys.ts";
import { recordCodec } from "./records.ts";

/** What the log makes against the graph's tables: what `history.verify` counts. */
export interface Checked {
  /** Sets the log holds (a snapshot counts its sets). */
  sets: number;
  /** Items the log makes. */
  items: number;
  /** Of those, how many the graph's tables hold otherwise. */
  differ: number;
  /** Items in the graph's tables. */
  tables: number;
}

export interface Migrated {
  map: string;
  /** The files moved: each store encrypted, the exchange sealed, and the vault's own. */
  files: string[];
  checked: Checked;
  /** A run that only finished the switch a stopped run had begun. */
  finished?: boolean;
}

/** Each store's owner, as each plugin asks for its key. */
const OWNERS: Record<string, string> = { "graph.sqlite": "graph", "history.sqlite": "history", "schema.sqlite": "schema", "sync.sqlite": "sync", "exchange.jsonl": "exchange" };
const EXCHANGE = "exchange.jsonl";

const same = (a: Json | undefined, b: Json | undefined) => JSON.stringify(a) === JSON.stringify(b);

/** How much of a file is read, or written, at a time. */
const CHUNK = 1 << 20;

/**
 * A file's whole lines, each without its newline, read `chunk` bytes at a
 * time; a blank line is left out, and so is a last line no newline ends
 * (one a stop cut short). Exported for its test.
 */
export function* linesOf(file: string, chunk = CHUNK): Generator<string, void, undefined> {
  const fd = openSync(file, "r");
  try {
    const buf = Buffer.alloc(chunk);
    let rest = Buffer.alloc(0);
    for (let n = readSync(fd, buf); n > 0; n = readSync(fd, buf)) {
      const piece = rest.length ? Buffer.concat([rest, buf.subarray(0, n)]) : buf.subarray(0, n);
      let start = 0;
      for (let nl = piece.indexOf(10); nl !== -1; nl = piece.indexOf(10, start)) {
        // Split on the newline byte, so a character of several bytes is never cut.
        const line = piece.toString("utf8", start, nl);
        if (line.trim()) yield line;
        start = nl + 1;
      }
      rest = Buffer.from(piece.subarray(start));
    }
  } finally {
    closeSync(fd);
  }
}

/**
 * The log replayed from a journal's tables (snapshots or its checkpoint,
 * then entries) and compared with a graph's items by id: as
 * `history.verify` does for a journal in clear. Reads only.
 */
export function check(journal: Db, graph: Db): Checked {
  const items = new Map<string, Record<string, Json>>();
  const apply = (facts: [string, string, string, Json][], net = false) => {
    for (const [op, id, field, value] of facts) {
      const it = items.get(id) ?? {};
      if (op === "+") it[field] = value;
      else if (net || same(it[field], value)) delete it[field];
      if (Object.keys(it).length) items.set(id, it);
      else items.delete(id);
    }
  };
  const has = (t: string) => !!journal.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
  let sets = 0;
  const first = has("snapshots") ? (journal.prepare("SELECT min(first) AS f FROM snapshots").get() as { f: number | null }).f : null;
  const begins = first ?? (journal.prepare("SELECT min(seq) AS s FROM entries").get() as { s: number | null }).s ?? 1;
  const cp = begins !== 1 && has("checkpoints") ? (journal.prepare("SELECT n, seq FROM checkpoints ORDER BY n DESC LIMIT 1").get() as { n: number; seq: number } | undefined) : undefined;
  if (cp) {
    for (const r of journal.prepare("SELECT id, fields FROM checkpoint_items WHERE n = ?").all(cp.n) as { id: string; fields: string }[]) items.set(r.id, JSON.parse(r.fields));
  }
  // As the journal's walk: after a checkpoint, the folds that end after it, one it falls inside laid over it.
  if (has("snapshots")) {
    for (const r of journal.prepare("SELECT body FROM snapshots ORDER BY first").all() as { body: string }[]) {
      const body = JSON.parse(r.body) as { facts: [string, string, string, Json][]; count: number; first: number; last: number };
      if (cp && body.last <= cp.seq) continue;
      const across = !!cp && body.first <= cp.seq;
      apply(body.facts, across);
      sets += across ? body.last - cp!.seq : body.count;
    }
  }
  for (let after = cp?.seq ?? 0; ; ) {
    const rows = journal.prepare("SELECT seq, facts FROM entries WHERE seq > ? ORDER BY seq LIMIT 500").all(after) as { seq: number; facts: string }[];
    if (!rows.length) break;
    for (const r of rows) {
      apply(JSON.parse(r.facts));
      sets++;
    }
    after = rows.at(-1)!.seq;
  }
  let differ = 0;
  const one = graph.prepare("SELECT fields FROM items WHERE id = ?");
  for (const [id, log] of items) {
    const row = one.get(id) as { fields: string } | undefined;
    const table = row ? (JSON.parse(row.fields) as Record<string, Json>) : {};
    const fields = new Set([...Object.keys(log), ...Object.keys(table)]);
    if ([...fields].some((f) => !same(log[f], table[f]))) differ++;
  }
  const tables = (graph.prepare("SELECT count(*) AS n FROM items").get() as { n: number }).n;
  return { sets, items: items.size, differ, tables };
}

/** A plain store copied whole into a new file encrypted with `key`: its tables, rows and indexes. */
export function encryptCopy(from: string, to: string, key: string): void {
  rmSync(to, { force: true });
  const db = openStore(to, { key });
  try {
    db.prepare("ATTACH DATABASE ? AS old KEY ''").run(from);
    const objs = db.prepare("SELECT type, name, sql FROM old.sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%'").all() as { type: string; name: string; sql: string }[];
    db.exec("BEGIN IMMEDIATE");
    try {
      const tables = objs.filter((o) => o.type === "table");
      for (const t of tables) db.exec(t.sql);
      for (const t of tables) db.exec(`INSERT INTO main."${t.name.replaceAll('"', '""')}" SELECT * FROM old."${t.name.replaceAll('"', '""')}"`);
      // AUTOINCREMENT's counters, so new rows go on from where they were.
      if (db.prepare("SELECT 1 FROM old.sqlite_master WHERE name = 'sqlite_sequence'").get()) {
        db.exec("DELETE FROM main.sqlite_sequence; INSERT INTO main.sqlite_sequence SELECT * FROM old.sqlite_sequence");
      }
      for (const o of objs.filter((o) => o.type !== "table")) db.exec(o.sql);
      db.exec("COMMIT");
    } catch (err) {
      if (db.inTransaction) db.exec("ROLLBACK");
      throw err;
    }
    db.exec("DETACH DATABASE old");
  } finally {
    db.close();
  }
}

/** The log checked against the graph, from a folder's journal and graph, each with its key or plain. */
function checkFolder(dir: string, keyOf: (store: string) => string | undefined): Checked {
  const open = (store: string) => {
    const file = join(dir, store);
    if (!existsSync(file)) return undefined;
    const key = keyOf(store);
    return openStore(file, { readOnly: true, ...(key ? { key } : {}) });
  };
  const journal = open("history.sqlite");
  const graph = open("graph.sqlite");
  try {
    if (!graph) return { sets: 0, items: 0, differ: 0, tables: 0 };
    if (!journal) return { sets: 0, items: 0, differ: 0, tables: (graph.prepare("SELECT count(*) AS n FROM items").get() as { n: number }).n };
    return check(journal, graph);
  } finally {
    journal?.close();
    graph?.close();
  }
}

/** The files a finished copy moves, in order: the stores, the exchange, the vault's store, and vault.json last. */
function finish(data: string, files: string[]): void {
  const stage = join(data, MIGRATING);
  for (const f of files) {
    const from = join(stage, f);
    if (!existsSync(from)) continue;
    // The old file's write-ahead log was folded in before the copy: it goes, so it is never read against the new file.
    for (const x of [`${f}-wal`, `${f}-shm`]) rmSync(join(data, x), { force: true });
    renameSync(from, join(data, f));
  }
  rmSync(stage, { recursive: true, force: true });
}

/**
 * Moves the map in `data` to encryption at rest, or finishes a move that
 * was stopped. Refused for a folder already encrypted, and for one a
 * server holds (`busy` says so).
 */
export function migrate(opts: { data: string; keys: string; root: Root; busy?: () => string | undefined; say?: (line: string) => void; stopAt?: "ready" }): Migrated {
  const { data, keys, root } = opts;
  const say = opts.say ?? (() => {});
  const stage = join(data, MIGRATING);
  const ready = join(stage, "READY");
  const busy = opts.busy?.();
  if (busy) throw new Error(`migrate: ${busy}; stop it first`);
  if (existsSync(ready)) {
    const r = JSON.parse(readFileSync(ready, "utf8")) as Migrated;
    finish(data, r.files);
    say(`map ${r.map}: the move a stopped run began is finished.`);
    return { ...r, finished: true };
  }
  if (existsSync(stage)) {
    // A run stopped before its copies were whole: they go, and their key, and it starts again from the old files.
    abandon(data, keys);
    say("a move stopped before its copies were whole was dropped: starting again from the files in clear.");
  }
  const clear = clearStores(data);
  if (!clear.length) {
    throw new Error(existsSync(join(data, "vault.json")) ? `migrate: ${data} is encrypted at rest already` : `migrate: ${data} holds no map kept in clear`);
  }
  // Each store's write-ahead log folded into its file, so the file is the whole store.
  for (const s of clear) {
    const db = openStore(join(data, s));
    db.pragma("wal_checkpoint(TRUNCATE)");
    db.close();
  }
  const before = checkFolder(data, () => undefined);
  say(`checked in clear: the log holds ${before.sets} sets making ${before.items} items, ${before.differ} differing from the tables.`);

  mkdirSync(stage, { recursive: true });
  let chain: ReturnType<typeof openChain> | undefined;
  try {
    chain = openChain({ data: stage, keys, root, create: true });
    const keyOf = (store: string) => storeKey(chain!.dataKey, chain!.map, store).toString("hex");
    const files: string[] = [];
    for (const s of OLD_STORES.filter((s) => existsSync(join(data, s)))) {
      encryptCopy(join(data, s), join(stage, s), keyOf(s));
      files.push(s);
    }
    const ex = join(data, EXCHANGE);
    if (existsSync(ex)) {
      const sealed = join(stage, EXCHANGE);
      const codec = recordCodec(keyOf(EXCHANGE), EXCHANGE, sealed);
      // A line at a time, never the whole journal in memory: one kept for long passes the longest string node makes.
      // Up to the last whole line, as a copy of the map takes it.
      const out = openSync(sealed, "w");
      try {
        let batch = "";
        for (const line of linesOf(ex)) {
          batch += codec.encode(line) + "\n";
          if (batch.length >= CHUNK) {
            writeSync(out, batch);
            batch = "";
          }
        }
        if (batch) writeSync(out, batch);
      } finally {
        closeSync(out);
      }
      // Read back: every record opens to the line it was.
      const was = linesOf(ex);
      const back = linesOf(sealed);
      try {
        for (;;) {
          const a = was.next();
          const b = back.next();
          if (a.done && b.done) break;
          if (a.done || b.done || codec.decode(b.value) !== a.value) throw new Error("migrate: the sealed exchange journal doesn't read back as it was: nothing was moved");
        }
      } finally {
        was.return(undefined);
        back.return(undefined);
      }
      files.push(EXCHANGE);
    }
    const vault = new Keys(chain.map, chain.dataKey, join(stage, "vault.sqlite"));
    for (const f of files) vault.store(f, OWNERS[f]!);
    vault.close();
    files.push("vault.sqlite", "vault.json");

    const after = checkFolder(stage, (s) => (s === EXCHANGE ? undefined : keyOf(s)));
    if (!same(before as unknown as Json, after as unknown as Json)) {
      throw new Error(`migrate: the encrypted copies check otherwise than the stores in clear (${JSON.stringify(before)} against ${JSON.stringify(after)}): nothing was moved`);
    }
    const done: Migrated = { map: chain.map, files, checked: after };
    writeFileSync(ready, JSON.stringify(done) + "\n");
    // A test stops here, as a crash between the copies and the switch would.
    if (opts.stopAt === "ready") throw new Error("migrate: stopped after the copies (a test)");
    finish(data, files);
    say(`map ${chain.map}: ${files.join(", ")} encrypted at rest; the files in clear and their write-ahead logs deleted.`);
    return done;
  } catch (err) {
    if (!existsSync(ready)) abandon(data, keys);
    throw err;
  } finally {
    chain?.dataKey.fill(0);
  }
}

/** A move's copies taken away, and the data key made for them: the old files stay as they were. */
function abandon(data: string, keys: string): void {
  const stage = join(data, MIGRATING);
  try {
    const { map } = JSON.parse(readFileSync(join(stage, "vault.json"), "utf8")) as { map: string };
    rmSync(join(keys, `${map}.json`), { force: true });
  } catch {}
  rmSync(stage, { recursive: true, force: true });
}
