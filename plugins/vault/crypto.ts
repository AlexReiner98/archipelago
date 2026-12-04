/**
 * The vault's cryptography, pure and synchronous (spec/vault.md): sealing
 * a value with an item's key, its digest, wrapping a key with another, a
 * store's key by HKDF, and a sealed record of a plain file.
 *
 * AES-256-GCM throughout: a 12-byte random nonce, the 16-byte tag after
 * the ciphertext, both base64url.
 */
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from "node:crypto";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import type { Json } from "../../spec/common.ts";
import type { Digest, Sealed, SealedRecord } from "../../spec/vault.ts";
import { isDigest, isSealed, recordAad, SQUEEZE_FROM, storeInfo } from "../../spec/vault.ts";

const b64 = (b: Buffer) => b.toString("base64url");
const unb64 = (s: string) => Buffer.from(s, "base64url");

/** AES-256-GCM of `plain` under `key` and `aad`: the nonce, and the ciphertext with its tag after. */
export function encrypt(key: Buffer, plain: Buffer, aad: string): { n: Buffer; c: Buffer } {
  const n = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, n);
  cipher.setAAD(Buffer.from(aad, "utf8"));
  const c = Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
  return { n, c };
}

/** The plaintext, or throws where the key, the additional data or the bytes aren't what sealed it. */
export function decrypt(key: Buffer, n: Buffer, c: Buffer, aad: string): Buffer {
  if (n.length !== 12 || c.length < 16) throw new Error("not a sealed value");
  const decipher = createDecipheriv("aes-256-gcm", key, n);
  decipher.setAAD(Buffer.from(aad, "utf8"));
  decipher.setAuthTag(c.subarray(c.length - 16));
  return Buffer.concat([decipher.update(c.subarray(0, c.length - 16)), decipher.final()]);
}

/** A value's plaintext: its JSON, deflated behind a zero byte where it is long and that makes it smaller. */
export function squeeze(value: Json): Buffer {
  const json = Buffer.from(JSON.stringify(value), "utf8");
  if (json.length < SQUEEZE_FROM) return json;
  const small = deflateRawSync(json);
  return small.length + 1 < json.length ? Buffer.concat([Buffer.from([0]), small]) : json;
}

export function unsqueeze(plain: Buffer): Json {
  const json = plain[0] === 0 ? inflateRawSync(plain.subarray(1)) : plain;
  return JSON.parse(json.toString("utf8")) as Json;
}

/** Seals a value with an item's key, version `k`, bound to its place by `aad`. */
export function seal(key: Buffer, k: number, aad: string, value: Json): Sealed {
  const { n, c } = encrypt(key, squeeze(value), aad);
  return { $k: k, $n: b64(n), $c: b64(c) };
}

/** Opens a sealed value, or throws where it doesn't open (a wrong key, moved, changed). */
export function open(key: Buffer, aad: string, sealed: Sealed): Json {
  return unsqueeze(decrypt(key, unb64(sealed.$n), unb64(sealed.$c), aad));
}

/** The digest a sealed value has from the moment it is sealed: hex SHA-256 of its nonce bytes, then its ciphertext and tag. */
export function digestOf(sealed: Sealed): Digest {
  return { $h: createHash("sha256").update(unb64(sealed.$n)).update(unb64(sealed.$c)).digest("hex") };
}

/**
 * Whether two stored values are one: equal JSON, or a sealed value and the
 * digest it became. Replay pairs a retraction with its assertion so, with
 * no key.
 */
export function sameStored(a: Json | undefined, b: Json | undefined): boolean {
  if (JSON.stringify(a) === JSON.stringify(b)) return true;
  if (isSealed(a) && isDigest(b)) return digestOf(a).$h === b.$h;
  if (isDigest(a) && isSealed(b)) return digestOf(b).$h === a.$h;
  return false;
}

/** A key wrapped with another: AES-256-GCM, its own nonce. */
export interface Wrapped {
  n: string;
  c: string;
}

export function wrap(kek: Buffer, key: Buffer, aad: string): Wrapped {
  const { n, c } = encrypt(kek, key, aad);
  return { n: b64(n), c: b64(c) };
}

export function unwrap(kek: Buffer, w: Wrapped, aad: string): Buffer {
  const key = decrypt(kek, unb64(w.n), unb64(w.c), aad);
  if (key.length !== 32) throw new Error("a wrapped key is 32 bytes");
  return key;
}

/** A store's key: HKDF-SHA256 over the data key, no salt, `storeInfo`, 32 bytes. */
export function storeKey(dataKey: Buffer, map: string, store: string): Buffer {
  return Buffer.from(hkdfSync("sha256", dataKey, Buffer.alloc(0), Buffer.from(storeInfo(map, store), "utf8"), 32));
}

/** One line of a plain file kept in a data folder, sealed with its store's key. */
export function sealRecord(key: Buffer, store: string, line: string): SealedRecord {
  const { n, c } = encrypt(key, Buffer.from(line, "utf8"), recordAad(store));
  return { $n: b64(n), $c: b64(c) };
}

export function openRecord(key: Buffer, store: string, r: SealedRecord): string {
  return decrypt(key, unb64(r.$n), unb64(r.$c), recordAad(store)).toString("utf8");
}

/** Additional data for an item key wrapped with the data key (vault.md, The vault). */
export const itemKeyAad = (map: string, id: string, version: number) => `${map}\0${id}\0${version}`;

/** Additional data for the data key wrapped with the root key. */
export const dataKeyAad = (map: string, version: number) => `archipelago-data-key\0${map}\0${version}`;
