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
 */
import { PGlite, type Transaction as PgliteTx } from "@electric-sql/pglite";
import pg from "pg";

/** Where a map's database is. Neither: in memory. */
export interface Where {
  /** A Postgres server, `postgres://…`. Its credentials are the host's, never in the repository. */
  url?: string;
  /** A folder Postgres runs in, in this process. */
  dir?: string;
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
  tx<T>(fn: (q: Query) => Promise<T>): Promise<T>;
  /** Lets go of the store. The database closes when its last store does. */
  close(): Promise<void>;
}

/** How many times a transaction a concurrent writer conflicted with is run again. */
export const RETRIES = 5;

const NAME = /^[a-z][a-z0-9_]{0,47}$/;

interface Db {
  query(text: string, params?: readonly unknown[]): Promise<Record<string, unknown>[]>;
  exec(text: string): Promise<void>;
  tx<T>(fn: (q: Query) => Promise<T>): Promise<T>;
  end(): Promise<void>;
  refs: number;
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
    end: () => pool.end(),
    refs: 0,
  };
}

// ── Opening ───────────────────────────────────────────────────────────────

/** Open databases, by where they are: every store of a map shares one. */
const open = new Map<string, Promise<Db>>();
/** The process's in-memory database, and how many maps it has held, to name their schemas apart. */
let memory: Promise<Db> | undefined;
let memoryMaps = 0;

async function dbAt(where: Where): Promise<{ db: Db; key?: string }> {
  if (where.url && where.dir) throw new Error("store: a map's database is at a url or in a folder, not both");
  if (!where.url && !where.dir) {
    memory ??= PGlite.create().then(liteDb);
    return { db: await memory };
  }
  const key = where.url ? `url:${where.url}` : `dir:${where.dir}`;
  let db = open.get(key);
  if (!db) {
    db = where.url ? Promise.resolve(serverDb(where.url)) : PGlite.create(where.dir!).then(liteDb);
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
    tx: (fn) => db.tx(fn),
    async close() {
      if (closed) return;
      closed = true;
      // In memory, the schema goes with the store: nothing of a test outlives it.
      if (inMemory) await db.exec(`DROP SCHEMA IF EXISTS ${schema} CASCADE`).catch(() => {});
      if (--db.refs > 0 || !key) return;
      open.delete(key);
      await db.end();
    },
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
