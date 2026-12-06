/**
 * Passkeys (WebAuthn), the server's half: checks what a browser answers to
 * `navigator.credentials.create` and `.get`. No attestation is asked for or
 * trusted: a passkey is the key its browser says it made, as with any site
 * that asks for none. The page sends the key as the browser gives it
 * (`response.getPublicKey()`, SPKI), so no CBOR is read here.
 *
 * Pure but for node:crypto: every input in, a verdict or the words of why
 * not out. Tested in test/signin.test.ts with keys the test makes.
 */
import { createHash, createPublicKey, verify } from "node:crypto";

/** The algorithms a passkey may use, as COSE numbers: ES256, EdDSA, RS256. */
export const ALGS = [-7, -8, -257] as const;

export const b64u = (b: Uint8Array | Buffer): string => Buffer.from(b).toString("base64url");
export const unb64u = (s: string): Buffer => Buffer.from(s, "base64url");
const sha256 = (b: Uint8Array | string): Buffer => createHash("sha256").update(b).digest();

/** What this map is to a passkey: its relying party's id (a host name) and the page's origin. */
export interface Party {
  rpId: string;
  origin: string;
}

/** A browser's answer to `create`, as the page sends it: each binary value base64url. */
export interface Made {
  id: string;
  clientDataJSON: string;
  authenticatorData: string;
  publicKey: string;
  alg: number;
}

/** A browser's answer to `get`, as the page sends it. */
export interface Asserted {
  id: string;
  clientDataJSON: string;
  authenticatorData: string;
  signature: string;
}

/** A passkey kept: its id, its public key (SPKI, base64url), its algorithm and the last count its authenticator gave. */
export interface Kept {
  id: string;
  key: string;
  alg: number;
  count: number;
}

type No = { error: string };

/** Checks the client data: what was asked, the challenge given, the page's own origin. */
function clientData(raw: string, type: string, challenge: string, party: Party): No | undefined {
  let data: { type?: unknown; challenge?: unknown; origin?: unknown };
  try {
    data = JSON.parse(unb64u(raw).toString("utf8"));
  } catch {
    return { error: "passkey: the browser's answer can't be read" };
  }
  if (data.type !== type) return { error: `passkey: the browser answered ${String(data.type)}, not ${type}` };
  if (data.challenge !== challenge) return { error: "passkey: the answer is for another sign-in; try again" };
  if (data.origin !== party.origin) return { error: `passkey: made on ${String(data.origin)}, not on this map's page` };
  return undefined;
}

/** Checks the authenticator data: for this map, and a person was present. Answers its count. */
function authData(raw: Buffer, party: Party): { count: number; flags: number } | No {
  if (raw.length < 37) return { error: "passkey: the authenticator's data is too short" };
  if (!raw.subarray(0, 32).equals(sha256(party.rpId))) return { error: "passkey: made for another site" };
  const flags = raw[32]!;
  if (!(flags & 0x01)) return { error: "passkey: no one was present at the authenticator" };
  return { count: raw.readUInt32BE(33), flags };
}

/** A new passkey, checked: the key to keep, or why not. */
export function checkMade(made: Made, challenge: string, party: Party): Kept | No {
  const bad = clientData(made.clientDataJSON, "webauthn.create", challenge, party);
  if (bad) return bad;
  if (!(ALGS as readonly number[]).includes(made.alg)) return { error: `passkey: algorithm ${made.alg} isn't one this map takes` };
  const raw = unb64u(made.authenticatorData);
  const a = authData(raw, party);
  if ("error" in a) return a;
  // The credential the authenticator says it made is the one the browser names.
  if (!(a.flags & 0x40) || raw.length < 55) return { error: "passkey: the authenticator named no new key" };
  const len = raw.readUInt16BE(53);
  const id = raw.subarray(55, 55 + len);
  if (id.length !== len || b64u(id) !== made.id) return { error: "passkey: the key's id doesn't match the authenticator's" };
  try {
    createPublicKey({ key: unb64u(made.publicKey), format: "der", type: "spki" });
  } catch {
    return { error: "passkey: the public key can't be read" };
  }
  return { id: made.id, key: made.publicKey, alg: made.alg, count: a.count };
}

/** A sign-in with a kept passkey, checked: its new count, or why not. */
export function checkAsserted(got: Asserted, kept: Kept, challenge: string, party: Party): { count: number } | No {
  if (got.id !== kept.id) return { error: "passkey: not this key" };
  const bad = clientData(got.clientDataJSON, "webauthn.get", challenge, party);
  if (bad) return bad;
  const raw = unb64u(got.authenticatorData);
  const a = authData(raw, party);
  if ("error" in a) return a;
  const signed = Buffer.concat([raw, sha256(unb64u(got.clientDataJSON))]);
  const key = createPublicKey({ key: unb64u(kept.key), format: "der", type: "spki" });
  let ok = false;
  try {
    ok = verify(kept.alg === -8 ? null : "sha256", signed, kept.alg === -7 ? { key, dsaEncoding: "der" } : key, unb64u(got.signature));
  } catch {
    ok = false;
  }
  if (!ok) return { error: "passkey: the signature doesn't match the key" };
  // A count that doesn't move up means a copied key; 0 and 0 is an authenticator that keeps none.
  if ((a.count !== 0 || kept.count !== 0) && a.count <= kept.count) return { error: "passkey: this key's count went back; it may have been copied" };
  return { count: a.count };
}
