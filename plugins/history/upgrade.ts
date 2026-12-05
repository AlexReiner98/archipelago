/**
 * Sealing a journal kept in clear (spec/vault.md, Migration): a map
 * written before edition 15, or kept in clear until it was moved, has a
 * journal of layout 1. The history plugin at rest seals it in place the
 * first time it loads it, when the types are known (a field's kind decides
 * whether it is sealed):
 *
 * - every sealable value in every entry, checkpoint and snapshot, in log
 *   order, keeping every seq, id and order; each retraction given the
 *   sealed form of the value it removes, whether an entry, a snapshot or a
 *   checkpoint asserted it;
 * - each header's `reason` and `authority.basis` with the set's own key;
 * - the `sealed` index made, and the layout set to 2.
 *
 * Its chain is checked first, and a journal whose chain doesn't hold is
 * left in clear (sealing would sign over what was changed). The values are
 * sealed first (the vault is never called inside the transaction), then
 * written in one transaction, which chains and signs the log again
 * (chain.ts: its values changed on purpose) and commits only when the log
 * replayed makes every item as the log in clear made it, each sealed value
 * read back as the value it sealed: else it rolls back, and the journal is
 * as it was, in clear. The tables are vacuumed after, so no old row
 * version holds the values in clear.
 */
import type { Fact, Header } from "../../spec/changeset.ts";
import type { Json } from "../../spec/common.ts";
import { LIMIT_MAX } from "../../spec/graph.ts";
import type { Place, Sealed } from "../../spec/vault.ts";
import { isSealed } from "../../spec/vault.ts";
import type { Journal } from "./journal.ts";
import { Journal as J, SEALED_LAYOUT } from "./journal.ts";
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
  const chain = await j.verifyChain();
  if (!chain.holds) {
    throw new Error(`history: the journal in clear doesn't hold its chain at ${chain.broken!.at} (${chain.broken!.why}), so it was left in clear: history.verify says more`);
  }
  const T = j.tables;
  const sql = j.sql;
  // What the log makes in clear: what it must make again, sealed.
  const before = (await j.replay()).items;

  /** Each field's value now, and its sealed form where it has one: what a retraction of it carries. */
  const plain = new Map<string, Json>();
  const forms = new Map<string, Sealed>();
  const types = new Map<string, string>();
  /** Each sealed form made, read back as the value it sealed: the check's. */
  const sealedFrom = new Map<string, Json>();

  const sealAll = async (places: (Place & { value: Json })[]) => {
    const out = await s.sealAll(places);
    out.forEach((form, k) => sealedFrom.set(JSON.stringify(form), places[k]!.value));
    return out;
  };

  /** Facts sealed in order: assertions fresh where their kind says so, retractions the form of what they remove. */
  const sealFacts = async (facts: Fact[]): Promise<Fact[]> => {
    for (const [op, id, field, value] of facts) if (op === "+" && field === "type" && typeof value === "string") types.set(id, value);
    const fresh: { i: number; place: Place & { value: Json } }[] = [];
    facts.forEach(([op, id, field, value], i) => {
      if (op === "+" && s.seals(types.get(id), field, value)) fresh.push({ i, place: { id, field, value } });
    });
    const sealed = await sealAll(fresh.map((f) => f.place));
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
    const sealed = await sealAll(fresh.map((f) => f.place));
    fresh.forEach((f, k) => {
      out[f.field] = sealed[k] as unknown as Json;
      forms.set(keyOf(id, f.field), sealed[k]!);
    });
    return out;
  };

  // The log in order: snapshots at their first seq, entries at theirs, a checkpoint after the set it was read at.
  type Event = { seq: number; order: number; kind: "snapshot" | "entry" | "checkpoint"; n: number };
  const events: Event[] = [
    ...(await sql.query<{ n: number; first: number }>(`SELECT n, first FROM ${T.snapshots}`)).map((r): Event => ({ seq: Number(r.first), order: 0, kind: "snapshot", n: Number(r.n) })),
    ...(await sql.query<{ seq: number }>(`SELECT seq FROM ${T.entries}`)).map((r): Event => ({ seq: Number(r.seq), order: 0, kind: "entry", n: Number(r.seq) })),
    ...(await sql.query<{ n: number; seq: number }>(`SELECT n, seq FROM ${T.checkpoints}`)).map((r): Event => ({ seq: Number(r.seq), order: 1, kind: "checkpoint", n: Number(r.n) })),
  ].sort((a, b) => a.seq - b.seq || a.order - b.order);

  // Sealed first, outside any transaction: what each row becomes.
  const entryPuts: { seq: number; header: Header; facts: Fact[] }[] = [];
  const snapPuts: { n: number; facts: Fact[] }[] = [];
  const itemPuts: { n: number; item: string; fields: Record<string, Json> }[] = [];
  let sets = 0;
  for (const ev of events) {
    if (ev.kind === "entry") {
      const [r] = await sql.query<{ id: string; header: Header }>(`SELECT id, header FROM ${T.entries} WHERE seq = $1`, [ev.n]);
      const rows = await sql.query<{ op: "+" | "-"; item: string; field: string; value: Json }>(`SELECT op, item, field, value FROM ${T.facts} WHERE seq = $1 ORDER BY n`, [ev.n]);
      const header = r!.header;
      const facts = await sealFacts(rows.map((x): Fact => [x.op, x.item, x.field, x.value]));
      const head: (Place & { value: Json })[] = [];
      if (typeof header.reason === "string" && header.reason) head.push({ id: r!.id, field: "reason", value: header.reason });
      if (typeof header.authority?.basis === "string" && header.authority.basis) head.push({ id: r!.id, field: "authority.basis", value: header.authority.basis });
      const sealed = await sealAll(head);
      head.forEach((h, k) => {
        if (h.field === "reason") header.reason = sealed[k] as unknown as string;
        else header.authority = { ...header.authority, basis: sealed[k] as unknown as string };
      });
      entryPuts.push({ seq: ev.n, header, facts });
      sets++;
    } else if (ev.kind === "snapshot") {
      const rows = await sql.query<{ op: "+" | "-"; item: string; field: string; value: Json }>(`SELECT op, item, field, value FROM ${T.snapshot_facts} WHERE snap = $1 ORDER BY k`, [ev.n]);
      const [b] = await sql.query<{ body: { count: number } }>(`SELECT body FROM ${T.snapshots} WHERE n = $1`, [ev.n]);
      snapPuts.push({ n: ev.n, facts: await sealFacts(rows.map((x): Fact => [x.op, x.item, x.field, x.value])) });
      sets += Number(b!.body.count);
    } else {
      for (let after = ""; ; ) {
        const rows = await sql.query<{ item: string; fields: Record<string, Json> }>(`SELECT item, fields FROM ${T.checkpoint_items} WHERE n = $1 AND item > $2 ORDER BY item LIMIT $3`, [ev.n, after, LIMIT_MAX]);
        if (!rows.length) break;
        for (const row of rows) itemPuts.push({ n: ev.n, item: row.item, fields: await sealFields(row.item, row.fields) });
        after = rows.at(-1)!.item;
      }
    }
  }

  await sql.tx(async (q) => {
    // A checkpoint left as a draft (a read that didn't end) is no part of the log.
    await q.query(`DELETE FROM ${T.checkpoint_items} WHERE n < 0`);
    for (const e of entryPuts) {
      await q.query(`UPDATE ${T.entries} SET header = $1::json WHERE seq = $2`, [JSON.stringify(e.header), e.seq]);
      for (const [n, f] of e.facts.entries()) await q.query(`UPDATE ${T.facts} SET value = $1::json WHERE seq = $2 AND n = $3`, [JSON.stringify(f[3] ?? null), e.seq, n]);
    }
    for (const p of snapPuts) for (const [k, f] of p.facts.entries()) await q.query(`UPDATE ${T.snapshot_facts} SET value = $1::json WHERE snap = $2 AND k = $3`, [JSON.stringify(f[3] ?? null), p.n, k]);
    for (const p of itemPuts) await q.query(`UPDATE ${T.checkpoint_items} SET fields = $1::json WHERE n = $2 AND item = $3`, [JSON.stringify(p.fields), p.n, p.item]);
    // The sealed form of each field now: the projection a later retraction reads.
    await q.query(`DELETE FROM ${T.sealed}`);
    for (const [k, form] of forms) {
      const at = k.indexOf("\0");
      await q.query(`INSERT INTO ${T.sealed} (item, field, value) VALUES ($1, $2, $3::json)`, [k.slice(0, at), k.slice(at + 1), JSON.stringify(form)]);
    }
    await q.query(`UPDATE ${T.meta} SET value = $1 WHERE key = 'layout'`, [SEALED_LAYOUT]);
    await q.query(`INSERT INTO ${T.meta} (key, value) VALUES ('sealed', '1') ON CONFLICT (key) DO UPDATE SET value = '1'`);
    // Its values changed on purpose: chained and signed again, in order.
    await j.rechain(q);

    // The check: the sealed log, replayed in this transaction and each sealed value read back, makes every item as the log in clear did.
    const after = (await J.within(j, q).replay()).items;
    const wrong: string[] = [];
    for (const id of new Set([...before.keys(), ...after.keys()])) {
      const made = Object.fromEntries(Object.entries(after.get(id) ?? {}).map(([f, v]) => [f, isSealed(v) ? (sealedFrom.get(JSON.stringify(v)) ?? v) : v]));
      if (!same(sortKeys(after.has(id) ? made : undefined), sortKeys(before.get(id))) && wrong.length < 5) wrong.push(id);
    }
    if (wrong.length) throw new Error(`history: sealing the journal in clear would change what its log makes (${wrong.join(", ")}): it was left in clear, as it was`);
  });
  j.sealed = true;
  j.needsSealing = false;
  // Nothing in clear left in an old row version.
  for (const t of [T.entries, T.facts, T.snapshot_facts, T.checkpoint_items]) await sql.exec(`VACUUM ${t}`);
  return { sets, items: before.size };
}

function sortKeys(o: Record<string, Json> | undefined): Record<string, Json> | undefined {
  return o ? Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1))) : undefined;
}
