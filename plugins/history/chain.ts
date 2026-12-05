/**
 * The journal's chain: what makes the log tamper-evident.
 *
 * Each change set the journal keeps holds `prev`, the hash of the set
 * before it (SHA-256 over that set's canonical form, its own `prev`
 * included), and a signature over its own hash by the server's key. So a
 * set changed, dropped or put in outside the journal breaks the chain at
 * the set after it, and the newest set, which has none after it, is held by
 * its signature. A snapshot (a fold of old sets) takes the place of the sets
 * it folded: it holds the `prev` of the first and the hash of the last
 * (`head`), and is signed itself. A checkpoint holds the hash of its items
 * and is signed.
 *
 * The canonical form is the value's JSON with every object's keys sorted
 * and every sealed value written as its digest (spec/vault.ts): forgetting a
 * value (its sealed form becomes that digest) leaves every hash as it was,
 * so the forget never breaks the chain, and the hash never holds anything
 * a forgotten key could open.
 *
 * The key: until the vault gives one (`vault.sign`, not yet in the spec),
 * the history plugin's config does (`sign.key`, Ed25519, PKCS#8 PEM), with
 * `sign.trust`, the public keys of earlier keys whose signatures still
 * hold. With no key, sets are chained but not signed, and verify says so.
 */
import { createHash, createPrivateKey, createPublicKey, sign as edSign, verify as edVerify, type KeyObject } from "node:crypto";
import type { Json } from "../../spec/common.ts";
import { isSealed } from "../../spec/vault.ts";
import { digestOf } from "../vault/crypto.ts";

/** The hash a log begins from: the first set it holds has no set before it. */
export const START = "";

/** A value's canonical text: keys sorted, sealed values as their digests, nothing undefined. */
export function canonical(value: unknown): string {
  const norm = (v: Json): Json => {
    if (Array.isArray(v)) return v.map(norm);
    if (v && typeof v === "object") {
      if (isSealed(v)) return digestOf(v) as unknown as Json;
      const out: Record<string, Json> = {};
      for (const k of Object.keys(v).sort()) out[k] = norm((v as Record<string, Json>)[k]!);
      return out;
    }
    return v;
  };
  // Through JSON first, as the store keeps it: undefined fields gone, numbers as JSON writes them.
  const plain = JSON.parse(JSON.stringify(value ?? null)) as Json;
  return JSON.stringify(norm(plain));
}

/** SHA-256 of a value's canonical form, hex. */
export function hashOf(value: unknown): string {
  return createHash("sha256").update(canonical(value)).digest("hex");
}

/** What a change set's hash is taken over: the set as the journal keeps it, and the hash before it. */
export function setHash(e: { id: string; seq: number; committed: string; header: unknown; facts: unknown; prev: string }): string {
  return hashOf({ id: e.id, seq: e.seq, committed: e.committed, header: e.header, facts: e.facts, prev: e.prev });
}

/** A signature and the key that made it, by its fingerprint. */
export interface Signed {
  sig: string;
  signer: string;
}

/**
 * Signs hashes and checks signatures: the server's key, and the keys it
 * trusts. What `vault.sign` will give (the hand-over names its interface).
 */
export interface ChainKey {
  /** The fingerprint of the key that signs now; undefined when none does. */
  readonly signer?: string;
  /** A hash signed, or undefined when there is no key. */
  sign(hash: string): Signed | undefined;
  /** Whether `sig` is a good signature of `hash` by a key this map trusts; `unknown` for a signer it doesn't know. */
  check(hash: string, s: Signed): "good" | "bad" | "unknown";
}

/** A public key's fingerprint: the first 32 hex of SHA-256 over its SPKI form. */
export function fingerprint(key: KeyObject): string {
  return createHash("sha256").update(key.export({ type: "spki", format: "der" })).digest("hex").slice(0, 32);
}

/** The chain's key from config: `key` signs (and is trusted), `trust` are earlier public keys that still are. */
export function chainKey(opts: { key?: string; trust?: readonly string[] } = {}): ChainKey {
  const priv = opts.key ? createPrivateKey(opts.key) : undefined;
  if (priv && priv.asymmetricKeyType !== "ed25519") throw new Error(`history: sign.key is ${priv.asymmetricKeyType}; the journal signs with Ed25519 (PKCS#8 PEM)`);
  const trusted = new Map<string, KeyObject>();
  const pub = priv ? createPublicKey(priv) : undefined;
  if (pub) trusted.set(fingerprint(pub), pub);
  for (const t of opts.trust ?? []) {
    const k = createPublicKey(t);
    trusted.set(fingerprint(k), k);
  }
  const signer = pub ? fingerprint(pub) : undefined;
  return {
    signer,
    sign(hash) {
      if (!priv || !signer) return undefined;
      return { sig: edSign(null, Buffer.from(hash), priv).toString("base64"), signer };
    },
    check(hash, s) {
      const k = trusted.get(s.signer);
      if (!k) return "unknown";
      try {
        return edVerify(null, Buffer.from(hash), k, Buffer.from(s.sig, "base64")) ? "good" : "bad";
      } catch {
        return "bad";
      }
    },
  };
}

/** Where the chain first doesn't hold, and why, in words. */
export interface ChainBreak {
  /** The set (`c<seq>`), snapshot (`snapshot <n>`) or checkpoint (`checkpoint <n>`). */
  at: string;
  seq: number;
  why: string;
}

/** What `history.verify` says of the chain. */
export interface ChainReport {
  holds: boolean;
  /** Sets, snapshots and checkpoints checked. */
  checked: number;
  signed: number;
  unsigned: number;
  /** The first place it doesn't hold. */
  broken?: ChainBreak;
}
