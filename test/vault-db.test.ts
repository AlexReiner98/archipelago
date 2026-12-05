/**
 * The map's database encrypted at rest, and its backups (spec/vault.md,
 * Stores; plugins/vault/pgfs.ts, plugins/vault/db.ts): nothing it holds is
 * in clear on the disk, it opens only with its own key, and a backup
 * restores the map as it was when the backup was made.
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { backup, backupHead, dbKey, openMap, restore, type MapDb } from "../plugins/vault/db.ts";
import { BLOCK, checkFolder, encryptedSize, folderState, KeyRefused, readClear, refuseWithoutKey } from "../plugins/vault/pgfs.ts";

const SECRET = "Quarterly fee for Pat Client";
const LATER = "Written after the backup";

const files = (dir: string) =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => ({ file: join(e.parentPath, e.name), bytes: readFileSync(join(e.parentPath, e.name)) }));

const clean = (dir: string) => {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  } catch {}
};

async function notes(db: MapDb): Promise<string[]> {
  const s = await db.store("notes");
  return (await s.query<{ text: string }>(`SELECT text FROM ${s.t("notes")} ORDER BY n`)).map((r) => r.text);
}

async function write(db: MapDb, text: string): Promise<void> {
  const s = await db.store("notes");
  await s.exec(`CREATE TABLE IF NOT EXISTS ${s.t("notes")} (n serial PRIMARY KEY, text text NOT NULL)`);
  await s.tx((q) => q.query(`INSERT INTO ${s.t("notes")} (text) VALUES ($1)`, [text]));
}

test("pgfs: a file's size on disk follows from its size in clear, block by block", () => {
  assert.equal(encryptedSize(0), 48);
  assert.equal(encryptedSize(BLOCK), 48 + BLOCK + 28);
  assert.equal(encryptedSize(BLOCK + 1), 48 + 2 * 28 + BLOCK + 1);
});

test("the map's database: nothing in clear on the disk; it reopens with its key, and is refused with another's, without one, or in clear", async () => {
  const home = mkdtempSync(join(tmpdir(), "vault-db-"));
  const dir = join(home, "postgres");
  const key = dbKey(randomBytes(32), "map-a");
  try {
    const db = await openMap(dir, key);
    for (let i = 0; i < 200; i++) await write(db, `${SECRET} #${i}`);
    await db.lite.exec("CHECKPOINT");
    await db.close();
    assert.equal(folderState(dir), "encrypted");
    for (const { file, bytes } of files(dir)) assert.ok(!bytes.includes(SECRET), `in clear in ${file}`);
    // Decrypted with its key, the pages hold it: it is there, only not in clear.
    const pages = files(dir).filter((f) => f.bytes.length > 48 && !f.file.endsWith("postmaster.pid"));
    assert.ok(pages.some((f) => readClear(f.file, key).includes(SECRET)), "a page of the table holds it, encrypted");

    const again = await openMap(dir, key);
    assert.equal((await notes(again)).length, 200);
    await again.close();

    const other = dbKey(randomBytes(32), "map-b");
    await assert.rejects(openMap(dir, other), (e: Error) => e instanceof KeyRefused && /another map's key/.test(e.message));
    assert.throws(() => refuseWithoutKey(dir), /opens only with its map's key/);

    const plain = join(home, "plain");
    const lite = await PGlite.create(plain);
    await lite.close();
    assert.equal(folderState(plain), "clear");
    assert.throws(() => checkFolder(plain, key), /kept in clear.*npm run vault -- migrate/);
  } finally {
    clean(home);
  }
});

test("pgfs: a block changed on the disk, or moved from another file, doesn't open", async () => {
  const home = mkdtempSync(join(tmpdir(), "vault-db-"));
  const dir = join(home, "postgres");
  const key = dbKey(randomBytes(32), "map-a");
  try {
    const db = await openMap(dir, key);
    await write(db, SECRET);
    await db.close();
    const file = join(dir, "PG_VERSION");
    const bytes = readFileSync(file);
    bytes[bytes.length - 1]! ^= 1;
    writeFileSync(file, bytes);
    assert.throws(() => readClear(file, key));
    // Another file's block in its place: bound to its file, it doesn't open there.
    const conf = join(dir, "postgresql.conf");
    const a = readFileSync(conf);
    const b = readFileSync(join(dir, "pg_hba.conf"));
    writeFileSync(conf, Buffer.concat([a.subarray(0, 48), b.subarray(48, 48 + Math.min(b.length - 48, BLOCK + 28))]));
    assert.throws(() => readClear(conf, key));
  } finally {
    clean(home);
  }
});

test("backup: a consistent, encrypted copy; restored, the map is as it was when the copy was made", async () => {
  const home = mkdtempSync(join(tmpdir(), "vault-backup-"));
  const dir = join(home, "postgres");
  const dataKey = randomBytes(32);
  const key = dbKey(dataKey, "map-a");
  const bkey = randomBytes(32);
  const out = join(home, "map-a.backup");
  try {
    const db = await openMap(dir, key);
    for (let i = 0; i < 50; i++) await write(db, `${SECRET} #${i}`);
    const head = await backup(db, out, bkey, { map: "map-a", key: 1 });
    await write(db, LATER);
    await db.close();
    assert.equal(head.map, "map-a");
    assert.deepEqual(backupHead(out).map, "map-a");
    const raw = readFileSync(out);
    assert.ok(!raw.includes(SECRET) && !raw.includes("PG_VERSION"), "the backup holds nothing in clear, not even its files' names");

    const back = join(home, "restored");
    const restored = await restore(out, back, { backup: bkey, db: key }, "map-a");
    const got = await notes(restored);
    assert.equal(got.length, 50);
    assert.ok(!got.includes(LATER), "as it was when the backup was made");
    await write(restored, LATER);
    await restored.close();
    assert.equal(folderState(back), "encrypted");
    for (const { file, bytes } of files(back)) assert.ok(!bytes.includes(SECRET), `in clear in ${file}`);

    // Refused: into a folder that isn't empty, with another map's key, as another map, or cut short.
    await assert.rejects(restore(out, back, { backup: bkey, db: key }, "map-a"), /isn't empty/);
    await assert.rejects(restore(out, join(home, "x1"), { backup: randomBytes(32), db: key }, "map-a"), /doesn't open with this map's key/);
    await assert.rejects(restore(out, join(home, "x2"), { backup: bkey, db: key }, "map-b"), /backup of map map-a, not of map-b/);
    const cut = join(home, "cut.backup");
    writeFileSync(cut, raw);
    truncateSync(cut, statSync(cut).size - 100);
    await assert.rejects(restore(cut, join(home, "x3"), { backup: bkey, db: key }, "map-a"), /cut short|doesn't open/);
    mkdirSync(join(home, "x4"));
    // A backup's last part dropped whole still fails: the last part is marked.
    const parts = raw.subarray(raw.indexOf(10) + 1);
    if (parts.readUInt32BE(0) + 16 < parts.length) {
      writeFileSync(cut, Buffer.concat([raw.subarray(0, raw.indexOf(10) + 1), parts.subarray(0, 16 + parts.readUInt32BE(0))]));
      await assert.rejects(restore(cut, join(home, "x4"), { backup: bkey, db: key }, "map-a"), /doesn't open|holds/);
    }
  } finally {
    clean(home);
  }
});
