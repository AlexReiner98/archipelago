/**
 * Moving a journal kept in SQLite (`history.sqlite`, before issue #99) into
 * the map's Postgres database: `npm run vault -- migrate` calls `fromSqlite`
 * with the old file opened read-only (its key applied) and the store
 * `history` of the new database.
 *
 * Every row is copied into the newest layout (`MIGRATIONS`), keeping each
 * seq, id and order and the layout (in clear or sealed). The old journal
 * had no chain, so the moved one is chained and signed whole once, in the
 * same transaction (`rechain`), with `key` when the caller gives the
 * server's key, else unsigned. A snapshot's `head` (the hash of the last set
 * it folded, gone before the move) is the snapshot's own hash. Read a page
 * at a time; written in one transaction, so a move that fails leaves the
 * new store empty but for its layout.
 */
import type { Db } from "../../runtime/sqlite.ts";
import { migrate, type Query, type Sql } from "../../runtime/store.ts";
import type { Fact } from "../../spec/changeset.ts";
import type { Json } from "../../spec/common.ts";
import { chainKey, hashOf, type ChainKey } from "./chain.ts";
import { Journal, MIGRATIONS, touched } from "./journal.ts";

const PAGE = 500;

export async function fromSqlite(old: Db, sql: Sql, opts: { key?: ChainKey } = {}): Promise<void> {
  await migrate(sql, MIGRATIONS);
  const has = (await sql.query(`SELECT 1 FROM ${sql.t("entries")} LIMIT 1`)).length || (await sql.query(`SELECT 1 FROM ${sql.t("snapshots")} LIMIT 1`)).length;
  if (has) throw new Error(`history: the store ${sql.schema} holds a journal already; a move goes into an empty one`);
  const meta = (key: string) => (old.prepare("SELECT value FROM meta WHERE key = ?").get(key) as { value: string } | undefined)?.value;
  const layout = meta("layout") ?? "1";
  const T = (t: string) => sql.t(t);
  const ins = (q: Query, table: string, cols: string[], types: string[], rows: unknown[][], json: number[] = []) =>
    rows.length
      ? q.query(
          `INSERT INTO ${T(table)} (${cols.join(", ")}) SELECT ${cols.map((_, i) => (json.includes(i) ? `u.c${i}::json` : `u.c${i}`)).join(", ")} FROM unnest(${types.map((t, i) => `$${i + 1}::${t}[]`).join(", ")}) AS u(${cols.map((_, i) => `c${i}`).join(", ")})`,
          cols.map((_, i) => rows.map((r) => r[i])),
        )
      : Promise.resolve([]);

  // Opened before the transaction (PGlite runs one at a time: a query outside it would wait on it); it writes the layout.
  const journal = await Journal.open(sql, { sealed: layout === "2", key: opts.key ?? chainKey() });
  await sql.tx(async (q) => {

    // Entries, their facts and touches, in seq order.
    for (let after = -1; ; ) {
      const rows = old.prepare("SELECT seq, id, run, committed, header, facts, undone_by FROM entries WHERE seq > ? ORDER BY seq LIMIT ?").all(after, PAGE) as {
        seq: number; id: string; run: string | null; committed: string; header: string; facts: string; undone_by: string | null;
      }[];
      if (!rows.length) break;
      await ins(q, "entries", ["seq", "id", "item", "run", "committed", "header", "undone_by", "prev", "hash"], ["bigint", "text", "text", "text", "text", "text", "text", "text", "text"],
        rows.map((r) => [r.seq, r.id, r.id, r.run, r.committed, r.header, r.undone_by, "", ""]), [5]);
      const facts: unknown[][] = [];
      const touches: unknown[][] = [];
      for (const r of rows) {
        const f = JSON.parse(r.facts) as Fact[];
        f.forEach(([op, id, field, value], n) => facts.push([r.seq, n, id, op, field, JSON.stringify(value ?? null)]));
        for (const id of touched(f)) touches.push([id, r.seq]);
      }
      for (let i = 0; i < facts.length; i += PAGE) await ins(q, "facts", ["seq", "n", "item", "op", "field", "value"], ["bigint", "int", "text", "text", "text", "text"], facts.slice(i, i + PAGE), [5]);
      for (let i = 0; i < touches.length; i += PAGE) await ins(q, "touches", ["item", "seq"], ["text", "bigint"], touches.slice(i, i + PAGE));
      after = rows.at(-1)!.seq;
    }

    // Snapshots, oldest first: body without its facts, the facts as rows. Their numbers are kept.
    for (let after = -1; ; ) {
      const rows = old.prepare("SELECT n, first, last, body FROM snapshots WHERE n > ? ORDER BY n LIMIT 100").all(after) as { n: number; first: number; last: number; body: string }[];
      if (!rows.length) break;
      for (const r of rows) {
        const { facts, ...body } = JSON.parse(r.body) as { facts: Fact[] } & Record<string, Json>;
        const head = hashOf({ ...body, facts });
        await q.query(`INSERT INTO ${T("snapshots")} (n, first, last, body, prev, head) OVERRIDING SYSTEM VALUE VALUES ($1, $2, $3, $4::json, '', $5)`, [r.n, r.first, r.last, JSON.stringify(body), head]);
        await ins(q, "snapshot_facts", ["snap", "k", "item", "op", "field", "value"], ["int", "int", "text", "text", "text", "text"],
          facts.map(([op, id, field, value], k) => [r.n, k, id, op, field, JSON.stringify(value ?? null)]), [5]);
      }
      after = rows.at(-1)!.n;
    }

    // Checkpoints (drafts, n < 0, are no part of the log), their numbers kept.
    for (const c of old.prepare("SELECT n, seq, at, items FROM checkpoints ORDER BY n").all() as { n: number; seq: number; at: string; items: number }[]) {
      await q.query(`INSERT INTO ${T("checkpoints")} (n, seq, at, items, hash) OVERRIDING SYSTEM VALUE VALUES ($1, $2, $3, $4, '')`, [c.n, c.seq, c.at, c.items]);
    }
    for (let after: [number, string] = [0, ""]; ; ) {
      const rows = old.prepare("SELECT n, id, fields FROM checkpoint_items WHERE n > 0 AND (n > ? OR (n = ? AND id > ?)) ORDER BY n, id LIMIT ?").all(after[0], after[0], after[1], PAGE) as { n: number; id: string; fields: string }[];
      if (!rows.length) break;
      await ins(q, "checkpoint_items", ["n", "item", "fields"], ["bigint", "text", "text"], rows.map((r) => [r.n, r.id, r.fields]), [2]);
      after = [rows.at(-1)!.n, rows.at(-1)!.id];
    }

    // The rest, whole: each small.
    for (const [table, cols, types, json, select] of [
      ["sealed", ["item", "field", "value"], ["text", "text", "text"], [2], "SELECT id, field, value FROM sealed"],
      ["forgetting", ["item", "sets", "at"], ["text", "text", "text"], [1], "SELECT item, sets, at FROM forgetting"],
      ["digested", ["item", "at"], ["text", "text"], [], "SELECT id, at FROM digested"],
    ] as [string, string[], string[], number[], string][]) {
      const rows = (old.prepare(select).all() as Record<string, unknown>[]).map((r) => Object.values(r));
      for (let i = 0; i < rows.length; i += PAGE) await ins(q, table, cols, types, rows.slice(i, i + PAGE), json);
    }
    // Numbers given after the moved ones.
    for (const t of ["snapshots", "checkpoints"]) {
      await q.query(`SELECT setval(pg_get_serial_sequence('${T(t)}', 'n'), GREATEST((SELECT max(n) FROM ${T(t)}), 1), (SELECT max(n) FROM ${T(t)}) IS NOT NULL)`);
    }

    // A sealed journal moved without its projection of sealed forms makes it again on its next open.
    if (layout === "2" && !meta("sealed")) await q.query(`DELETE FROM ${T("meta")} WHERE key = 'sealed'`);
    // Chained and signed whole, once.
    await Journal.within(journal, q).rechain(q);
  });
}
