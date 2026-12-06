/**
 * Moving a map's old sync store (sync.sqlite, before the move to Postgres)
 * into the schema `sync` of its database: run by `npm run vault -- migrate`
 * (plugins/vault/migrate.ts), with the old store open read-only, its key
 * applied. The map keeps its sync id, so its peers still know it, and its
 * cursors, pairs and merges.
 */
import type { Db } from "../../runtime/sqlite.ts";
import { migrate, type Sql } from "../../runtime/store.ts";
import { MIGRATIONS } from "./index.ts";

const has = (old: Db, table: string) => !!old.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);

/** Brings `sql` to the newest layout, then copies the old store's rows into it; the old id wins over one made since. */
export async function fromSqlite(old: Db, sql: Sql): Promise<void> {
  await migrate(sql, MIGRATIONS);
  const T = { meta: sql.t("meta"), peers: sql.t("peers"), pairs: sql.t("pairs"), merged: sql.t("merged") };
  const rows = <R>(text: string, table: string) => (has(old, table) ? (old.prepare(text).all() as R[]) : []);
  const meta = rows<{ key: string; value: string }>("SELECT key, value FROM meta", "meta");
  const peers = rows<{ id: string; name: string; cursor: string | null; synced: string | null; report: string | null }>("SELECT id, name, cursor, synced, report FROM peers", "peers");
  const pairs = rows<{ peer: string; mine: string; theirs: string }>("SELECT peer, mine, theirs FROM pairs ORDER BY peer, mine", "pairs");
  const merged = rows<{ id: string; keep: string }>("SELECT id, keep FROM merged ORDER BY id", "merged");
  await sql.tx(async (q) => {
    for (const m of meta) await q.query(`INSERT INTO ${T.meta} (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = excluded.value`, [m.key, m.value]);
    for (const p of peers)
      await q.query(
        `INSERT INTO ${T.peers} (id, name, cursor, synced, report) VALUES ($1, $2, $3, $4, $5::json)
         ON CONFLICT (id) DO UPDATE SET name = excluded.name, cursor = excluded.cursor, synced = excluded.synced, report = excluded.report`,
        [p.id, p.name, p.cursor, p.synced, p.report],
      );
    for (const p of pairs)
      await q.query(`INSERT INTO ${T.pairs} (peer, mine, item, theirs) VALUES ($1, $2, $2, $3) ON CONFLICT (peer, mine) DO UPDATE SET theirs = excluded.theirs`, [p.peer, p.mine, p.theirs]);
    for (const m of merged) await q.query(`INSERT INTO ${T.merged} (id, item, keep) VALUES ($1, $1, $2) ON CONFLICT (id) DO UPDATE SET keep = excluded.keep`, [m.id, m.keep]);
  });
}
