/**
 * The one module every SQLite store opens through, so the library under it
 * can be swapped (spec/vault.md, "Decided" 8). Since the map's stores moved
 * to Postgres (runtime/store.ts, 5 Dec 2026) it serves two things only: the
 * vault's own keys (`vault.sqlite`, kept apart from the map's database so a
 * forgotten key is zeroed at once and no backup of the map holds one), and
 * reading a map's SQLite files while `npm run vault -- migrate` moves them. It wraps
 * `better-sqlite3-multiple-ciphers`: SQLite built with SQLite3MultipleCiphers,
 * prebuilt for Windows, macOS and Linux, so nothing is compiled.
 *
 * A store given a key (its store key from `vault.store`, 32 bytes as hex)
 * is opened encrypted at rest with `storePragmas` (SQLCipher 4 pages, the
 * key raw): its file, write-ahead log and rollback journal are ciphertext,
 * temporary tables stay in memory and deleted content is zeroed. A store
 * with no key (in memory, a test) is plain.
 *
 * Refused with a plain message: a store kept in clear opened with a key
 * (written before encryption at rest; `npm run vault -- migrate` moves it),
 * one encrypted opened without a key, and one opened with a key that isn't
 * its own.
 */
import { closeSync, existsSync, openSync, readSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import type BetterSqlite3 from "better-sqlite3-multiple-ciphers";
import { storePragmas } from "../spec/vault.ts";

const require = createRequire(import.meta.url);
const Database = require("better-sqlite3-multiple-ciphers") as typeof BetterSqlite3;

export type Db = BetterSqlite3.Database;
export type Statement = BetterSqlite3.Statement;

export interface OpenOptions {
  /** The store key, 64 hex digits: the store is encrypted at rest with it. None: plain. */
  key?: string;
  /** Opens an existing store that nothing may write (an archive). */
  readOnly?: boolean;
}

/** What a plain SQLite file begins with. An encrypted one has no header: its first page is ciphertext. */
const HEADER = "SQLite format 3\0";

/** Whether a file is a SQLite database in clear: undefined for a missing or empty file. */
export function inClear(file: string): boolean | undefined {
  if (file === ":memory:" || !existsSync(file) || statSync(file).size === 0) return undefined;
  const fd = openSync(file, "r");
  try {
    const head = Buffer.alloc(16);
    readSync(fd, head, 0, 16, 0);
    return head.toString("latin1") === HEADER;
  } finally {
    closeSync(fd);
  }
}

/** Opens a store, encrypted with `key` where one is given; WAL for a file that may be written. */
export function openStore(file: string = ":memory:", opts: OpenOptions = {}): Db {
  const memory = file === ":memory:";
  const clear = inClear(file);
  if (opts.key && !/^[0-9a-f]{64}$/i.test(opts.key)) throw new Error(`store ${file}: a store key is 64 hex digits`);
  if (opts.key && !memory && clear === true) {
    throw new Error(
      `store ${file} is kept in clear, written before encryption at rest: npm run vault -- migrate encrypts it, with the server stopped (spec/vault.md, Migration).`,
    );
  }
  if (!opts.key && clear === false) {
    throw new Error(`store ${file} is encrypted at rest: it opens only with its key, which the vault gives (spec/vault.md).`);
  }
  const db = new Database(file, { readonly: !!opts.readOnly, fileMustExist: !!opts.readOnly });
  try {
    if (opts.key) for (const p of storePragmas(opts.key.toLowerCase())) db.pragma(p);
    // The first read proves the key: a wrong one reads the first page as noise (SQLITE_NOTADB).
    db.prepare("SELECT count(*) AS n FROM sqlite_master").get();
  } catch (err) {
    db.close();
    const code = (err as { code?: string }).code;
    if (opts.key && (code === "SQLITE_NOTADB" || /not a database/i.test((err as Error).message))) {
      throw new Error(`store ${file} doesn't open with the key it was given: it is another map's, or the key changed (spec/vault.md, Keys).`);
    }
    throw err;
  }
  db.pragma("busy_timeout = 5000");
  if (!memory && !opts.readOnly) {
    db.pragma("journal_mode = WAL");
    db.pragma("synchronous = NORMAL");
  }
  return db;
}

/**
 * Copies a store whole into `to`, consistent while others write it, keeping
 * its encryption: `VACUUM INTO` (the backup call refuses to copy an
 * encrypted store into a plain one). `to` must not exist.
 */
export function copyStore(db: Db, to: string): void {
  db.exec(`VACUUM INTO '${to.replaceAll("'", "''")}'`);
}

/** Runs `fn` in one immediate transaction: all of it, or none. */
export function inTransaction<T>(db: Db, fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const out = fn();
    db.exec("COMMIT");
    return out;
  } catch (err) {
    if (db.inTransaction) db.exec("ROLLBACK");
    throw err;
  }
}
