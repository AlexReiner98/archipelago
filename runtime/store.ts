/**
 * The one module every store opens through: Postgres (decided 5 Dec 2026,
 * issue #99; SQLite was a drift in the rebuild). A map is one database, and
 * each store a plugin keeps is a schema in it, named for the store, so
 * firms never share tables and a store's tables never meet another's.
 *
 * Where the database is (`Where`):
 *
 * - `url`: a Postgres server (node-postgres, a pool per url). Each
 *   transaction is serializable, so many writers, in one process or many,
 *   see the map as one.
 * - `dir`: Postgres in this process (PGlite), kept in that folder. One
 *   instance per folder, shared by every store of the map.
 * - neither: in memory, for tests. Every in-memory store in a process
 *   shares one PGlite (it takes a second to start), each open a fresh set
 *   of schemas, so two in-memory maps never see each other.
 *
 * A store changes its tables only by numbered migrations (`migrate`), each
 * in its own transaction and recorded in the store's `migrations` table,
 * so a store always says which layout it has, and a later one moves it on.
 *
 * Every call takes `$1`-style parameters. JSON goes in as text and comes out
 * as a value (`jsonb`).
 *
 * - **Who a transaction is for.** `tx(fn, { actor })` sets `app.actor` for
 *   that transaction only (`set_config(..., true)`), the value row-level
 *   policies read (issue #99, `caller.as` in runtime/core.ts). A pooled
 *   connection never carries one person's actor into another's transaction.
 * - **Encrypted at rest.** A folder the vault has unlocked (`unlock`) opens
 *   on the filesystem the vault makes, which encrypts every block; one
 *   encrypted and not unlocked is refused with words (plugins/vault/pgfs.ts).
 *   The key never passes through here: only a function that makes the
 *   filesystem.
 * - **Live.** `listen(channel, on)` hears `pg_notify` from any process on
 *   the same database; a payload names what changed, never its content.
 * - **One transaction at a time, in process.** PGlite has one connection: a
 *   query on a store (not on the transaction's `q`) made while that
 *   transaction awaits it waits forever. Inside `tx`, read and write only
 *   through `q`, or a store made `inTx(sql, q)`.
 * - **Lean.** A map's PGlite runs with small buffers (`LEAN`): Postgres's
 *   defaults are a server's, 128 MB of shared buffers for one, and a
 *   process keeps wasm memory once it has touched it. Measured on Linux
 *   (7 Dec 2026), a map with some content, working, used about 335 MB with
 *   the defaults and about 210 MB with these, its writes as fast.
 * - **New from a copy.** A database made new, in memory or in a new folder,
 *   starts from the files Postgres's initdb wrote once in this process
 *   (`newCluster`), not from initdb again: in memory 0.3 s, not 1.3 s
 *   (measured on Windows, 8 Dec 2026), and the tests make many.
 */
import { closeSync, existsSync, openSync, readFileSync, readSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { PGlite, type Transaction as PgliteTx } from "@electric-sql/pglite";
import type { Filesystem } from "@electric-sql/pglite/basefs";
import pg from "pg";

/** Where a map's database is. Neither: in memory. */
export interface Where {
  /** A Postgres server, `postgres://…`. Its credentials are the host's, never in the repository. */
  url?: string;
  /** A folder Postgres runs in, in this process. */
  dir?: string;
}

/** Who a transaction is for, and the role it runs as. */
export interface TxOptions {
  /** The value of `app.actor` for the transaction: `caller.as`. */
  actor?: string;
  /** A role to run as (`SET LOCAL ROLE`), once the store layer makes them (issue #99, step 3). */
  role?: string;
}

/** What a transaction can do: read and write, in it. */
export interface Query {
  /** Rows of one statement, with `$1`-style parameters. */
  query<T = Record<string, unknown>>(text: string, params?: readonly unknown[]): Promise<T[]>;
  /** Several statements, no parameters. */
  exec(text: string): Promise<void>;
}

/** A store: its schema in the map's database. */
export interface Sql extends Query {
  /** The store's schema, quoted. */
  readonly schema: string;
  /** A table of this store, quoted and qualified: `"graph"."items"`. */
  t(table: string): string;
  /**
   * Runs `fn` in one transaction: all of it or none. Serializable on a
   * server; a set refused there for a conflicting writer is retried, up to
   * `RETRIES` times, as a new transaction.
   */
  tx<T>(fn: (q: Query) => Promise<T>, opts?: TxOptions): Promise<T>;
  /**
   * Hears `channel`'s notifications from any process on the map's database
   * (`SELECT pg_notify(channel, payload)`, which reaches listeners when its
   * transaction commits). Returns the function that stops listening.
   */
  listen(channel: string, on: (payload: string) => void): Promise<() => Promise<void>>;
  /**
   * Leaves no copy of what was deleted or overwritten anywhere in the map's
   * database (a forget, spec/vault.md): every table rewritten into new files
   * and the old ones removed, then the write-ahead log moved on and its old
   * segments removed rather than reused. In this process (PGlite) that is
   * every file there is. On a server it does the same for the database's
   * files; the host's WAL archives and replicas keep theirs until their own
   * retention ends. Slow on a big map: for a forget, not for every write.
   * Never inside a transaction.
   */
  scrub(): Promise<void>;
  /** Lets go of the store. The database closes when its last store does. */
  close(): Promise<void>;
}

/** How many times a transaction a concurrent writer conflicted with is run again. */
export const RETRIES = 5;

/**
 * Postgres's settings for a map in PGlite: buffers sized for one map, not
 * a server. Given as start parameters, after PGlite's own, so the folder's
 * postgresql.conf is never rewritten.
 */
export const LEAN = ["shared_buffers=16MB", "wal_buffers=1MB", "work_mem=1MB", "maintenance_work_mem=8MB", "temp_buffers=1MB"];

/**
 * Postgres's settings that don't size anything. `log_startup_progress_interval`
 * off: a database started from `newCluster`'s files replays them, and the
 * timer that reports on that is armed again every 10 s for as long as the
 * database is open, so a process that left one open never ended.
 */
export const QUIET = ["log_startup_progress_interval=0"];

/** PGlite's options for a map: its start parameters with `LEAN` and `QUIET`. */
export const leanStart = (): { startParams: string[] } => ({ startParams: [...PGlite.defaultStartParams, ...[...LEAN, ...QUIET].flatMap((s) => ["-c", s])] });

let cluster: Promise<Blob> | undefined;
/**
 * A new database's files, gzipped (about 4 MB): what initdb writes, made
 * once a process in memory. PGlite loads them in place of running initdb.
 */
export function newCluster(): Promise<Blob> {
  if (!cluster) {
    cluster = PGlite.create(leanStart()).then(async (lite) => {
      try {
        return await lite.dumpDataDir("gzip");
      } finally {
        await lite.close();
      }
    });
    cluster.catch(() => (cluster = undefined));
  }
  return cluster;
}

/** PGlite's options for a map's database: `leanStart`, and where the database is new (no PG_VERSION in its folder, or in memory), `newCluster`'s files. */
export async function liteStart(dir?: string): Promise<{ startParams: string[]; loadDataDir?: Blob }> {
  return dir && existsSync(join(dir, "PG_VERSION")) ? leanStart() : { ...leanStart(), loadDataDir: await newCluster() };
}

const NAME = /^[a-z][a-z0-9_]{0,47}$/;

interface Db {
  query(text: string, params?: readonly unknown[]): Promise<Record<string, unknown>[]>;
  exec(text: string): Promise<void>;
  tx<T>(fn: (q: Query) => Promise<T>): Promise<T>;
  listen(channel: string, on: (payload: string) => void): Promise<() => Promise<void>>;
  scrub(): Promise<void>;
  end(): Promise<void>;
  refs: number;
}

/** In PGlite: one connection, so the setting holds for the checkpoints that follow. Exported for the vault's own handle. */
export async function scrubLite(q: Query): Promise<void> {
  await q.exec("SET wal_recycle = off");
  try {
    await q.exec("VACUUM FULL");
    // Twice: the first switch leaves the segment the content was in behind the next checkpoint's start; the second removes it.
    for (let i = 0; i < 2; i++) {
      await q.query("SELECT pg_switch_wal()");
      await q.exec("CHECKPOINT");
    }
  } finally {
    await q.exec("RESET wal_recycle");
  }
}

const CHANNEL = /^[a-z][a-z0-9_]{0,62}$/;

/** Sets who the transaction is for, and its role, inside it: re-run with it on every retry. */
async function begin(q: Query, opts?: TxOptions): Promise<void> {
  if (opts?.actor !== undefined) await q.query("SELECT set_config('app.actor', $1, true)", [opts.actor]);
  if (opts?.role !== undefined) {
    if (!/^[a-z][a-z0-9_]{0,62}$/.test(opts.role)) throw new Error(`store: a role is a plain lowercase name; not ${JSON.stringify(opts.role)}`);
    await q.exec(`SET LOCAL ROLE ${opts.role}`);
  }
}

const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;

// ── PGlite, in this process ───────────────────────────────────────────────

const fromLite = (lite: PGlite | PgliteTx): Query => ({
  async query<T>(text: string, params: readonly unknown[] = []) {
    return (await lite.query<T>(text, params as unknown[])).rows;
  },
  async exec(text: string) {
    await lite.exec(text);
  },
});

function liteDb(lite: PGlite): Db {
  const q = fromLite(lite);
  return {
    query: (text, params) => q.query(text, params),
    exec: (text) => q.exec(text),
    // One connection: PGlite runs one transaction at a time, so there is no writer to conflict with.
    tx: (fn) => lite.transaction((t) => fn(fromLite(t))),
    async listen(channel, on) {
      if (!CHANNEL.test(channel)) throw new Error(`store: a channel is a plain lowercase name; not ${JSON.stringify(channel)}`);
      const off = await lite.listen(channel, on);
      return async () => {
        await off();
      };
    },
    scrub: () => scrubLite(q),
    end: () => lite.close(),
    refs: 0,
  };
}

// ── A server, through node-postgres ───────────────────────────────────────

// int8 (counts, sequences) as a number: a map has fewer than 2^53 of anything.
pg.types.setTypeParser(20, (v: string) => Number(v));

const fromClient = (c: pg.PoolClient | pg.Pool): Query => ({
  async query<T>(text: string, params: readonly unknown[] = []) {
    return (await c.query(text, params as unknown[])).rows as T[];
  },
  async exec(text: string) {
    await c.query(text);
  },
});

/** A serialization failure or deadlock: another writer won, and running it again may pass. */
const retryable = (err: unknown) => ["40001", "40P01"].includes((err as { code?: string }).code ?? "");

function serverDb(url: string): Db {
  const pool = new pg.Pool({ connectionString: url });
  const q = fromClient(pool);
  return {
    query: (text, params) => q.query(text, params),
    exec: (text) => q.exec(text),
    async tx(fn) {
      for (let attempt = 0; ; attempt++) {
        const client = await pool.connect();
        try {
          await client.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
          const out = await fn(fromClient(client));
          await client.query("COMMIT");
          return out;
        } catch (err) {
          await client.query("ROLLBACK").catch(() => {});
          if (attempt < RETRIES && retryable(err)) continue;
          throw err;
        } finally {
          client.release();
        }
      }
    },
    async listen(channel, on) {
      if (!CHANNEL.test(channel)) throw new Error(`store: a channel is a plain lowercase name; not ${JSON.stringify(channel)}`);
      // LISTEN holds its connection: one client of its own, outside the pool.
      const client = new pg.Client({ connectionString: url });
      await client.connect();
      client.on("notification", (n) => {
        if (n.channel === channel) on(n.payload ?? "");
      });
      await client.query(`LISTEN ${channel}`);
      return async () => {
        await client.end().catch(() => {});
      };
    },
    async scrub() {
      // A server's own settings are the host's: VACUUM FULL and a checkpoint, as the database's owner may.
      await q.exec("VACUUM FULL");
      await q.exec("CHECKPOINT").catch(() => {});
    },
    end: () => pool.end(),
    refs: 0,
  };
}

// ── Opening ───────────────────────────────────────────────────────────────

/** Open databases, by where they are: every store of a map shares one. */
const open = new Map<string, Promise<Db>>();
/** Databases closing, by where they are: a folder is opened again only once it has closed. */
const ending = new Map<string, Promise<void>>();
/** Filesystems for folders encrypted at rest, given by the vault while it runs (plugins/vault/pgfs.ts). */
const unlocked = new Map<string, () => Filesystem>();

/**
 * Opens the folder `dir` on the filesystem `fs` makes, until the returned
 * function is called: the vault's, for a map encrypted at rest. Only the
 * function passes through here, never the key.
 */
export function unlock(dir: string, fs: () => Filesystem): () => void {
  const key = resolve(dir);
  unlocked.set(key, fs);
  return () => {
    if (unlocked.get(key) === fs) unlocked.delete(key);
  };
}

/** Folders open in this process, and who opened them: Postgres in a folder is one instance, or the folder is corrupted. */
const claimed = new Map<string, string>();

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as { code?: string }).code === "EPERM";
  }
};

/**
 * Holds the folder `dir` for `owner` until the returned function is called:
 * refused, with words, while it is open in this process or another (a lock
 * file beside it, `<dir>.lock`, holding the process id; one whose process
 * has ended is taken over). Every opener of a map's folder takes it: two
 * instances of Postgres on one folder corrupt it.
 */
export function claimFolder(dir: string, owner: string): () => void {
  const key = resolve(dir);
  const by = claimed.get(key);
  if (by) throw new Error(`store: ${dir} is already open in this process (${by}): one Postgres per folder. Open its stores from the map already open.`);
  const lock = `${key}.lock`;
  try {
    writeFileSync(lock, String(process.pid), { flag: "wx" });
  } catch (err) {
    if ((err as { code?: string }).code !== "EEXIST") throw err;
    const pid = Number(readFileSync(lock, "utf8"));
    if (Number.isInteger(pid) && pid !== process.pid && alive(pid)) {
      throw new Error(`store: ${dir} is open in another process (${pid}): stop that server first, or reach the map through it.`);
    }
    writeFileSync(lock, String(process.pid));
  }
  claimed.set(key, owner);
  return () => {
    if (claimed.get(key) !== owner) return;
    claimed.delete(key);
    rmSync(lock, { force: true });
  };
}

/** The first bytes of `PG_VERSION` in a folder the vault encrypts (plugins/vault/pgfs.ts `MAGIC`). */
const ENCRYPTED = "ARCHPGE1";

function encryptedFolder(dir: string): boolean {
  const v = join(dir, "PG_VERSION");
  if (!existsSync(v)) return false;
  const head = Buffer.alloc(ENCRYPTED.length);
  const fd = openSync(v, "r");
  try {
    readSync(fd, head, 0, head.length, 0);
  } finally {
    closeSync(fd);
  }
  return head.toString("latin1") === ENCRYPTED;
}
/** The process's in-memory database, and how many maps it has held, to name their schemas apart. */
let memory: Promise<Db> | undefined;
let memoryMaps = 0;
/** The in-memory database once made, and how many opens are waiting on it. */
let memoryDb: Db | undefined;
let memoryWaiting = 0;

/**
 * Closes the in-memory database once no store has held it for a moment.
 * PGlite keeps a 10 s timer armed after every query, which holds the
 * process open; only closing clears it. Nothing is lost: each in-memory
 * store drops its schema as it closes. The timer is unref'd, so it never
 * holds the process itself, and a store opened meanwhile keeps the database.
 */
function idleMemory(db: Db): void {
  setTimeout(() => {
    // Synchronous: a store being opened finishes counting itself (microtasks) before this runs.
    if (memoryDb !== db || db.refs > 0 || memoryWaiting > 0) return;
    memory = memoryDb = undefined;
    void db.end().catch(() => {});
  }, 100).unref();
}

async function dbAt(where: Where): Promise<{ db: Db; key?: string }> {
  if (where.url && where.dir) throw new Error("store: a map's database is at a url or in a folder, not both");
  if (!where.url && !where.dir) {
    memory ??= liteStart().then((o) => PGlite.create(o)).then((lite) => (memoryDb = liteDb(lite)));
    memoryWaiting++;
    try {
      return { db: await memory };
    } finally {
      memoryWaiting--;
    }
  }
  const key = where.url ? `url:${where.url}` : `dir:${resolve(where.dir!)}`;
  await ending.get(key);
  let db = open.get(key);
  if (!db) {
    if (where.url) db = Promise.resolve(serverDb(where.url));
    else {
      const fs = unlocked.get(resolve(where.dir!));
      if (!fs && encryptedFolder(where.dir!)) {
        throw new Error(`store: ${where.dir} is encrypted at rest: it opens only with its map's key, which the vault gives (spec/vault.md, Stores). Load the vault first, or open it with npm run vault.`);
      }
      const release = claimFolder(where.dir!, "runtime/store.ts");
      db = liteStart(where.dir!).then((o) => (fs ? PGlite.create({ fs: fs(), ...o }) : PGlite.create(where.dir!, o))).then(
        (lite) => {
          const d = liteDb(lite);
          const end = d.end;
          d.end = () => end().finally(release);
          return d;
        },
        (err) => {
          release();
          throw err;
        },
      );
    }
    open.set(key, db);
    db.catch(() => open.delete(key));
  }
  return { db: await db, key };
}

/**
 * A map's stores, opened together: in memory each map gets schemas of its
 * own, so call `map()` once per map and open its stores from it.
 */
export function map(where: Where = {}): (name: string) => Promise<Sql> {
  const prefix = !where.url && !where.dir ? `m${++memoryMaps}_` : "";
  return (name) => openStore(name, where, prefix);
}

/**
 * Opens a store: the schema `name` (lowercase letters, digits and `_`) in
 * the map's database, made if it isn't there. With no `where`, a fresh
 * in-memory map of its own.
 */
export async function openStore(name: string, where: Where = {}, prefix?: string): Promise<Sql> {
  if (!NAME.test(name)) throw new Error(`store: a store's name is lowercase letters, digits and _, starting with a letter; not ${JSON.stringify(name)}`);
  const inMemory = !where.url && !where.dir;
  const { db, key } = await dbAt(where);
  const schema = quote(`${prefix ?? (inMemory ? `m${++memoryMaps}_` : "")}${name}`);
  db.refs++;
  await db.exec(`CREATE SCHEMA IF NOT EXISTS ${schema}`);
  let closed = false;
  return {
    schema,
    t: (table) => `${schema}.${quote(table)}`,
    query: (text, params) => db.query(text, params) as never,
    exec: (text) => db.exec(text),
    tx: (fn, opts) => db.tx(async (q) => (await begin(q, opts), fn(q))),
    listen: (channel, on) => db.listen(channel, on),
    scrub: () => db.scrub(),
    async close() {
      if (closed) return;
      closed = true;
      // In memory, the schema goes with the store: nothing of a test outlives it.
      if (inMemory) await db.exec(`DROP SCHEMA IF EXISTS ${schema} CASCADE`).catch(() => {});
      if (--db.refs > 0) return;
      if (!key) return idleMemory(db);
      open.delete(key);
      const end = db.end().finally(() => ending.delete(key));
      ending.set(key, end);
      await end;
    },
  };
}

/**
 * A store whose every query runs in the transaction `q`: for a stage that
 * writes its own store in the transaction of the commit it is part of. Its
 * own `tx` runs `fn` in `q` too (no nested transaction), and it can't be
 * closed or listened through.
 */
export function inTx(sql: Sql, q: Query): Sql {
  return {
    schema: sql.schema,
    t: sql.t,
    query: (text, params) => q.query(text, params) as never,
    exec: (text) => q.exec(text),
    tx: async (fn, opts) => (await begin(q, opts), fn(q)),
    listen: () => Promise.reject(new Error("store: listen on the store, not inside a transaction")),
    scrub: () => Promise.reject(new Error("store: scrub on the store, not inside a transaction")),
    close: async () => {},
  };
}

/**
 * Brings a store's tables to the newest layout: runs each step after the
 * last one recorded, in order, each in its own transaction with its record.
 * A step is SQL naming its tables with `{t:name}`, filled in as `sql.t(name)`.
 * Steps are only ever added: a step that has run is never changed. Returns
 * the layout the store is at. A store at a layout newer than the steps given
 * (written by a later version) is refused, rather than read wrongly.
 */
export async function migrate(sql: Sql, steps: readonly string[]): Promise<number> {
  const log = sql.t("migrations");
  await sql.exec(`CREATE TABLE IF NOT EXISTS ${log} (n integer PRIMARY KEY, at timestamptz NOT NULL DEFAULT now())`);
  const [row] = await sql.query<{ n: number | null }>(`SELECT max(n) AS n FROM ${log}`);
  const at = row?.n ?? 0;
  if (at > steps.length) throw new Error(`store ${sql.schema} is at layout ${at}; this version knows ${steps.length}. It was written by a later version.`);
  for (let n = at + 1; n <= steps.length; n++) {
    const text = steps[n - 1]!.replace(/\{t:([a-z_][a-z0-9_]*)\}/g, (_m, t: string) => sql.t(t));
    await sql.tx(async (q) => {
      await q.exec(text);
      await q.query(`INSERT INTO ${log} (n) VALUES ($1)`, [n]);
    });
  }
  return steps.length;
}
