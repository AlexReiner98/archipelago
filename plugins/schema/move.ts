/**
 * Moving a map's old quarantine (schema.sqlite, the SQLite store before the
 * move to Postgres) into the schema `schema` of its database: run by
 * `npm run vault -- migrate` (plugins/vault/migrate.ts), with the old store
 * open read-only, its key applied. Held sets keep their numbers (`q<n>`),
 * so a release or drop named before the move still finds its set.
 */
import type { Db } from "../../runtime/sqlite.ts";
import { migrate, type Sql } from "../../runtime/store.ts";
import type { Proposed } from "../../spec/changeset.ts";
import { MIGRATIONS } from "./quarantine.ts";

const has = (old: Db, table: string) => !!old.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);

/** Brings `sql` to the newest layout, then copies the old store's rows into it. A quarantine already holding sets is refused. */
export async function fromSqlite(old: Db, sql: Sql): Promise<void> {
  await migrate(sql, MIGRATIONS);
  const T = { quarantine: sql.t("quarantine"), record: sql.t("record"), known: sql.t("known") };
  const [any] = await sql.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${T.quarantine}`);
  if (any!.n > 0) throw new Error("schema: the quarantine in the map's database already holds sets, so the old one is not moved into it again");
  const held = has(old, "quarantine") ? (old.prepare("SELECT n, state, body FROM quarantine ORDER BY n").all() as { n: number; state: string; body: string }[]) : [];
  const record = has(old, "record")
    ? (old.prepare("SELECT type, made, misses, last_made, last_miss FROM record ORDER BY type").all() as { type: string; made: number; misses: number; last_made: string | null; last_miss: string | null }[])
    : [];
  const known = has(old, "known") ? (old.prepare("SELECT type, plugin, base, at FROM known ORDER BY type").all() as { type: string; plugin: string; base: string | null; at: string }[]) : [];
  await sql.tx(async (q) => {
    for (const r of held) {
      const change = (JSON.parse(r.body) as { change?: Proposed }).change;
      const items = [...new Set((change?.facts ?? []).map((f) => f[1]))];
      await q.query(`INSERT INTO ${T.quarantine} (n, state, item, items, body) OVERRIDING SYSTEM VALUE VALUES ($1, $2, $3, $4, $5::json)`, [r.n, r.state, items[0] ?? null, items, r.body]);
    }
    // The next set held is numbered after the last moved.
    await q.query(`SELECT setval(pg_get_serial_sequence($1, 'n'), (SELECT coalesce(max(n), 0) + 1 FROM ${T.quarantine}), false)`, [T.quarantine]);
    for (const r of record)
      await q.query(`INSERT INTO ${T.record} (type, made, misses, last_made, last_miss) VALUES ($1, $2, $3, $4, $5)`, [r.type, r.made, r.misses, r.last_made, r.last_miss]);
    for (const r of known) await q.query(`INSERT INTO ${T.known} (type, plugin, base, at) VALUES ($1, $2, $3, $4)`, [r.type, r.plugin, r.base, r.at]);
  });
}
