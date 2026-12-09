/**
 * A map's database encrypted at rest, opened by the vault (spec/vault.md,
 * Stores): its key from the chain, PGlite on the encrypting filesystem
 * (pgfs.ts), its stores as runtime/store.ts gives them, and its backups.
 *
 * - **The database key** is `dbKey`: HKDF of the map's data key for the
 *   store named `postgres`, so it is in the chain (root key → data key →
 *   database key) and never kept anywhere.
 * - **`openMap`** opens the folder with it, refusing one it doesn't open,
 *   and gives each store a schema, as `runtime/store.ts` `map()` does. Until
 *   that module takes a key (store-change-pg-vault.md), this is how the
 *   vault's own commands open an encrypted map.
 * - **A backup** is the database copied whole while no query runs (after a
 *   checkpoint), as a gzipped tar, encrypted a chunk at a time with the map's
 *   backup key (HKDF of the data key for `backup`), bound to the map and to
 *   its place in the file, the last chunk marked: a copy cut short, changed
 *   or of another map doesn't restore. Its first line, in clear, says which
 *   map it is and when it was made. It never holds a key.
 * - **A restore** writes a backup into an empty folder, encrypted with the
 *   map's database key, and opens it.
 *
 * Node only.
 */
import { PGlite, type Transaction as PgliteTx } from "@electric-sql/pglite";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { closeSync, existsSync, openSync, readdirSync, readSync, renameSync, rmSync, writeSync } from "node:fs";
import { claimFolder, liteStart, scrubLite, type Query, type Sql } from "../../runtime/store.ts";
import { storeKey } from "./crypto.ts";
import { checkFolder, EncryptedFs } from "./pgfs.ts";

/** The store name the database key is derived for; and the backups'. */
export const DB_STORE = "postgres";
export const BACKUP_STORE = "backup";

/** The map's database key: the data key's, for the database (spec/vault.md, Keys). */
export const dbKey = (dataKey: Buffer, map: string): Buffer => storeKey(dataKey, map, DB_STORE);
/** The key a map's backups are encrypted with. */
export const backupKey = (dataKey: Buffer, map: string): Buffer => storeKey(dataKey, map, BACKUP_STORE);

const NAME = /^[a-z][a-z0-9_]{0,47}$/;
const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;

const fromLite = (lite: PGlite | PgliteTx): Query => ({
  async query<T>(text: string, params: readonly unknown[] = []) {
    return (await lite.query<T>(text, params as unknown[])).rows;
  },
  async exec(text: string) {
    await lite.exec(text);
  },
});

/** An encrypted map's database, open. */
export interface MapDb {
  readonly lite: PGlite;
  /** A store of the map: its schema, made if it isn't there (as runtime/store.ts `openStore`). */
  store(name: string): Promise<Sql>;
  close(): Promise<void>;
}

/** Opens the database in `dir` with its key: refused, with words, where the key isn't its own or the folder is in clear. */
export async function openMap(dir: string, key: Buffer, more: { loadDataDir?: Blob } = {}): Promise<MapDb> {
  checkFolder(dir, key);
  // One Postgres per folder: a second, in this process or another, would corrupt it (runtime/store.ts).
  const release = claimFolder(dir, "vault openMap");
  let lite: PGlite;
  try {
    lite = await PGlite.create({ fs: new EncryptedFs(dir, key), ...(await liteStart(dir)), ...more });
  } catch (err) {
    release();
    throw err;
  }
  let open = 0;
  let closed = false;
  const q = fromLite(lite);
  return {
    lite,
    async store(name: string): Promise<Sql> {
      if (!NAME.test(name)) throw new Error(`store: a store's name is lowercase letters, digits and _, starting with a letter; not ${JSON.stringify(name)}`);
      const schema = quote(name);
      await lite.exec(`CREATE SCHEMA IF NOT EXISTS ${schema}`);
      open++;
      let gone = false;
      return {
        schema,
        t: (table) => `${schema}.${quote(table)}`,
        query: (text, params) => q.query(text, params) as never,
        exec: (text) => q.exec(text),
        tx: (fn) => lite.transaction((t) => fn(fromLite(t))),
        async listen(channel, on) {
          const off = await lite.listen(channel, on);
          return async () => void (await off());
        },
        scrub: () => scrubLite(q),
        async close() {
          if (gone) return;
          gone = true;
          open--;
        },
      };
    },
    async close() {
      if (closed) return;
      closed = true;
      await lite.close().finally(release);
    },
  };
}

// ── Backups ───────────────────────────────────────────────────────────────

/** Plaintext bytes in a chunk of a backup. */
const CHUNK = 1 << 20;
const MAGIC = "archipelago-backup";

/** What a backup's first line says, in clear. */
export interface BackupHead {
  archipelago: "backup";
  /** The vault's id: which map's keys open it. */
  map: string;
  /** The data key's version it was made under. */
  key: number;
  made: string;
  /** Bytes of the database it holds, compressed (a gzipped tar), before it is encrypted. */
  bytes: number;
}

const chunkAad = (map: string, index: number, last: boolean) => Buffer.from(`${MAGIC}\0${map}\0${index}\0${last ? 1 : 0}`, "utf8");

/**
 * Writes a backup of the open database to `out`: a consistent copy (a
 * checkpoint, then the folder taken while no query runs), encrypted with
 * `key`. Written beside `out` and renamed into place, so `out` is whole or
 * not there.
 */
export async function backup(db: MapDb, out: string, key: Buffer, head: { map: string; key: number }): Promise<BackupHead> {
  await db.lite.exec("CHECKPOINT");
  const tar = Buffer.from(await (await db.lite.dumpDataDir("gzip")).arrayBuffer());
  const h: BackupHead = { archipelago: "backup", map: head.map, key: head.key, made: new Date().toISOString(), bytes: tar.length };
  const tmp = `${out}.${process.pid}.tmp`;
  const fd = openSync(tmp, "w", 0o600);
  try {
    writeSync(fd, JSON.stringify(h) + "\n");
    const chunks = Math.max(1, Math.ceil(tar.length / CHUNK));
    for (let i = 0; i < chunks; i++) {
      const plain = tar.subarray(i * CHUNK, (i + 1) * CHUNK);
      const n = randomBytes(12);
      const c = createCipheriv("aes-256-gcm", key, n);
      c.setAAD(chunkAad(head.map, i, i === chunks - 1));
      const body = Buffer.concat([c.update(plain), c.final(), c.getAuthTag()]);
      const len = Buffer.alloc(4);
      len.writeUInt32BE(body.length);
      writeSync(fd, Buffer.concat([len, n, body]));
    }
  } finally {
    closeSync(fd);
  }
  tar.fill(0);
  renameSync(tmp, out);
  return h;
}

/** A backup's first line: which map, when. Reads nothing else. */
export function backupHead(file: string): BackupHead {
  const fd = openSync(file, "r");
  try {
    const buf = Buffer.alloc(4096);
    const n = readSync(fd, buf, 0, buf.length, 0);
    const nl = buf.subarray(0, n).indexOf(10);
    const h = nl > 0 ? (JSON.parse(buf.toString("utf8", 0, nl)) as BackupHead) : undefined;
    if (h?.archipelago !== "backup") throw new Error(`${file} is not a backup of a map`);
    return h;
  } finally {
    closeSync(fd);
  }
}

/** A backup opened with `key` to the database it holds, or refused where it is cut short, changed or another map's. */
export function openBackup(file: string, key: Buffer, map: string): Buffer {
  const h = backupHead(file);
  if (h.map !== map) throw new Error(`restore: ${file} is a backup of map ${h.map}, not of ${map}`);
  const fd = openSync(file, "r");
  try {
    let at = Buffer.byteLength(JSON.stringify(h)) + 1;
    const parts: Buffer[] = [];
    const len = Buffer.alloc(4);
    for (let i = 0; ; i++) {
      if (readSync(fd, len, 0, 4, at) !== 4) throw new Error(`restore: ${file} is cut short: its last part is missing`);
      const body = Buffer.alloc(12 + len.readUInt32BE());
      if (readSync(fd, body, 0, body.length, at + 4) !== body.length) throw new Error(`restore: ${file} is cut short`);
      at += 4 + body.length;
      const more = readSync(fd, Buffer.alloc(1), 0, 1, at) === 1;
      const d = createDecipheriv("aes-256-gcm", key, body.subarray(0, 12));
      d.setAAD(chunkAad(map, i, !more));
      d.setAuthTag(body.subarray(body.length - 16));
      try {
        parts.push(Buffer.concat([d.update(body.subarray(12, body.length - 16)), d.final()]));
      } catch {
        throw new Error(`restore: part ${i} of ${file} doesn't open with this map's key: it was changed, cut, or made under another data key`);
      }
      if (!more) break;
    }
    const tar = Buffer.concat(parts);
    if (tar.length !== h.bytes) throw new Error(`restore: ${file} holds ${tar.length} bytes; its head says ${h.bytes}`);
    return tar;
  } finally {
    closeSync(fd);
  }
}

/**
 * Restores a backup into `dir`, which must be empty or absent: built in
 * `<dir>.restoring` and renamed into place once it opens, so `dir` is the
 * whole map or isn't there. Returns the database, open.
 */
export async function restore(file: string, dir: string, keys: { backup: Buffer; db: Buffer }, map: string): Promise<MapDb> {
  if (existsSync(dir) && readdirSync(dir).length) throw new Error(`restore: ${dir} isn't empty; a backup is restored into an empty folder, so nothing is overwritten`);
  const tar = openBackup(file, keys.backup, map);
  const stage = `${dir}.restoring`;
  rmSync(stage, { recursive: true, force: true });
  const db = await openMap(stage, keys.db, { loadDataDir: new Blob([new Uint8Array(tar)], { type: "application/x-gzip" }) });
  tar.fill(0);
  await db.lite.query("SELECT 1");
  await db.close();
  rmSync(dir, { recursive: true, force: true });
  renameSync(stage, dir);
  return openMap(dir, keys.db);
}
