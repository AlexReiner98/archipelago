/**
 * Sealing a journal kept in clear (spec/vault.md, Migration): a map
 * written before edition 15, once its stores are encrypted at rest
 * (`npm run vault -- migrate`), has a journal of layout 1. The history
 * plugin at rest seals it in place the first time it loads it, when the
 * types are known (a field's kind decides whether it is sealed):
 *
 * - every sealable value in every entry, checkpoint and snapshot, in log
 *   order, keeping every seq, id and order; each retraction given the
 *   sealed form of the value it removes, whether an entry, a snapshot or a
 *   checkpoint asserted it;
 * - each header's `reason` and `authority.basis` with the set's own key;
 * - the `sealed` index made, and the layout set to 2.
 *
 * All of it in one transaction, which commits only when the log replayed
 * and opened makes every item as the log in clear made it: else it rolls
 * back, and the journal is as it was, in clear. Stopped anywhere, it
 * starts again from the journal in clear. After it, the store is vacuumed
 * (`secure_delete` is on at rest) and its write-ahead log truncated, so no
 * page holds the values in clear.
 */
import type { Fact, Header } from "../../spec/changeset.ts";
import { inverse } from "../../spec/changeset.ts";
import type { Json } from "../../spec/common.ts";
import { LIMIT_MAX } from "../../spec/graph.ts";
import type { Place, Sealed } from "../../spec/vault.ts";
import type { Journal, Snapshot } from "./journal.ts";
import { SEALED_LAYOUT } from "./journal.ts";
import type { Sealer } from "./seal.ts";

const same = (a: Json | undefined, b: Json | undefined) => JSON.stringify(a) === JSON.stringify(b);
const keyOf = (id: string, field: string) => `${id}\0${field}`;

/** What sealing a journal did: how many sets, and how many items its log makes. */
export interface LogSealed {
  sets: number;
  items: number;
}

export async function sealLog(j: Journal, s: Sealer): Promise<LogSealed> {
  if (!j.needsSealing) return { sets: 0, items: 0 };
  const db = j.db;
  // What the log makes in clear: what it must make again, sealed and opened.
  const before = j.replay().items;

  /** Each field's value now, and its sealed form where it has one: what a retraction of it carries. */
  const plain = new Map<string, Json>();
  const forms = new Map<string, Sealed>();
  const types = new Map<string, string>();

  /** Facts sealed in order: assertions fresh where their kind says so, retractions the form of what they remove. */
  const sealFacts = async (facts: Fact[]): Promise<Fact[]> => {
    for (const [op, id, field, value] of facts) if (op === "+" && field === "type" && typeof value === "string") types.set(id, value);
    const fresh: { i: number; place: Place & { value: Json } }[] = [];
    facts.forEach(([op, id, field, value], i) => {
      if (op === "+" && s.seals(types.get(id), field, value)) fresh.push({ i, place: { id, field, value } });
    });
    const sealed = await s.sealAll(fresh.map((f) => f.place));
    const byIndex = new Map(fresh.map((f, k) => [f.i, sealed[k]!]));
    return facts.map(([op, id, field, value], i): Fact => {
      const k = keyOf(id, field);
      if (op === "+") {
        const form = byIndex.get(i);
        plain.set(k, value);
        if (form) forms.set(k, form);
        else forms.delete(k);
        return ["+", id, field, (form as unknown as Json) ?? value];
      }
      const form = same(plain.get(k), value) ? forms.get(k) : undefined;
      plain.delete(k);
      forms.delete(k);
      return ["-", id, field, (form as unknown as Json) ?? value];
    });
  };

  /** A checkpoint's fields: the form the log holds for the same value, else sealed fresh where its kind says so. */
  const sealFields = async (id: string, fields: Record<string, Json>): Promise<Record<string, Json>> => {
    if (typeof fields.type === "string") types.set(id, fields.type);
    const out: Record<string, Json> = {};
    const fresh: { field: string; place: Place & { value: Json } }[] = [];
    for (const [field, value] of Object.entries(fields)) {
      const k = keyOf(id, field);
      const form = same(plain.get(k), value) ? forms.get(k) : undefined;
      if (form) out[field] = form as unknown as Json;
      else {
        out[field] = value;
        if (s.seals(types.get(id), field, value)) fresh.push({ field, place: { id, field, value } });
      }
      plain.set(k, value);
    }
    const sealed = await s.sealAll(fresh.map((f) => f.place));
    fresh.forEach((f, k) => {
      out[f.field] = sealed[k] as unknown as Json;
      forms.set(keyOf(id, f.field), sealed[k]!);
    });
    return out;
  };

  // The log in order: snapshots at their first seq, entries at theirs, a checkpoint after the set it was read at.
  type Event = { seq: number; order: number; kind: "snapshot" | "entry" | "checkpoint"; n: number };
  const events: Event[] = [
    ...(db.prepare("SELECT n, first FROM snapshots").all() as { n: number; first: number }[]).map((r): Event => ({ seq: r.first, order: 0, kind: "snapshot", n: r.n })),
    ...(db.prepare("SELECT seq FROM entries").all() as { seq: number }[]).map((r): Event => ({ seq: r.seq, order: 0, kind: "entry", n: r.seq })),
    ...(db.prepare("SELECT n, seq FROM checkpoints").all() as { n: number; seq: number }[]).map((r): Event => ({ seq: r.seq, order: 1, kind: "checkpoint", n: r.n })),
  ].sort((a, b) => a.seq - b.seq || a.order - b.order);

  let sets = 0;
  db.exec("BEGIN IMMEDIATE");
  try {
    // A checkpoint left as a draft (a read that didn't end) is no part of the log.
    db.prepare("DELETE FROM checkpoint_items WHERE n < 0").run();
    const entry = db.prepare("SELECT id, header, facts FROM entries WHERE seq = ?");
    const putEntry = db.prepare("UPDATE entries SET header = ?, facts = ?, inverse = ? WHERE seq = ?");
    const snap = db.prepare("SELECT body FROM snapshots WHERE n = ?");
    const putSnap = db.prepare("UPDATE snapshots SET body = ? WHERE n = ?");
    const putItem = db.prepare("UPDATE checkpoint_items SET fields = ? WHERE n = ? AND id = ?");
    for (const ev of events) {
      if (ev.kind === "entry") {
        const r = entry.get(ev.n) as { id: string; header: string; facts: string };
        const header = JSON.parse(r.header) as Header;
        const facts = await sealFacts(JSON.parse(r.facts) as Fact[]);
        const head: (Place & { value: Json })[] = [];
        if (typeof header.reason === "string" && header.reason) head.push({ id: r.id, field: "reason", value: header.reason });
        if (typeof header.authority?.basis === "string" && header.authority.basis) head.push({ id: r.id, field: "authority.basis", value: header.authority.basis });
        const sealed = await s.sealAll(head);
        head.forEach((h, k) => {
          if (h.field === "reason") header.reason = sealed[k] as unknown as string;
          else header.authority = { ...header.authority, basis: sealed[k] as unknown as string };
        });
        putEntry.run(JSON.stringify(header), JSON.stringify(facts), JSON.stringify(inverse(facts)), ev.n);
        sets++;
      } else if (ev.kind === "snapshot") {
        const body = JSON.parse((snap.get(ev.n) as { body: string }).body) as Omit<Snapshot, "n">;
        body.facts = await sealFacts(body.facts);
        putSnap.run(JSON.stringify(body), ev.n);
        sets += body.count;
      } else {
        // A page at a time: the store takes no write while a read is open on it.
        for (let after = ""; ; ) {
          const rows = db.prepare("SELECT id, fields FROM checkpoint_items WHERE n = ? AND id > ? ORDER BY id LIMIT ?").all(ev.n, after, LIMIT_MAX) as { id: string; fields: string }[];
          if (!rows.length) break;
          for (const row of rows) putItem.run(JSON.stringify(await sealFields(row.id, JSON.parse(row.fields) as Record<string, Json>)), ev.n, row.id);
          after = rows.at(-1)!.id;
        }
      }
    }
    // The sealed form of each field now: the projection a later retraction reads.
    db.prepare("DELETE FROM sealed").run();
    const put = db.prepare("INSERT INTO sealed (id, field, value) VALUES (?, ?, ?)");
    for (const [k, form] of forms) {
      const at = k.indexOf("\0");
      put.run(k.slice(0, at), k.slice(at + 1), JSON.stringify(form));
    }
    db.prepare("UPDATE meta SET value = ? WHERE key = 'layout'").run(SEALED_LAYOUT);
    db.prepare("INSERT INTO meta (key, value) VALUES ('sealed', '1') ON CONFLICT (key) DO UPDATE SET value = '1'").run();

    // The check: the sealed log, replayed and opened, makes every item as the log in clear did.
    const after = j.replay().items;
    const ids = new Set([...before.keys(), ...after.keys()]);
    const wrong: string[] = [];
    const list = [...ids];
    for (let i = 0; i < list.length; i += LIMIT_MAX) {
      const batch = list.slice(i, i + LIMIT_MAX);
      const places = batch.flatMap((id) => Object.entries(after.get(id) ?? {}).map(([field, value]) => ({ id, field, value })));
      const opened = await s.open(places);
      const made = new Map<string, Record<string, Json>>();
      places.forEach((p, k) => {
        const o = opened[k]!;
        const f = made.get(p.id) ?? {};
        f[p.field] = "value" in o ? o.value : (o as unknown as Json);
        made.set(p.id, f);
      });
      for (const id of batch) if (!same(sortKeys(made.get(id)), sortKeys(before.get(id))) && wrong.length < 5) wrong.push(id);
    }
    if (wrong.length) throw new Error(`history: sealing the journal in clear would change what its log makes (${wrong.join(", ")}): it was left in clear, as it was`);
    db.exec("COMMIT");
  } catch (err) {
    if (db.inTransaction) db.exec("ROLLBACK");
    throw err;
  }
  j.sealed = true;
  j.needsSealing = false;
  // Nothing in clear left in a free page or the write-ahead log.
  if (!db.memory) {
    db.exec("VACUUM");
    db.pragma("wal_checkpoint(TRUNCATE)");
  }
  return { sets, items: before.size };
}

function sortKeys(o: Record<string, Json> | undefined): Record<string, Json> | undefined {
  return o ? Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1))) : undefined;
}
