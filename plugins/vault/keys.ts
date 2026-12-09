/**
 * The key chain (spec/vault.md, Keys): the root key, outside the data
 * folder; each map's data key, wrapped by the root key in the keys folder
 * beside it; and the recovery copy of a data key, wrapped under a secret
 * the person keeps.
 *
 * - **The root key** is the system's: Windows keeps it as a DPAPI blob
 *   bound to the person's sign-in (`<keys>/root.dpapi`, which opens only
 *   for them on this machine), macOS in the Keychain, Linux in the Secret
 *   Service (`secret-tool`). `ARCHIPELAGO_ROOT_KEY` (64 hex digits) is for
 *   a server with none; a host may give one in config.
 * - **The data key** of a map is `<keys>/<map>.json`: its version and the
 *   key wrapped by the root key. The keys folder is never inside a data
 *   folder, so no copy or backup of a map carries it.
 * - **A data folder** says which data key opens it, in clear and nothing
 *   else: `vault.json`, `{ map, key }` (the vault's id and the key's
 *   version).
 */
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID, scryptSync } from "node:crypto";
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { inClear } from "../../runtime/sqlite.ts";
import { dataKeyAad, unwrap, wrap, type Wrapped } from "./crypto.ts";

/** Where the root key was found. */
export type RootPlace = "windows" | "macos" | "linux" | "env" | "given" | "memory";

export const ROOT_PLACES: Record<RootPlace, string> = {
  windows: "Windows, under your sign-in",
  macos: "the macOS Keychain",
  linux: "the Secret Service",
  env: "ARCHIPELAGO_ROOT_KEY",
  given: "the host's config",
  memory: "memory only (nothing is kept)",
};

export interface Root {
  key: Buffer;
  place: RootPlace;
}

/** The keys folder when none is given: `<home>/keys`, home being ARCHIPELAGO_HOME or ~/.archipelago (scripts/maps.ts). */
export function keysDir(env: NodeJS.ProcessEnv = process.env): string {
  return join(env.ARCHIPELAGO_HOME || join(homedir(), ".archipelago"), "keys");
}

const HEX = /^[0-9a-f]{64}$/i;
const SERVICE = "archipelago";
const ACCOUNT = "root";
/** Optional entropy for the DPAPI blob: it opens only with this too. */
const DPAPI_ENTROPY = Buffer.from("archipelago-root-key").toString("base64");

function run(cmd: string, args: string[], input?: string): string {
  return execFileSync(cmd, args, { input, encoding: "utf8", windowsHide: true, stdio: ["pipe", "pipe", "pipe"], timeout: 30_000 }).trim();
}

function dpapi(op: "Protect" | "Unprotect", b64: string): string {
  const script =
    "Add-Type -AssemblyName System.Security; " +
    "$in = [Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()); " +
    `$e = [Convert]::FromBase64String('${DPAPI_ENTROPY}'); ` +
    `[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::${op}($in, $e, 'CurrentUser'))`;
  return run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], b64);
}

/** Writes a file only its owner reads, whole or not at all. */
function writePrivate(file: string, text: string): void {
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, text, { mode: 0o600 });
  try {
    chmodSync(tmp, 0o600);
  } catch {}
  renameSync(tmp, file);
}

/** How long one process may hold `<keys>/root.lock` before another takes it as left behind. */
const LOCK_STALE_MS = 60_000;
/** How long a process waits for the lock before it gives up. */
const LOCK_WAIT_MS = 30_000;

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Runs `fn` holding `<keys>/root.lock`, made with exclusive create, so of
 * several processes starting at once (two servers for two maps) one makes
 * the root key and the others read it. A lock older than a minute was left
 * by a process that died, and is taken.
 */
export function underRootLock<T>(keys: string, fn: () => T): T {
  mkdirSync(keys, { recursive: true });
  const lock = join(keys, "root.lock");
  const until = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      closeSync(openSync(lock, "wx"));
      break;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== "EEXIST" && code !== "EPERM" && code !== "EBUSY") throw err;
      try {
        if (Date.now() - statSync(lock).mtimeMs > LOCK_STALE_MS) rmSync(lock, { force: true });
      } catch {}
      if (Date.now() > until) throw new Error(`another process has held ${lock} for over ${LOCK_WAIT_MS / 1000} s`);
      sleepSync(25);
    }
  }
  try {
    return fn();
  } finally {
    rmSync(lock, { force: true });
  }
}

/** The system's root key where it is kept, or none. */
function readSystemRoot(keys: string, platform: NodeJS.Platform): Root | undefined {
  if (platform === "win32") {
    const file = join(keys, "root.dpapi");
    return existsSync(file) ? { key: Buffer.from(dpapi("Unprotect", readFileSync(file, "utf8").trim()), "base64"), place: "windows" } : undefined;
  }
  if (platform === "darwin") {
    try {
      const hex = run("security", ["find-generic-password", "-s", SERVICE, "-a", ACCOUNT, "-w"]);
      if (HEX.test(hex)) return { key: Buffer.from(hex, "hex"), place: "macos" };
    } catch {}
    return undefined;
  }
  if (platform === "linux") {
    try {
      const hex = run("secret-tool", ["lookup", "service", SERVICE, "key", ACCOUNT]);
      if (HEX.test(hex)) return { key: Buffer.from(hex, "hex"), place: "linux" };
    } catch {}
    return undefined;
  }
  throw new Error(`no key store on ${platform}`);
}

/** Makes a new root key and keeps it in the system's key store. Only under the root lock. */
function makeSystemRoot(keys: string, platform: NodeJS.Platform): Root {
  const key = randomBytes(32);
  if (platform === "win32") {
    writePrivate(join(keys, "root.dpapi"), dpapi("Protect", key.toString("base64")) + "\n");
    return { key, place: "windows" };
  }
  if (platform === "darwin") {
    run("security", ["add-generic-password", "-s", SERVICE, "-a", ACCOUNT, "-l", "Archipelago root key", "-w", key.toString("hex"), "-U"]);
    return { key, place: "macos" };
  }
  run("secret-tool", ["store", "--label=Archipelago root key", "service", SERVICE, "key", ACCOUNT], key.toString("hex"));
  return { key, place: "linux" };
}

/**
 * The system's root key: read where it is kept, made there the first time.
 * Making it holds the root lock and reads again first, so processes that
 * start together all end with the one key, never each its own.
 */
function systemRoot(keys: string, platform: NodeJS.Platform, make: boolean): Root {
  const found = readSystemRoot(keys, platform);
  if (found) return found;
  if (!make) throw new Error("there is none yet, and this only reads it");
  return underRootLock(keys, () => readSystemRoot(keys, platform) ?? makeSystemRoot(keys, platform));
}

/**
 * The root key: given in config, else ARCHIPELAGO_ROOT_KEY, else the
 * system's key store, made there the first time unless `make` is false
 * (what only reads a map, a copy, never makes one). Refused, saying what
 * to do, where none can be had.
 */
export function rootKey(opts: { keys: string; given?: string; env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform; make?: boolean }): Root {
  const env = opts.env ?? process.env;
  if (opts.given !== undefined) {
    if (!HEX.test(opts.given)) throw new Error("vault: the root key given is not 64 hex digits");
    return { key: Buffer.from(opts.given, "hex"), place: "given" };
  }
  if (env.ARCHIPELAGO_ROOT_KEY) {
    if (!HEX.test(env.ARCHIPELAGO_ROOT_KEY)) throw new Error("vault: ARCHIPELAGO_ROOT_KEY is not 64 hex digits");
    return { key: Buffer.from(env.ARCHIPELAGO_ROOT_KEY, "hex"), place: "env" };
  }
  try {
    return systemRoot(opts.keys, opts.platform ?? process.platform, opts.make !== false);
  } catch (err) {
    throw new Error(
      `vault: the root key couldn't be read from or kept in this system's key store (${(err as Error).message.split("\n")[0]}). ` +
        "Set ARCHIPELAGO_ROOT_KEY to 64 hex digits kept outside the map, or fix the key store.",
    );
  }
}

/** What a data folder says of its key, in clear: the vault's id and the data key's version. */
export interface FolderKey {
  map: string;
  key: number;
}

/** The stores a map kept in clear before this edition: a folder with one of them and no `vault.json` was written by an older version. */
export const OLD_STORES = ["graph.sqlite", "history.sqlite", "schema.sqlite", "sync.sqlite"];

/** The folder a migration builds its encrypted stores in, inside the data folder, until they replace the old (migrate.ts). */
export const MIGRATING = "migrating";

/** The command that moves a map kept in clear to encryption at rest, for a person to run with its server stopped. */
export function migrateLine(data: string): string {
  return `npm run vault -- migrate --data ${data}`;
}

/** The stores a data folder keeps in clear: a map written before this edition, when it has no `vault.json`. */
export function clearStores(data: string): string[] {
  if (existsSync(join(data, "vault.json"))) return [];
  return OLD_STORES.filter((s) => inClear(join(data, s)) === true);
}

/** The keys folder must be outside the data folder: a copy or backup of a map never carries its key. */
export function outside(data: string, keys: string): boolean {
  const r = relative(resolve(data), resolve(keys));
  return r.startsWith("..") || isAbsolute(r);
}

/** A data key file: `<keys>/<map>.json`. */
interface DataKeyFile {
  map: string;
  version: number;
  wrapped: Wrapped;
  made: string;
}

/** A recovery copy: the data key wrapped under a key made from the person's secret (scrypt). */
export interface RecoveryFile {
  archipelago: "recovery";
  map: string;
  version: number;
  salt: string;
  scrypt: { N: number; r: number; p: number };
  wrapped: Wrapped;
  made: string;
}

const SCRYPT = { N: 2 ** 17, r: 8, p: 1 };
const recoveryAad = (map: string, version: number) => `archipelago-recovery\0${map}\0${version}`;
const kekOf = (secret: string, salt: Buffer, s = SCRYPT) => scryptSync(secret.normalize("NFC"), salt, 32, { ...s, maxmem: 256 * 1024 * 1024 });

export interface Chain {
  map: string;
  version: number;
  dataKey: Buffer;
  root: RootPlace;
  /** Whether the data key was made now, with the map: a recovery copy is offered then. */
  made: boolean;
}

/**
 * Opens a data folder's chain: reads `vault.json` and its data key, or
 * makes both for a folder that holds no map yet. Refused for a folder
 * whose stores are in clear (an older version's map), for one whose data
 * key isn't here, and for a keys folder inside the data folder.
 */
export function openChain(opts: { data: string; keys: string; root: Root; create?: boolean }): Chain {
  const { data, keys, root } = opts;
  if (!outside(data, keys)) throw new Error(`vault: the keys folder ${keys} is inside the data folder ${data}; keys are kept outside every map`);
  const marker = join(data, "vault.json");
  // A migration stopped half way: the map opens once it is finished, never on one layout and part of the other.
  if (existsSync(join(data, MIGRATING))) {
    throw new Error(`vault: ${data} is being moved to encryption at rest and the move was stopped; finish it with the server stopped: ${migrateLine(data)}`);
  }
  if (!existsSync(marker)) {
    if (opts.create === false) throw new Error(`vault: ${data} holds no map encrypted at rest (no vault.json)`);
    const old = OLD_STORES.find((s) => inClear(join(data, s)) === true);
    if (old) {
      throw new Error(
        `vault: ${join(data, old)} is kept in clear, written before encryption at rest. Encrypt it, with the server stopped: ${migrateLine(data)}`,
      );
    }
    const map = randomUUID();
    const dataKey = randomBytes(32);
    mkdirSync(keys, { recursive: true });
    const file: DataKeyFile = { map, version: 1, wrapped: wrap(root.key, dataKey, dataKeyAad(map, 1)), made: new Date().toISOString() };
    writePrivate(join(keys, `${map}.json`), JSON.stringify(file, null, 2) + "\n");
    mkdirSync(data, { recursive: true });
    writeFileSync(marker, JSON.stringify({ map, key: 1 } satisfies FolderKey) + "\n");
    return { map, version: 1, dataKey, root: root.place, made: true };
  }
  const folder = JSON.parse(readFileSync(marker, "utf8")) as FolderKey;
  const file = join(keys, `${folder.map}.json`);
  if (!existsSync(file)) {
    throw new Error(`vault: this map's data key (${folder.map}) isn't in ${keys}: the map opens only where its key is. A recovery copy restores it (npm run vault -- restore).`);
  }
  const k = JSON.parse(readFileSync(file, "utf8")) as DataKeyFile;
  if (k.version !== folder.key) throw new Error(`vault: the data folder wants data key version ${folder.key}; ${file} holds version ${k.version}`);
  let dataKey: Buffer;
  try {
    dataKey = unwrap(root.key, k.wrapped, dataKeyAad(folder.map, k.version));
  } catch {
    throw new Error(`vault: the root key (${ROOT_PLACES[root.place]}) doesn't open this map's data key in ${file}: it was made under another root key`);
  }
  return { map: folder.map, version: k.version, dataKey, root: root.place, made: false };
}

/** Writes a recovery copy of a data key to `out`, outside the data folder, wrapped under `secret`. */
export function writeRecovery(chain: Chain, data: string, secret: string, out: string): RecoveryFile {
  if (secret.length < 12) throw new Error("recovery: the secret is at least 12 characters");
  if (!outside(data, out)) throw new Error("recovery: the copy is kept outside the data folder");
  const salt = randomBytes(16);
  const r: RecoveryFile = {
    archipelago: "recovery",
    map: chain.map,
    version: chain.version,
    salt: salt.toString("base64url"),
    scrypt: SCRYPT,
    wrapped: wrap(kekOf(secret, salt), chain.dataKey, recoveryAad(chain.map, chain.version)),
    made: new Date().toISOString(),
  };
  writePrivate(out, JSON.stringify(r, null, 2) + "\n");
  return r;
}

/** Reads a recovery copy with its secret, and keeps its data key in `keys`, wrapped by this machine's root key. */
export function restoreRecovery(file: string, secret: string, keys: string, root: Root): { map: string; version: number } {
  const r = JSON.parse(readFileSync(file, "utf8")) as RecoveryFile;
  if (r.archipelago !== "recovery") throw new Error(`${file} is not a recovery copy`);
  let dataKey: Buffer;
  try {
    dataKey = unwrap(kekOf(secret, Buffer.from(r.salt, "base64url"), r.scrypt), r.wrapped, recoveryAad(r.map, r.version));
  } catch {
    throw new Error("recovery: the secret doesn't open this copy");
  }
  const to = join(keys, `${r.map}.json`);
  if (existsSync(to)) {
    const have = JSON.parse(readFileSync(to, "utf8")) as DataKeyFile;
    try {
      if (unwrap(root.key, have.wrapped, dataKeyAad(r.map, have.version)).equals(dataKey)) return { map: r.map, version: r.version };
    } catch {}
    throw new Error(`recovery: ${to} holds another key for this map; move it away first`);
  }
  mkdirSync(keys, { recursive: true });
  const k: DataKeyFile = { map: r.map, version: r.version, wrapped: wrap(root.key, dataKey, dataKeyAad(r.map, r.version)), made: new Date().toISOString() };
  writePrivate(to, JSON.stringify(k, null, 2) + "\n");
  return { map: r.map, version: r.version };
}
