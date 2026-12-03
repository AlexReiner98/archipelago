/**
 * vault: content sealed per item, so an item can be forgotten while the
 * change set log stays add-only. Edition 15, proposed. See vault.md.
 *
 * The graph's tables stay plaintext; what is sealed is the log at rest:
 * the journal's entries, inverses, checkpoints and snapshots. A value is
 * sealed with the key of what it belongs to (an item, a link, a change
 * set's header), the keys are kept in the vault, outside the log, and
 * forgetting an item destroys its key and leaves each of its sealed
 * values as the digest it already had.
 */
import type { Capability, Dispose, Id, Json, Page, PageRequest, Term } from "./common.ts";
import type { ChangeSetId } from "./changeset.ts";
import type { FieldKind } from "./types.ts";

/**
 * A value sealed with its item's key: AES-256-GCM, a 12-byte random
 * nonce, the 16-byte tag after the ciphertext, both base64url. Exactly
 * these three keys, so no plaintext value is ever taken for one (a value
 * that would be is sealed, never clear). `$k` is the key's version
 * (1 until keys rotate). The key is named by where the value sits: the
 * fact's `id`, or the change set's id for a header's free text.
 */
export interface Sealed {
  $k: number;
  $n: string;
  $c: string;
}

/**
 * What a sealed value becomes when its key is forgotten: the hex SHA-256
 * of its nonce bytes then its ciphertext-and-tag bytes. A sealed value
 * has its digest from the start, so a fact and the retraction that names
 * it by the same sealed form have the same digest, before a forget and
 * after it.
 */
export interface Digest {
  $h: string;
}

export const isSealed = (v: unknown): v is Sealed =>
  typeof v === "object" && v !== null && !Array.isArray(v) && Object.keys(v).length === 3 && "$k" in v && "$n" in v && "$c" in v;

export const isDigest = (v: unknown): v is Digest =>
  typeof v === "object" && v !== null && !Array.isArray(v) && Object.keys(v).length === 1 && typeof (v as { $h?: unknown }).$h === "string";

/**
 * The additional authenticated data a value is sealed under: the map the
 * key was made on, the id the key is for, and the field, so a sealed
 * value can't be moved to another map, item or field and still open. A
 * header's free text is under the change set's id, field `reason` or
 * `authority.basis`.
 */
export function aad(map: string, id: Id, field: string): string {
  return `archipelago-seal\0${map}\0${id}\0${field}`;
}

/**
 * Before sealing, a value's JSON of at least this many bytes is
 * compressed (raw deflate) when that makes it smaller, and its plaintext
 * is then a zero byte and the deflated JSON. JSON never begins with a
 * zero byte, so a reader tells the two apart.
 */
export const SQUEEZE_FROM = 128;

/**
 * Fields whose values stay clear on every item: what routes, orders,
 * links and verifies without a key. `forgotten` is the forget's own mark.
 */
export const CLEAR_FIELDS = ["type", "from", "to", "forgotten"] as const;

/**
 * Field kinds (types.ts) whose values stay clear: another item's id, one
 * of a declared choice (a status among them), a flag. Text, numbers,
 * dates and JSON are someone's words or figures, and are sealed.
 */
export const CLEAR_KINDS: readonly FieldKind[] = ["id", "choice", "boolean"];

/**
 * Whether a field's value is sealed, given its declared kind on the
 * item's type (absent: not declared). Anything not known to be
 * structure is sealed. Decided once, when the value is written: a sealed
 * value says it is one, so no reader needs the schema.
 */
export function sealable(field: string, kind?: FieldKind): boolean {
  if ((CLEAR_FIELDS as readonly string[]).includes(field)) return false;
  return !(kind && CLEAR_KINDS.includes(kind));
}

/** The header fields that are free text, sealed with the change set's own key. */
export const HEADER_SEALED = ["reason", "authority.basis"] as const;

/** The action that forgets an item, which the spec reserves beside `history.undo`. */
export const FORGET = "history.forget";

/** `history.forget`'s input. */
export interface ForgetInput {
  /** The item forgotten, with the links that have it at either end. */
  item: Id;
  /**
   * Change sets whose `reason` and `authority.basis` go with it: only
   * those the person chose from what the provider offered (at most
   * LIMIT_MAX). None by default.
   */
  sets?: ChangeSetId[];
}

/** Refusal codes the vault and the forget use. */
export const CODES = {
  /** A value, an item or a change set's header whose key is forgotten: it can't be opened, written to or undone. */
  forgotten: "vault.forgotten",
  /** A sealed value whose key is there and doesn't open it: changed after it was sealed, or moved. */
  broken: "vault.broken",
  /** A forget asked on an agent's own judgement: it needs a person's word (`authority.of: "human"`). */
  authority: "vault.authority",
} as const;

/** A value to seal or open: where it sits, and the value. */
export interface Place {
  /** The item or link it is a field of, or the change set whose header holds it. */
  id: Id;
  field: string;
}

/** `vault.seal`. Given to the journal's provider and to what reads the log for a person or a peer. */
export interface VaultSeal {
  /** The id the vault makes once and seals under (`aad`): not a map's name, which can change. */
  map(): Promise<string>;
  /**
   * Seals each value with the key of its `id`, made with it where the
   * vault has none. Refused (`vault.forgotten`) for an id whose key is
   * forgotten: nothing is written to a forgotten item. At most LIMIT_MAX.
   */
  seal(values: (Place & { value: Json })[]): Promise<Sealed[]>;
  /**
   * Opens each: the value, or its digest where its key is forgotten. A
   * value whose key is there and doesn't open is `broken` (it never reads
   * as a value). A digest given comes back as it is. At most LIMIT_MAX.
   */
  open(values: (Place & { value: Sealed | Digest })[]): Promise<({ value: Json } | { digest: Digest } | { broken: true })[]>;
}

/** One forgotten key: its id and when. The vault keeps these for good; they name no content. */
export interface Tombstone {
  id: Id;
  at: string;
}

/** `vault.forget`. Given only to the provider of `history.forget`. */
export interface VaultForget {
  /**
   * Destroys every version of these ids' keys and writes their
   * tombstones, in one transaction, for real: the store keeps no copy of
   * a key it deleted (SQLite with `secure_delete` on, its write-ahead log
   * truncated after). Calling it again for a forgotten id is harmless. At
   * most LIMIT_MAX.
   */
  forget(ids: Id[]): Promise<{ forgotten: Id[] }>;
}

/** `vault.forgotten`. For every plugin that keeps sealed values, so it digests them. */
export interface VaultForgotten {
  /** Which of these ids are forgotten. At most LIMIT_MAX. */
  has(ids: Id[]): Promise<Id[]>;
  /** Tombstones in the order they were written, a page at a time: a holder that was away catches up. */
  since(page?: PageRequest): Promise<Page<Tombstone>>;
  /** Calls `on` with each tombstone written from now. */
  watch(on: (t: Tombstone) => void): Dispose;
}

export interface Capabilities {
  "vault.seal": VaultSeal;
  "vault.forget": VaultForget;
  "vault.forgotten": VaultForgotten;
}

export const capabilities: Capability[] = [
  { key: "vault.seal", since: 15, doc: "Seals values with the key of what they belong to, made with them, and opens them; a forgotten one reads as its digest." },
  { key: "vault.forget", since: 15, doc: "Destroys keys for real and keeps their tombstones: what they sealed is never opened again." },
  { key: "vault.forgotten", since: 15, doc: "Which keys are forgotten, in order and live, so every holder of sealed values digests them." },
];

/** The vault vocabulary, edition 15. */
export const terms: Term[] = [
  { term: "sealed", doc: "A value encrypted with the key of the item, link or change set it belongs to, kept so in the log at rest.", since: 15 },
  { term: "digest", doc: "What a sealed value becomes once its key is forgotten: the hash it always had, which still matches the retraction that named it.", since: 15 },
  { term: "forget", doc: "Destroying an item's key so its content can't be read from the log again; the one change that can't be undone.", since: 15 },
];
