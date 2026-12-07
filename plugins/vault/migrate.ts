/**
 * Moving a map kept in SQLite files into its Postgres database, encrypted
 * at rest (spec/vault.md, Migration): `npm run vault -- migrate --data
 * <folder>`, with its server stopped. Run once; stopped anywhere, run it
 * again.
 *
 * 1. Each SQLite store (graph, history, schema, sync; in clear, or
 *    encrypted with its store key) has its write-ahead log folded in, and
 *    the log is checked against the graph as `history.verify` does: what it
 *    gives before.
 * 2. The map's chain is read (or, for a map kept in clear, made), and its
 *    database is built in `<data>/migrating/postgres`, encrypted with the
 *    database key (pgfs.ts). Each store's rows are moved into its schema by
 *    its plugin's mover (`fromSqlite` in `plugins/<plugin>/move.ts`; the
 *    graph's is here), which keeps every seq, id and order. The vault's own
 *    keys (`vault.sqlite`) stay a store apart, copied as they are.
 * 3. The moved map is checked by `history.verify`, run by the plugins on
 *    the new database: the same sets, items and differences as before, or
 *    the move is refused and its copy dropped, the SQLite files as they
 *    were.
 * 4. `migrating/READY` says the copy is whole. Then the database goes into
 *    place (`<data>/postgres`), and the SQLite files are moved, as they are,
 *    to `<data>/sqlite/`: kept until the person deletes them. A run after a
 *    stop here finishes the switch; a stop before READY starts again.
 *
 * While `migrating/` is there the map doesn't open (keys.ts openChain).
 * Node only.
 */
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, readSync, renameSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import type { Json } from "../../spec/common.ts";
import type { ActionInvoke } from "../../spec/action.ts";
import type { Digest, Place, Sealed } from "../../spec/vault.ts";
import { inClear, openStore, type Db } from "../../runtime/sqlite.ts";
import type { Sql } from "../../runtime/store.ts";
import { Runtime, type Plugin } from "../../runtime/core.ts";
import { Loader, type Entry } from "../../runtime/loader.ts";
import { storeKey } from "./crypto.ts";
import { dbKey, openMap, type MapDb } from "./db.ts";
import { Keys } from "./index.ts";
import { MIGRATING, OLD_STORES, openChain, type Chain, type Root } from "./keys.ts";
import { folderState } from "./pgfs.ts";
import { recordCodec } from "./records.ts";

/** Opens values sealed in the journal, as the vault's keys do (Keys.open): its value, its digest where forgotten, or broken. */
export type Opener = (places: { id: string; field: string; value: Json }[]) => ({ value: Json } | { digest: unknown } | { broken: true })[];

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
  /** The SQLite stores moved into the database. */
  moved: string[];
  checked: Checked;
  /** Where the SQLite files are kept, until the person deletes them. */
  kept: string;
  /** Whether those files hold the map in clear (a map written before encryption at rest). */
  keptInClear: boolean;
  /** Whether the exchange's journal moved into the database (its plugin's `fromFile`), so its file is kept with the SQLite files. */
  exchangeMoved?: boolean;
  /** A run that only finished the switch a stopped run had begun. */
  finished?: boolean;
}

/** Moves one SQLite store's rows into its schema of the map's database (after its own layout is made), keeping every seq, id and order. */
export type Mover = (old: Db, sql: Sql) => Promise<void>;

/** What a move can be given instead of the plugins' own: for tests. */
export interface MoveHooks {
  /** Movers by store file, over the plugins'. */
  movers?: Partial<Record<string, Mover>>;
  /** The exchange's mover, over its plugin's; `false`: none, the journal stays a file. */
  exchange?: FileMover | false;
  /** The check after, over `history.verify`. */
  verify?: (db: MapDb, chain: Chain, stage: string, root: Root, keys: string) => Promise<Checked>;
}

/** Each SQLite store: its schema in the map's database, and the plugin that moves it. */
const STORES: Record<string, { schema: string; plugin: string }> = {
  "graph.sqlite": { schema: "graph", plugin: "graph" },
  "history.sqlite": { schema: "history", plugin: "history" },
  "schema.sqlite": { schema: "schema", plugin: "schema" },
  "sync.sqlite": { schema: "sync", plugin: "sync" },
};
const EXCHANGE = "exchange.jsonl";
const VAULT = "vault.sqlite";
/** Where the SQLite files go once the map is moved, kept until the person deletes them. */
export const KEPT = "sqlite";
/** The map's database folder, in its data folder (app/tree.ts). */
export const DATABASE = "postgres";

const same = (a: Json | undefined, b: Json | undefined) => JSON.stringify(a) === JSON.stringify(b);

/** How much of a file is read, or written, at a time. */
const CHUNK = 1 << 20;
/** Rows moved a statement at a time. */
const BATCH = 500;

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
 * The log replayed from a SQLite journal's tables (snapshots or its
 * checkpoint, then entries) and compared with a SQLite graph's items by id:
 * as `history.verify` does. Reads only. A sealed journal is replayed in its
 * sealed forms (a retraction names the very form it removes), and `open`,
 * the map's vault keys, opens each value the log ends with before it is
 * compared, as `history.verify` opens them: a forgotten one (its digest)
 * counts as the field removed, one that doesn't open differs.
 */
export function check(journal: Db, graph: Db, open?: Opener): Checked {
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
  for (const [id, made] of items) {
    const row = one.get(id) as { fields: string } | undefined;
    const table = row ? (JSON.parse(row.fields) as Record<string, Json>) : {};
    let log = made;
    let broken = false;
    if (open) {
      const places = Object.entries(made).map(([field, value]) => ({ id, field, value }));
      log = {};
      open(places).forEach((o, k) => {
        if ("value" in o) log[places[k]!.field] = o.value;
        else if ("broken" in o) broken = true;
      });
    }
    const fields = new Set([...Object.keys(log), ...Object.keys(table)]);
    if (broken || [...fields].some((f) => !same(log[f], table[f]))) differ++;
  }
  const tables = (graph.prepare("SELECT count(*) AS n FROM items").get() as { n: number }).n;
  return { sets, items: items.size, differ, tables };
}

// ── The graph's mover ─────────────────────────────────────────────────────

/**
 * The graph's SQLite store into its schema (plugins/graph/store.ts
 * MIGRATIONS): items with their numbers, the kept sets, the types seen, and
 * the seq, so the graph goes on where it was.
 */
export const moveGraph: Mover = async (old, sql) => {
  const { Store } = await import("../graph/store.ts");
  const store = await Store.open(sql);
  const T = { meta: sql.t("meta"), items: sql.t("items"), changes: sql.t("changes"), seen: sql.t("seen") };
  const [had] = await sql.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${T.items}`);
  if (had!.n) throw new Error("migrate: the graph's schema in the new database isn't empty");
  await sql.tx(async (q) => {
    for (let after = 0; ; ) {
      const rows = old.prepare("SELECT n, id, type, src, dst, fields FROM items WHERE n > ? ORDER BY n LIMIT ?").all(after, BATCH) as { n: number; id: string; type: string | null; src: string | null; dst: string | null; fields: string }[];
      if (!rows.length) break;
      await q.query(
        `INSERT INTO ${T.items} (n, id, type, src, dst, fields) OVERRIDING SYSTEM VALUE
         SELECT * FROM unnest($1::int[], $2::text[], $3::text[], $4::text[], $5::text[], $6::json[])`,
        [rows.map((r) => r.n), rows.map((r) => r.id), rows.map((r) => r.type), rows.map((r) => r.src), rows.map((r) => r.dst), rows.map((r) => r.fields)],
      );
      after = rows.at(-1)!.n;
    }
    // The numbers go on after the last one moved.
    await q.query(`SELECT setval(pg_get_serial_sequence('${T.items}', 'n'), coalesce((SELECT max(n) FROM ${T.items}), 0) + 1, false)`);
    for (let after = 0; ; ) {
      const rows = old.prepare("SELECT seq, body FROM changes WHERE seq > ? ORDER BY seq LIMIT ?").all(after, BATCH) as { seq: number; body: string }[];
      if (!rows.length) break;
      await q.query(`INSERT INTO ${T.changes} (seq, body) SELECT * FROM unnest($1::bigint[], $2::json[])`, [rows.map((r) => r.seq), rows.map((r) => r.body)]);
      after = rows.at(-1)!.seq;
    }
    for (let after = ""; ; ) {
      const rows = old.prepare("SELECT id, type FROM seen WHERE id > ? ORDER BY id LIMIT ?").all(after, BATCH) as { id: string; type: string }[];
      if (!rows.length) break;
      await q.query(`INSERT INTO ${T.seen} (id, type) SELECT * FROM unnest($1::text[], $2::text[])`, [rows.map((r) => r.id), rows.map((r) => r.type)]);
      after = rows.at(-1)!.id;
    }
    const seq = old.prepare("SELECT value FROM meta WHERE key = 'seq'").get() as { value: string } | undefined;
    await q.query(`UPDATE ${T.meta} SET value = $1 WHERE key = 'seq'`, [Number(seq?.value ?? 0)]);
  });
  await store.close();
};

/**
 * The map's vault keys, for a mover whose file holds values sealed with them
 * (the exchange's runs, each under its own key): what `vault.seal` and
 * `vault.forget` give a running map.
 */
export interface MoveVault {
  map(): Promise<string>;
  seal(values: (Place & { value: Json })[]): Promise<Sealed[]>;
  open(values: (Place & { value: Sealed | Digest })[]): Promise<({ value: Json } | { digest: Digest } | { broken: true })[]>;
  forget(ids: string[]): Promise<string[]>;
}

/** Moves the exchange's journal file (in clear, or sealed records with `key`) into its schema, opening and sealing runs with `vault`; how many events. */
export type FileMover = (path: string, key: string | undefined, sql: Sql, vault?: MoveVault) => Promise<number>;

/** The exchange's mover: the hook's, else its plugin's `fromFile` in plugins/exchange/move.ts; none, the journal stays a file. */
async function exchangeMover(hooks: MoveHooks): Promise<FileMover | undefined> {
  if (hooks.exchange !== undefined) return hooks.exchange || undefined;
  try {
    // A path in a variable: the exchange's mover comes with its store's move (pg-stores), and may not be here.
    const mod = "../exchange/move.ts";
    return ((await import(mod)) as { fromFile?: FileMover }).fromFile;
  } catch {
    return undefined;
  }
}

/** A store's mover: the hook's, the graph's here, else its plugin's `fromSqlite` in `plugins/<plugin>/move.ts`; none, refused. */
async function moverOf(file: string, hooks: MoveHooks): Promise<Mover> {
  const given = hooks.movers?.[file];
  if (given) return given;
  if (file === "graph.sqlite") return moveGraph;
  const plugin = STORES[file]!.plugin;
  try {
    const mod = (await import(`../${plugin}/move.ts`)) as { fromSqlite?: Mover };
    if (mod.fromSqlite) return mod.fromSqlite;
  } catch {}
  throw new Error(`migrate: ${file} can't be moved yet: the ${plugin} plugin gives no mover (fromSqlite in plugins/${plugin}/move.ts). Nothing was moved.`);
}

// ── The check after: history.verify on the moved map ──────────────────────

/**
 * `history.verify` run by the map's own plugins on the moved database: the
 * vault (its keys open the sealed journal), the graph and history on their
 * schemas, an action plugin to run it.
 */
async function verifyMoved(db: MapDb, chain: Chain, stage: string, root: Root, keys: string): Promise<Checked> {
  const [vault, status, graph, types, action, history] = await Promise.all([
    import("./index.ts"),
    import("./status.ts"),
    import("../graph/at-rest.ts"),
    import("../types/index.ts"),
    import("../action/index.ts"),
    import("../history/at-rest.ts"),
  ]);
  const asker: Plugin = { id: "migrate", inject: ["action.invoke"], apply() {} };
  const base = "mem:/plugins/";
  const modules: Record<string, Plugin> = { vault: vault.default, status: status.default, graph: graph.default as Plugin, types: types.default, action: action.default, history: history.default as Plugin, migrate: asker };
  const rt = new Runtime();
  const errors: unknown[] = [];
  rt.onError = (_f, e) => errors.push(e);
  const loader = new Loader(rt, { base, import: async (url) => ({ default: modules[url.slice(base.length)] }) });
  const tree: Entry[] = [
    { id: "vault", plugin: "vault", config: { data: stage, keys, root: root.key.toString("hex") } },
    { id: "vault-status", plugin: "status" },
    { id: "graph", plugin: "graph", config: { store: await db.store("graph") } },
    { id: "types", plugin: "types" },
    { id: "action", plugin: "action" },
    { id: "history", plugin: "history", config: { store: await db.store("history") } },
    { id: "migrate", plugin: "migrate" },
  ];
  try {
    await loader.apply(tree);
    await rt.settle();
    const down = loader.status().filter((s) => s.state !== "active");
    if (down.length) throw new Error(`migrate: the moved map's plugins didn't load to verify it (${down.map((s) => s.id).join(", ")}): ${errors.map(String).join("; ")}`);
    const invoke = loader.fiber("migrate")!.ctx.intercept({ actor: { id: "person:owner", kind: "person" }, run: "migrate" }).get<ActionInvoke>("action.invoke");
    const out = await invoke.invoke<{ sets: number; items: number; differ: number }>({
      action: "history.verify",
      input: {},
      authority: { of: "human", basis: "npm run vault -- migrate, run by hand" },
      reason: "Check the map moved into its database",
    });
    if (!out.ok) throw new Error(`migrate: history.verify was refused on the moved map: ${out.refused.message}`);
    const [t] = await (await db.store("graph")).query<{ n: number }>(`SELECT count(*)::int AS n FROM "graph"."items"`);
    return { sets: out.output.sets, items: out.output.items, differ: out.output.differ, tables: t!.n };
  } finally {
    await loader.apply([]);
  }
}

/** The SQLite map in `data` checked: each store opened with its key, or plain; a sealed journal's values opened with `opener`. */
function checkSqlite(data: string, keyOf: (store: string) => string | undefined, opener?: Opener): Checked {
  const open = (store: string) => {
    const file = join(data, store);
    if (!existsSync(file)) return undefined;
    const key = keyOf(store);
    return openStore(file, { readOnly: true, ...(key ? { key } : {}) });
  };
  const journal = open("history.sqlite");
  const graph = open("graph.sqlite");
  try {
    if (!graph) return { sets: 0, items: 0, differ: 0, tables: 0 };
    if (!journal) return { sets: 0, items: 0, differ: 0, tables: (graph.prepare("SELECT count(*) AS n FROM items").get() as { n: number }).n };
    return check(journal, graph, opener);
  } finally {
    journal?.close();
    graph?.close();
  }
}

/** The SQLite stores a data folder holds: a map not yet moved into its database. */
export function sqliteStores(data: string): string[] {
  return [...OLD_STORES, VAULT].filter((s) => existsSync(join(data, s)));
}

/** The switch, after READY: the database into place, a new chain's vault.json and the vault's store, then the SQLite files kept apart. */
function finish(data: string, r: Migrated): void {
  const stage = join(data, MIGRATING);
  const kept = join(data, KEPT);
  mkdirSync(kept, { recursive: true });
  const move = (from: string, to: string) => {
    if (existsSync(from)) {
      rmSync(to, { recursive: true, force: true });
      renameSync(from, to);
    }
  };
  // The SQLite files first, so the folder never holds them and the database together but in this order.
  for (const f of [...OLD_STORES, ...(r.keptInClear || r.exchangeMoved ? [EXCHANGE] : [])]) {
    for (const x of [f, `${f}-wal`, `${f}-shm`]) move(join(data, x), join(kept, x));
  }
  if (r.keptInClear) {
    // A map in clear had no vault.sqlite: the one made for it, and its chain's marker.
    move(join(stage, VAULT), join(data, VAULT));
    move(join(stage, EXCHANGE), join(data, EXCHANGE));
    move(join(stage, "vault.json"), join(data, "vault.json"));
  } else {
    move(join(stage, VAULT), join(data, VAULT));
  }
  for (const x of [`${VAULT}-wal`, `${VAULT}-shm`]) rmSync(join(data, x), { force: true });
  move(join(stage, DATABASE), join(data, DATABASE));
  writeFileSync(join(kept, "README.txt"), keptNote(r));
  rmSync(stage, { recursive: true, force: true });
}

const keptNote = (r: Migrated) =>
  `The map's SQLite files, as they were before it moved into its Postgres database (npm run vault -- migrate).\n` +
  `The map no longer reads them. ${r.keptInClear ? "They hold the map in clear: delete this folder as soon as the moved map is what you expect." : "They are encrypted with the map's store keys."}\n` +
  `Delete this folder when you no longer want them; nothing else is deleted for you.\n`;

/**
 * Moves the SQLite map in `data` into its Postgres database, encrypted at
 * rest, or finishes a move that was stopped. Refused for a folder whose
 * database is already there, one with no SQLite map, and one a server
 * holds (`busy` says so).
 */
export async function migrate(opts: { data: string; keys: string; root: Root; busy?: () => string | undefined; say?: (line: string) => void; stopAt?: "ready"; hooks?: MoveHooks }): Promise<Migrated> {
  const { data, keys, root } = opts;
  const hooks = opts.hooks ?? {};
  const say = opts.say ?? (() => {});
  const stage = join(data, MIGRATING);
  const ready = join(stage, "READY");
  const busy = opts.busy?.();
  if (busy) throw new Error(`migrate: ${busy}; stop it first`);
  if (existsSync(ready)) {
    const r = JSON.parse(readFileSync(ready, "utf8")) as Migrated;
    finish(data, r);
    say(`map ${r.map}: the move a stopped run began is finished.`);
    return { ...r, finished: true };
  }
  if (existsSync(stage)) {
    // A run stopped before its copy was whole: it goes, and a key made for it, and it starts again from the SQLite files.
    abandon(data, keys);
    say("a move stopped before its copy was whole was dropped: starting again from the SQLite files.");
  }
  if (folderState(join(data, DATABASE)) !== "empty") throw new Error(`migrate: ${data} has its Postgres database already (${DATABASE}/): nothing to move`);
  const files = OLD_STORES.filter((s) => existsSync(join(data, s)));
  if (!files.length) throw new Error(`migrate: ${data} holds no map kept in SQLite files`);

  const inClearMap = !existsSync(join(data, "vault.json"));
  let chain: Chain | undefined;
  let db: MapDb | undefined;
  try {
    if (!inClearMap) chain = openChain({ data, keys, root, create: false });
    mkdirSync(stage, { recursive: true });
    if (inClearMap) {
      // A map in clear gets its chain now, in the stage: its marker joins the data folder at the switch.
      chain = openChain({ data: stage, keys, root, create: true });
      writeFileSync(join(stage, "made.json"), JSON.stringify({ map: chain.map }) + "\n");
    }
    const c = chain!;
    const keyOf = (store: string) => (inClear(join(data, store)) === false ? storeKey(c.dataKey, c.map, store).toString("hex") : undefined);

    // Each store's write-ahead log folded into its file, so the file is the whole store.
    for (const s of [...files, ...(existsSync(join(data, VAULT)) ? [VAULT] : [])]) {
      const key = keyOf(s);
      const one = openStore(join(data, s), key ? { key } : {});
      one.pragma("wal_checkpoint(TRUNCATE)");
      one.close();
    }
    // The vault's keys stay a store apart: copied as they are (an encrypted map), or made (a map in clear).
    if (existsSync(join(data, VAULT))) copyFileSync(join(data, VAULT), join(stage, VAULT));
    // The stage opens as the map does, for the check after: its marker beside its keys.
    if (!inClearMap) copyFileSync(join(data, "vault.json"), join(stage, "vault.json"));
    const vaultKeys = new Keys(c.map, c.dataKey, join(stage, VAULT));
    if (inClearMap && existsSync(join(data, EXCHANGE))) vaultKeys.store(EXCHANGE, "exchange");
    // Checked with the vault's keys: a sealed journal's values are opened before they are compared, as history.verify opens them after.
    let before: Checked;
    try {
      before = checkSqlite(data, keyOf, (places) => places.length ? vaultKeys.open(places as never) : []);
    } finally {
      vaultKeys.close();
    }
    say(`checked in SQLite: the log holds ${before.sets} sets making ${before.items} items, ${before.differ} differing from the tables.`);

    db = await openMap(join(stage, DATABASE), dbKey(c.dataKey, c.map));
    for (const f of files) {
      const mover = await moverOf(f, hooks);
      const key = keyOf(f);
      const old = openStore(join(data, f), { readOnly: true, ...(key ? { key } : {}) });
      try {
        await mover(old, await db.store(STORES[f]!.schema));
      } finally {
        old.close();
      }
      say(`moved ${f} into the database's ${STORES[f]!.schema} schema.`);
    }
    // The exchange's journal: into the database where its plugin moves it (plugins/exchange/move.ts fromFile), else kept a file, sealed if it was in clear.
    const exchangeIn = existsSync(join(data, EXCHANGE)) ? await exchangeMover(hooks) : undefined;
    if (exchangeIn) {
      // Its runs sealed at rest open with the map's vault keys, as the running map opens them: the moved copy's vault.
      const runKeys = new Keys(c.map, c.dataKey, join(stage, VAULT));
      try {
        const vault: MoveVault = {
          map: async () => c.map,
          seal: async (v) => runKeys.seal(v),
          open: async (v) => runKeys.open(v),
          forget: async (ids) => runKeys.forget(ids),
        };
        const n = await exchangeIn(join(data, EXCHANGE), inClearMap ? undefined : storeKey(c.dataKey, c.map, EXCHANGE).toString("hex"), await db.store("exchange"), vault);
        say(`moved ${EXCHANGE} into the database's exchange schema (${n} events).`);
      } finally {
        runKeys.close();
      }
    } else if (inClearMap && existsSync(join(data, EXCHANGE))) sealExchange(join(data, EXCHANGE), join(stage, EXCHANGE), storeKey(c.dataKey, c.map, EXCHANGE).toString("hex"));

    const after = await (hooks.verify ?? verifyMoved)(db, c, stage, root, keys);
    if (!same(before as unknown as Json, after as unknown as Json)) {
      throw new Error(`migrate: the moved map checks otherwise than the SQLite one (${JSON.stringify(before)} against ${JSON.stringify(after)}): nothing was moved`);
    }
    await db.close();
    db = undefined;
    const done: Migrated = { map: c.map, moved: exchangeIn ? [...files, EXCHANGE] : files, checked: after, kept: join(data, KEPT), keptInClear: inClearMap, ...(exchangeIn ? { exchangeMoved: true } : {}) };
    writeFileSync(ready, JSON.stringify(done) + "\n");
    // A test stops here, as a crash between the copy and the switch would.
    if (opts.stopAt === "ready") throw new Error("migrate: stopped after the copy (a test)");
    finish(data, done);
    say(`map ${c.map}: ${files.join(", ")} moved into its database, encrypted at rest; the SQLite files are kept in ${done.kept} until you delete them.`);
    return done;
  } catch (err) {
    await db?.close().catch(() => {});
    if (!existsSync(ready)) abandon(data, keys);
    throw err;
  } finally {
    chain?.dataKey.fill(0);
  }
}

/** A map's exchange journal in clear, sealed a record a line into `to`, and read back. */
function sealExchange(from: string, to: string, keyHex: string): void {
  const codec = recordCodec(keyHex, EXCHANGE, to);
  const out = openSync(to, "w");
  try {
    let batch = "";
    for (const line of linesOf(from)) {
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
  const was = linesOf(from);
  const back = linesOf(to);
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
}

/** A move's copy taken away, and a data key made for it: the SQLite files stay as they were. */
function abandon(data: string, keys: string): void {
  const stage = join(data, MIGRATING);
  try {
    const { map } = JSON.parse(readFileSync(join(stage, "made.json"), "utf8")) as { map: string };
    rmSync(join(keys, `${map}.json`), { force: true });
  } catch {}
  rmSync(stage, { recursive: true, force: true, maxRetries: 3 });
}
