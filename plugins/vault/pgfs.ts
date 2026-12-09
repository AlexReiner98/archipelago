/**
 * A map's Postgres folder encrypted at rest (spec/vault.md, Stores): the
 * filesystem PGlite runs on, which encrypts every file it keeps, page by
 * page, with the map's database key. Postgres reads and writes as ever;
 * nothing reaches the disk in clear but the names of its files and folders.
 *
 * A file on disk is a header, then its blocks:
 *
 *   header  "ARCHPGE1" | file id (16 random bytes) | check (16) | 8 zero bytes
 *   block   nonce (12) | ciphertext of up to BLOCK bytes | tag (16)
 *
 * - **AES-256-GCM**, a key per file: HKDF-SHA256 of the database key with
 *   the file's id, so no two files share a key and a nonce never repeats
 *   across them. Each block's nonce is random, fresh at every write.
 * - **Bound to its place**: a block's additional data is the file's id and
 *   the block's index, so a block moved within a file or to another one
 *   doesn't open. The id is in the header, so a rename (Postgres renames
 *   WAL segments and files it rewrites) keeps the file as it is.
 * - **The check** is HMAC-SHA256 of the file's id under the database key:
 *   a file opened with another key is refused before a block is read, with
 *   words, and so is a folder (`checkFolder`).
 * - **BLOCK is Postgres's page**, 8192 bytes: a page written is one block
 *   encrypted. Every block but a file's last is whole, so a file's size is
 *   known from its size on disk.
 *
 * What it doesn't hide: the files' names, sizes and times (which tables a
 * map has, roughly how big), and an old block written back in place of a
 * newer one by someone who can write the disk (it is a page Postgres wrote
 * there before). It is for a stolen disk, a copied folder, a backup.
 */
import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";
import * as fs from "node:fs";
import { join } from "node:path";
import { BaseFilesystem, ERRNO_CODES, type FsStats } from "@electric-sql/pglite/basefs";

/** Plaintext bytes in a block: Postgres's page. */
export const BLOCK = 8192;
const MAGIC = Buffer.from("ARCHPGE1", "latin1");
const HEADER = 48;
const NONCE = 12;
const TAG = 16;
const STRIDE = BLOCK + NONCE + TAG;

/** Why a folder can't be opened with the key given, in words a person can act on. */
export class KeyRefused extends Error {}

/** What a database folder holds: nothing yet, Postgres in clear, or Postgres encrypted by this module. */
export type FolderState = "empty" | "clear" | "encrypted";

export function folderState(dir: string): FolderState {
  const v = join(dir, "PG_VERSION");
  if (!fs.existsSync(v)) return "empty";
  const head = Buffer.alloc(MAGIC.length);
  const fd = fs.openSync(v, "r");
  try {
    fs.readSync(fd, head, 0, head.length, 0);
  } finally {
    fs.closeSync(fd);
  }
  return head.equals(MAGIC) ? "encrypted" : "clear";
}

const checkOf = (key: Buffer, id: Buffer) => createHmac("sha256", key).update("archipelago-pgfs-check\0").update(id).digest().subarray(0, 16);
const fileKey = (key: Buffer, id: Buffer) => Buffer.from(hkdfSync("sha256", key, id, Buffer.from("archipelago-pgfs-file", "utf8"), 32));

function aadOf(id: Buffer, index: number): Buffer {
  const a = Buffer.alloc(24);
  id.copy(a, 0);
  a.writeBigUInt64BE(BigInt(index), 16);
  return a;
}

/**
 * Refuses, with words, a database folder that `key` doesn't open: one in
 * clear, or encrypted with another key. An empty folder passes: the map is
 * made in it.
 */
export function checkFolder(dir: string, key: Buffer): void {
  const state = folderState(dir);
  if (state === "empty") return;
  if (state === "clear") {
    throw new KeyRefused(`${dir} is a database kept in clear, not encrypted at rest: it isn't opened with a key. Move the map with its server stopped: npm run vault -- migrate --data <the map's folder>`);
  }
  const head = readHeader(join(dir, "PG_VERSION"));
  if (!timingSafeEqual(checkOf(key, head.id), head.check)) {
    throw new KeyRefused(`${dir} is encrypted at rest with another map's key: the key given isn't this database's. It opens only with its own map's data key (npm run vault -- status, or restore a recovery copy).`);
  }
}

/** Refuses a folder encrypted at rest to anyone opening it without its key. */
export function refuseWithoutKey(dir: string): void {
  if (folderState(dir) === "encrypted") {
    throw new KeyRefused(`${dir} is encrypted at rest: it opens only with its map's key, which the vault gives (spec/vault.md, Stores). Open it through the map's server or npm run vault, not on its own.`);
  }
}

function readHeader(file: string): { id: Buffer; check: Buffer } {
  const fd = fs.openSync(file, "r");
  try {
    return headerOf(fd, file);
  } finally {
    fs.closeSync(fd);
  }
}

/** The header of the file open as `fd`. */
function headerOf(fd: number, file: string): { id: Buffer; check: Buffer } {
  const h = Buffer.alloc(HEADER);
  if (fs.readSync(fd, h, 0, HEADER, 0) !== HEADER || !h.subarray(0, 8).equals(MAGIC)) throw new KeyRefused(`${file} is not a file of a database encrypted at rest`);
  return { id: Buffer.from(h.subarray(8, 24)), check: Buffer.from(h.subarray(24, 40)) };
}

const sizeOf = (disk: number) => {
  const body = Math.max(0, disk - HEADER);
  const whole = Math.floor(body / STRIDE);
  const rest = body % STRIDE;
  return whole * BLOCK + (rest ? rest - NONCE - TAG : 0);
};
const diskOf = (size: number) => HEADER + Math.floor(size / BLOCK) * STRIDE + (size % BLOCK ? (size % BLOCK) + NONCE + TAG : 0);

/** An open file: shared by every descriptor Postgres has on it. */
interface Open {
  path: string;
  fd: number;
  id: Buffer;
  key: Buffer;
  size: number;
  refs: number;
  /** The last block read or written, in clear: Postgres writes the WAL a little at a time. */
  last?: { index: number; plain: Buffer };
}

/** Node's error codes as Emscripten's numbers, which PGlite's filesystem bridge expects. */
const ERRNO: Record<string, number> = { ...ERRNO_CODES, EACCES: 2, EBUSY: 10, EPERM: 63, ENOSPC: 51, EMFILE: 33 };

function errno<T>(fn: () => T): T {
  try {
    return fn();
  } catch (err) {
    const code = (err as { code?: unknown }).code;
    if (typeof code === "string") throw Object.assign(new Error((err as Error).message), { code: ERRNO[code] ?? ERRNO_CODES.EINVAL });
    throw err;
  }
}

/**
 * PGlite's filesystem in `dir`, every file encrypted with `key` (32 bytes:
 * the map's database key, `dbKey`). The folder is checked first
 * (`checkFolder`): one it doesn't open is refused before Postgres starts.
 */
export class EncryptedFs extends BaseFilesystem {
  readonly root: string;
  private readonly key: Buffer;
  private readonly files = new Map<string, Open>();
  private readonly fds = new Map<number, Open>();
  private next = 3;

  constructor(dir: string, key: Buffer) {
    super(dir);
    if (key.length !== 32) throw new Error("pgfs: a database key is 32 bytes");
    fs.mkdirSync(dir, { recursive: true });
    checkFolder(dir, key);
    this.root = dir;
    this.key = Buffer.from(key);
  }

  private real(path: string): string {
    return join(this.root, path);
  }

  // ── Blocks ──────────────────────────────────────────────────────────────

  private readBlock(f: Open, index: number): Buffer {
    if (f.last?.index === index) return f.last.plain;
    const len = Math.min(BLOCK, f.size - index * BLOCK);
    if (len <= 0) return Buffer.alloc(0);
    const raw = Buffer.alloc(len + NONCE + TAG);
    const got = fs.readSync(f.fd, raw, 0, raw.length, HEADER + index * STRIDE);
    if (got !== raw.length) throw new Error(`pgfs: ${f.path} is shorter than its blocks say`);
    const d = createDecipheriv("aes-256-gcm", f.key, raw.subarray(0, NONCE));
    d.setAAD(aadOf(f.id, index));
    d.setAuthTag(raw.subarray(raw.length - TAG));
    let plain: Buffer;
    try {
      plain = Buffer.concat([d.update(raw.subarray(NONCE, raw.length - TAG)), d.final()]);
    } catch {
      throw new Error(`pgfs: block ${index} of ${f.path} doesn't open: it was changed on the disk, or moved from elsewhere`);
    }
    f.last = { index, plain };
    return plain;
  }

  private writeBlock(f: Open, index: number, plain: Buffer): void {
    const n = randomBytes(NONCE);
    const c = createCipheriv("aes-256-gcm", f.key, n);
    c.setAAD(aadOf(f.id, index));
    const raw = Buffer.concat([n, c.update(plain), c.final(), c.getAuthTag()]);
    fs.writeSync(f.fd, raw, 0, raw.length, HEADER + index * STRIDE);
    f.last = { index, plain: Buffer.from(plain) };
  }

  /** Writes `src` at `pos`, a block at a time, the file growing (with zeros up to `pos`) as it must. */
  private put(f: Open, src: Uint8Array, pos: number): void {
    if (pos > f.size) this.put(f, new Uint8Array(pos - f.size), f.size);
    let done = 0;
    while (done < src.length) {
      const at = pos + done;
      const index = Math.floor(at / BLOCK);
      const inBlock = at % BLOCK;
      const n = Math.min(BLOCK - inBlock, src.length - done);
      const old = this.readBlock(f, index);
      const len = Math.max(old.length, inBlock + n);
      const plain = Buffer.alloc(len);
      old.copy(plain, 0);
      plain.set(src.subarray(done, done + n), inBlock);
      this.writeBlock(f, index, plain);
      f.size = Math.max(f.size, index * BLOCK + len);
      done += n;
    }
  }

  private resize(f: Open, size: number): void {
    if (size >= f.size) {
      if (size > f.size) this.put(f, new Uint8Array(size - f.size), f.size);
      return;
    }
    const index = Math.floor(size / BLOCK);
    const keep = size % BLOCK;
    const tail = keep ? Buffer.from(this.readBlock(f, index).subarray(0, keep)) : undefined;
    fs.ftruncateSync(f.fd, HEADER + index * STRIDE);
    f.size = index * BLOCK;
    f.last = undefined;
    if (tail) {
      this.writeBlock(f, index, tail);
      f.size += keep;
    }
  }

  // ── Files ───────────────────────────────────────────────────────────────

  /** Opens a file of the folder, made new (its header) where `fresh`. */
  private openFile(path: string, fresh = false): Open {
    const had = this.files.get(path);
    if (had && !fresh) {
      had.refs++;
      return had;
    }
    const real = this.real(path);
    let id: Buffer;
    let fd: number | undefined;
    let disk = 0;
    if (!fresh) {
      // One open, its header read through it: on Windows an open costs more than the read.
      try {
        fd = fs.openSync(real, "r+");
        disk = fs.fstatSync(fd).size;
      } catch (err) {
        if (fd !== undefined) fs.closeSync(fd);
        if ((err as { code?: string }).code !== "ENOENT") throw err;
        fd = undefined;
      }
      if (fd !== undefined && disk === 0) {
        fs.closeSync(fd);
        fd = undefined;
      }
    }
    if (fd === undefined) {
      id = randomBytes(16);
      fd = fs.openSync(real, "w+");
      const h = Buffer.alloc(HEADER);
      MAGIC.copy(h, 0);
      id.copy(h, 8);
      checkOf(this.key, id).copy(h, 24);
      fs.writeSync(fd, h, 0, HEADER, 0);
      if (had) {
        // Made again while open: the old descriptors see the new file, as on a disk they'd see it emptied.
        fs.closeSync(had.fd);
        Object.assign(had, { fd, id, key: fileKey(this.key, id), size: 0, last: undefined });
        had.refs++;
        return had;
      }
    } else {
      let head: { id: Buffer; check: Buffer };
      try {
        head = headerOf(fd, real);
        if (!timingSafeEqual(checkOf(this.key, head.id), head.check)) throw new KeyRefused(`pgfs: ${path} is encrypted with another key`);
      } catch (err) {
        fs.closeSync(fd);
        throw err;
      }
      id = head.id;
    }
    const f: Open = { path, fd, id, key: fileKey(this.key, id), size: sizeOf(disk || HEADER), refs: 1 };
    this.files.set(path, f);
    return f;
  }

  private release(f: Open): void {
    if (--f.refs > 0) return;
    fs.closeSync(f.fd);
    f.key.fill(0);
    f.last = undefined;
    if (this.files.get(f.path) === f) this.files.delete(f.path);
  }

  private stats(s: fs.Stats, path: string): FsStats {
    const open = this.files.get(path);
    const size = s.isFile() ? (open ? open.size : sizeOf(s.size)) : s.size;
    return {
      dev: s.dev,
      ino: s.ino,
      // The owner's alone, as Postgres wants its folder: Windows gives no execute bit, and a folder without one can't be entered.
      mode: s.isDirectory() ? 0o40700 : 0o100600,
      nlink: s.nlink,
      uid: s.uid,
      gid: s.gid,
      rdev: s.rdev,
      size,
      blksize: s.blksize,
      blocks: Math.ceil(size / 512),
      atime: s.atimeMs,
      mtime: s.mtimeMs,
      ctime: s.ctimeMs,
    };
  }

  chmod(path: string, mode: number): void {
    errno(() => fs.chmodSync(this.real(path), mode));
  }

  close(fd: number): void {
    errno(() => {
      const f = this.fds.get(fd);
      if (!f) return;
      this.fds.delete(fd);
      this.release(f);
    });
  }

  fstat(fd: number): FsStats {
    return errno(() => {
      const f = this.fds.get(fd);
      if (!f) throw Object.assign(new Error("bad descriptor"), { code: "EBADF" });
      // Through its descriptor: one call, not a look-up by name, and the file as open even if renamed or gone.
      return this.stats(fs.fstatSync(f.fd), f.path);
    });
  }

  lstat(path: string): FsStats {
    return errno(() => this.stats(fs.lstatSync(this.real(path)), path));
  }

  mkdir(path: string, options?: { recursive?: boolean; mode?: number }): void {
    errno(() => fs.mkdirSync(this.real(path), options));
  }

  open(path: string, _flags?: string, _mode?: number): number {
    return errno(() => {
      const f = this.openFile(path);
      const fd = this.next++;
      this.fds.set(fd, f);
      return fd;
    });
  }

  readdir(path: string): string[] {
    return errno(() => fs.readdirSync(this.real(path)));
  }

  read(fd: number, buffer: Uint8Array, offset: number, length: number, position: number): number {
    return errno(() => {
      const f = this.fds.get(fd);
      if (!f) throw Object.assign(new Error("bad descriptor"), { code: "EBADF" });
      const out = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
      const end = Math.min(f.size, position + length);
      let at = position;
      while (at < end) {
        const index = Math.floor(at / BLOCK);
        const inBlock = at % BLOCK;
        const plain = this.readBlock(f, index);
        const n = Math.min(plain.length - inBlock, end - at);
        out.set(plain.subarray(inBlock, inBlock + n), offset + (at - position));
        at += n;
      }
      return Math.max(0, end - position);
    });
  }

  rename(oldPath: string, newPath: string): void {
    errno(() => {
      fs.renameSync(this.real(oldPath), this.real(newPath));
      const f = this.files.get(oldPath);
      this.files.delete(oldPath);
      const over = this.files.get(newPath);
      if (over) this.files.delete(newPath);
      if (f) {
        f.path = newPath;
        this.files.set(newPath, f);
      }
    });
  }

  rmdir(path: string): void {
    errno(() => fs.rmdirSync(this.real(path)));
  }

  truncate(path: string, len: number): void {
    errno(() => {
      const f = this.openFile(path);
      try {
        this.resize(f, len);
      } finally {
        this.release(f);
      }
    });
  }

  unlink(path: string): void {
    errno(() => {
      fs.unlinkSync(this.real(path));
      this.files.delete(path);
    });
  }

  utimes(path: string, atime: number, mtime: number): void {
    errno(() => fs.utimesSync(this.real(path), atime / 1000, mtime / 1000));
  }

  writeFile(path: string, data: string | Uint8Array, _options?: { encoding?: string; mode?: number; flag?: string }): void {
    errno(() => {
      const f = this.openFile(path, true);
      try {
        const bytes = typeof data === "string" ? Buffer.from(data, "utf8") : data;
        if (bytes.length) this.put(f, bytes, 0);
      } finally {
        this.release(f);
      }
    });
  }

  write(fd: number, buffer: Uint8Array | ArrayBuffer, offset: number, length: number, position: number): number {
    return errno(() => {
      const f = this.fds.get(fd);
      if (!f) throw Object.assign(new Error("bad descriptor"), { code: "EBADF" });
      const src = buffer instanceof ArrayBuffer ? new Uint8Array(buffer, offset, length) : new Uint8Array(buffer.buffer, buffer.byteOffset + offset, length);
      this.put(f, src, position ?? f.size);
      return length;
    });
  }

  override async closeFs(): Promise<void> {
    for (const f of new Set(this.fds.values())) {
      try {
        fs.closeSync(f.fd);
      } catch {}
      f.key.fill(0);
    }
    this.fds.clear();
    this.files.clear();
    this.key.fill(0);
  }
}

/** A file of an encrypted folder, read whole in clear (tests, and a check that nothing else can). */
export function readClear(file: string, key: Buffer): Buffer {
  const head = readHeader(file);
  if (!timingSafeEqual(checkOf(key, head.id), head.check)) throw new KeyRefused(`${file} is encrypted with another key`);
  const k = fileKey(key, head.id);
  const raw = fs.readFileSync(file);
  const size = sizeOf(raw.length);
  const parts: Buffer[] = [];
  for (let index = 0; index * BLOCK < size; index++) {
    const at = HEADER + index * STRIDE;
    const len = Math.min(BLOCK, size - index * BLOCK);
    const block = raw.subarray(at, at + len + NONCE + TAG);
    const d = createDecipheriv("aes-256-gcm", k, block.subarray(0, NONCE));
    d.setAAD(aadOf(head.id, index));
    d.setAuthTag(block.subarray(block.length - TAG));
    parts.push(d.update(block.subarray(NONCE, block.length - TAG)), d.final());
  }
  return Buffer.concat(parts);
}

/** The bytes a file of `size` takes on disk encrypted: for tests. */
export const encryptedSize = diskOf;
