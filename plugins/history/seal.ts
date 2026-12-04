/**
 * Sealing the journal (spec/vault.md, edition 15). The graph is plaintext
 * and the journal is the stage after it: each committed set is sealed
 * before it is written, and what is read from the journal is opened for
 * its reader.
 *
 * - An assertion of a sealable field (`sealable`, by the field's kind on
 *   the item's type as `types.read` has it now) is sealed fresh with its
 *   item's key, every time.
 * - A retraction carries the very sealed form of the assertion it takes
 *   back: the field's sealed value in the journal now (`Journal.sealedOf`),
 *   never sealed again, so the two are the same bytes and `inverse()`
 *   still needs nothing but the facts.
 * - A header's `reason` and `authority.basis` are sealed with the set's own
 *   key; a checkpoint's fields with each item's key, reusing the form the
 *   log holds where it holds one.
 * - Opening: a value, or its digest where its key is forgotten. A value
 *   that won't open (`broken`) reads as its digest too, and verify names
 *   it.
 */
import type { Committed, Fact, Header, Proposed } from "../../spec/changeset.ts";
import { inverse } from "../../spec/changeset.ts";
import type { Json } from "../../spec/common.ts";
import { Refused } from "../../spec/common.ts";
import type { GraphRead } from "../../spec/graph.ts";
import { LIMIT_MAX } from "../../spec/graph.ts";
import type { FieldKind, TypesRead } from "../../spec/types.ts";
import type { Digest, Place, Sealed, VaultSeal } from "../../spec/vault.ts";
import { CLEAR_FIELDS, CODES, isDigest, isSealed, sealable } from "../../spec/vault.ts";
import { digestOf } from "../vault/crypto.ts";
import type { Entry, Journal, Snapshot } from "./journal.ts";

const by = { plugin: "history" };
const keyOf = (id: string, field: string) => `${id}\0${field}`;

/** What opening gave for one value. */
export type Opened = { value: Json } | { digest: Digest } | { broken: Digest };

/** Fields: each item's, as the log or the graph holds them. */
type Fields = Record<string, Json>;

export class Sealer {
  private readonly vault: VaultSeal;
  private readonly types: TypesRead;
  private readonly graph: GraphRead;
  private readonly journal: Journal;

  constructor(vault: VaultSeal, types: TypesRead, graph: GraphRead, journal: Journal) {
    this.vault = vault;
    this.types = types;
    this.graph = graph;
    this.journal = journal;
  }

  /** A field's declared kind on a type, now: undefined where it isn't declared (and so is sealed). */
  kindOf(type: string | undefined, field: string): FieldKind | undefined {
    if (!type) return undefined;
    const info = this.types.get(type);
    return info?.fields?.[field]?.kind;
  }

  /** Whether a value is written sealed: its field's kind says so, or it has a sealed value's or a digest's shape (someone's data). */
  private seals(type: string | undefined, field: string, value: Json): boolean {
    return sealable(field, this.kindOf(type, field)) || isSealed(value) || isDigest(value);
  }

  /** Seals values, LIMIT_MAX a call. */
  private async sealAll(values: (Place & { value: Json })[]): Promise<Sealed[]> {
    const out: Sealed[] = [];
    for (let i = 0; i < values.length; i += LIMIT_MAX) out.push(...(await this.vault.seal(values.slice(i, i + LIMIT_MAX))));
    return out;
  }

  /** The type of each id the graph holds now, for ids whose set doesn't say. */
  private async typesOf(ids: string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    for (let i = 0; i < ids.length; i += LIMIT_MAX) {
      const batch = ids.slice(i, i + LIMIT_MAX);
      const got = await this.graph.get(batch);
      batch.forEach((id, k) => {
        if (got[k]) out.set(id, got[k]!.type);
      });
    }
    return out;
  }

  /** A committed set as the journal keeps it: content sealed, retractions carrying the sealed form they take back. */
  async sealSet(c: Committed): Promise<Committed> {
    const types = new Map<string, string>();
    for (const [, id, field, value] of c.facts) if (field === "type" && typeof value === "string") types.set(id, value);
    const ask = [...new Set(c.facts.filter(([op, id, field]) => op === "+" && !types.has(id) && !(CLEAR_FIELDS as readonly string[]).includes(field)).map(([, id]) => id))];
    for (const [id, t] of await this.typesOf(ask)) types.set(id, t);

    const fresh: { i: number; place: Place & { value: Json } }[] = [];
    c.facts.forEach(([op, id, field, value], i) => {
      if (op === "+" && this.seals(types.get(id), field, value)) fresh.push({ i, place: { id, field, value } });
    });
    const header: Header = { ...c.header, authority: { ...c.header.authority } };
    const head: (Place & { value: Json })[] = [];
    if (typeof header.reason === "string" && header.reason) head.push({ id: c.id, field: "reason", value: header.reason });
    if (typeof header.authority.basis === "string" && header.authority.basis) head.push({ id: c.id, field: "authority.basis", value: header.authority.basis });
    const sealed = await this.sealAll([...fresh.map((f) => f.place), ...head]);
    const byIndex = new Map(fresh.map((f, k) => [f.i, sealed[k]!]));
    head.forEach((h, k) => {
      const s = sealed[fresh.length + k]! as unknown as string;
      if (h.field === "reason") header.reason = s;
      else header.authority.basis = s;
    });

    // In order: a retraction takes the form its field holds at that point, in this set or the journal.
    const stored = this.journal.sealedOf(c.facts.filter(([op]) => op === "-").map(([, id, field]) => [id, field] as const));
    const now = new Map<string, Sealed | null>();
    const facts: Fact[] = c.facts.map(([op, id, field, value], i) => {
      const k = keyOf(id, field);
      if (op === "+") {
        const s = byIndex.get(i);
        now.set(k, s ?? null);
        return ["+", id, field, (s as Json | undefined) ?? value];
      }
      const form = now.has(k) ? now.get(k) : stored.get(k);
      now.set(k, null);
      return ["-", id, field, (form as Json | null | undefined) ?? value];
    });
    return { ...c, header, facts };
  }

  /**
   * Where a set would write a sealed value on an id whose key is
   * forgotten (`forgotten` answers which are): each assertion of a field
   * sealed by its kind. Clear fields (a status, a link's ends) are not
   * among them: those a forgotten item keeps, and may still change.
   */
  async forgottenWrites(c: Proposed, forgotten: (ids: string[]) => Promise<string[]>): Promise<Place[]> {
    const ids = [...new Set(c.facts.filter(([op]) => op === "+").map(([, id]) => id))];
    const gone = new Set<string>();
    for (let i = 0; i < ids.length; i += LIMIT_MAX) for (const id of await forgotten(ids.slice(i, i + LIMIT_MAX))) gone.add(id);
    if (!gone.size) return [];
    const types = new Map<string, string>();
    for (const [, id, field, value] of c.facts) if (field === "type" && typeof value === "string") types.set(id, value);
    for (const [id, t] of await this.typesOf([...gone].filter((id) => !types.has(id)))) types.set(id, t);
    return c.facts.filter(([op, id, field, value]) => op === "+" && gone.has(id) && this.seals(types.get(id), field, value)).map(([, id, field]) => ({ id, field }));
  }

  /**
   * A checkpoint's items as the journal keeps them: each field the log
   * holds sealed keeps that form; one it doesn't (a log begun late) is
   * sealed fresh where its kind says so.
   */
  async sealItems(items: [string, Fields][]): Promise<[string, Fields][]> {
    const stored = this.journal.sealedOf(items.flatMap(([id, f]) => Object.keys(f).map((field) => [id, field] as const)));
    const fresh: { item: number; field: string; place: Place & { value: Json } }[] = [];
    const out: [string, Fields][] = items.map(([id, f], n) => {
      const fields: Fields = {};
      for (const [field, value] of Object.entries(f)) {
        const s = stored.get(keyOf(id, field));
        if (s) fields[field] = s as unknown as Json;
        else {
          fields[field] = value;
          if (this.seals(typeof f.type === "string" ? f.type : undefined, field, value)) fresh.push({ item: n, field, place: { id, field, value } });
        }
      }
      return [id, fields];
    });
    const sealed = await this.sealAll(fresh.map((x) => x.place));
    fresh.forEach((x, k) => {
      out[x.item]![1][x.field] = sealed[k]! as unknown as Json;
    });
    return out;
  }

  /** Opens values where they sit, LIMIT_MAX a call; a value in clear is itself. */
  async open(values: (Place & { value: Json })[]): Promise<Opened[]> {
    const out: Opened[] = new Array(values.length);
    const ask: { i: number; place: Place & { value: Sealed | Digest } }[] = [];
    values.forEach((v, i) => {
      if (isSealed(v.value) || isDigest(v.value)) ask.push({ i, place: v as unknown as Place & { value: Sealed | Digest } });
      else out[i] = { value: v.value };
    });
    for (let s = 0; s < ask.length; s += LIMIT_MAX) {
      const batch = ask.slice(s, s + LIMIT_MAX);
      const got = await this.vault.open(batch.map((b) => b.place));
      batch.forEach((b, k) => {
        const r = got[k]!;
        out[b.i] = "broken" in r ? { broken: isSealed(b.place.value) ? digestOf(b.place.value) : (b.place.value as Digest) } : r;
      });
    }
    return out;
  }

  /** What a reader is shown for an opened value: the value, else its digest. */
  static shown(o: Opened): Json {
    return "value" in o ? o.value : "digest" in o ? (o.digest as unknown as Json) : (o.broken as unknown as Json);
  }

  /** Facts opened for a reader. */
  async openFacts(facts: readonly Fact[]): Promise<Fact[]> {
    const got = await this.open(facts.map(([, id, field, value]) => ({ id, field, value })));
    return facts.map(([op, id, field], i) => [op, id, field, Sealer.shown(got[i]!)]);
  }

  /** Entries opened for a reader: facts, inverse and the header's free text. */
  async openEntries(entries: Entry[]): Promise<Entry[]> {
    const places: (Place & { value: Json })[] = [];
    for (const e of entries) {
      for (const [, id, field, value] of e.facts) places.push({ id, field, value });
      places.push({ id: e.id, field: "reason", value: e.header.reason as Json });
      places.push({ id: e.id, field: "authority.basis", value: (e.header.authority?.basis ?? null) as Json });
    }
    const got = await this.open(places);
    let k = 0;
    return entries.map((e) => {
      const facts: Fact[] = e.facts.map(([op, id, field]) => [op, id, field, Sealer.shown(got[k++]!)]);
      const reason = Sealer.shown(got[k++]!);
      const basis = Sealer.shown(got[k++]!);
      const authority = { ...e.header.authority };
      if (authority.basis !== undefined) authority.basis = basis as string;
      return {
        ...e,
        header: { ...e.header, reason: reason as string, authority },
        facts,
        // The inverse of the facts, opened: the same values, the ops flipped (spec/changeset.ts).
        inverse: inverse(facts),
      };
    });
  }

  /** Items' fields opened for a reader. */
  async openItems(items: { id: string; fields: Fields }[]): Promise<{ id: string; fields: Fields }[]> {
    const places = items.flatMap(({ id, fields }) => Object.entries(fields).map(([field, value]) => ({ id, field, value })));
    const got = await this.open(places);
    let k = 0;
    return items.map(({ id, fields }) => ({ id, fields: Object.fromEntries(Object.keys(fields).map((f) => [f, Sealer.shown(got[k++]!)])) }));
  }

  async openSnapshots(snaps: Snapshot[]): Promise<Snapshot[]> {
    return Promise.all(snaps.map(async (s) => ({ ...s, facts: await this.openFacts(s.facts) })));
  }

  /**
   * An inverse opened to apply: every value as it was. Refused where one
   * is forgotten (`vault.forgotten`) or won't open (`vault.broken`),
   * naming the items and fields.
   */
  async openToApply(facts: readonly Fact[]): Promise<Fact[]> {
    const got = await this.open(facts.map(([, id, field, value]) => ({ id, field, value })));
    const gone: { id: string; field: string }[] = [];
    const broken: { id: string; field: string }[] = [];
    facts.forEach(([, id, field], i) => {
      const o = got[i]!;
      if ("digest" in o) gone.push({ id, field });
      else if ("broken" in o) broken.push({ id, field });
    });
    if (gone.length) throw new Refused({ code: CODES.forgotten, message: `It would write back ${gone.length} forgotten value(s): ${[...new Set(gone.map((g) => g.id))].join(", ")}.`, by, detail: gone });
    if (broken.length) throw new Refused({ code: CODES.broken, message: `${broken.length} value(s) in it don't open with their keys: changed after they were sealed, or moved.`, by, detail: broken });
    return got.map((o, i) => [facts[i]![0], facts[i]![1], facts[i]![2], (o as { value: Json }).value]);
  }
}
