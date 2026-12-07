/**
 * What the claim plugin knows that is not on the map, in the schema `claim`
 * of the map's Postgres database (runtime/store.ts), so two servers serving
 * one map hold agents to one plan: a run heard on one is live on the other.
 *
 * - `runs`: each run heard, its info and when it was last heard (ms).
 * - `turned`: claims turned away, the latest TURNED_KEEP; `meta.prevented`
 *   counts them all.
 * - `waits`: runs waiting in claim.take, until when.
 * - `loose`, `wrote`, `told`: from the hooks (holds on first write, files
 *   written, runs told how to claim), which went in #129. Nothing writes
 *   them now; a run's rows go when it ends or goes quiet. They stay in the
 *   layout so a store an older version wrote still opens with this one, and
 *   this one's with that.
 *
 * Every row has `item`, the item its run took on (its `task`), for
 * row-level security to key on; null for a run with none.
 */
import type { RunInfo } from "../../spec/agent.ts";
import { map, migrate, type Sql, type Where } from "../../runtime/store.ts";
import { TURNED_KEEP, type Turned, type Wait } from "./plan.ts";

export const MIGRATIONS = [
  `CREATE TABLE {t:meta} (key text PRIMARY KEY, value bigint NOT NULL);
   INSERT INTO {t:meta} (key, value) VALUES ('prevented', 0);
   CREATE TABLE {t:runs} (run text PRIMARY KEY, item text, info json NOT NULL, last bigint NOT NULL);
   CREATE TABLE {t:loose} (
     n integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
     run text NOT NULL,
     item text,
     scope text NOT NULL,
     file text NOT NULL,
     hold json NOT NULL
   );
   CREATE INDEX ON {t:loose} (run);
   CREATE TABLE {t:wrote} (run text NOT NULL, file text NOT NULL, item text, PRIMARY KEY (run, file));
   CREATE TABLE {t:told} (run text PRIMARY KEY, item text);
   CREATE TABLE {t:turned} (n integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY, item text, body json NOT NULL);
   CREATE TABLE {t:waits} (n integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY, run text NOT NULL, item text, until bigint NOT NULL, body json NOT NULL);`,
];

const taskOf = (r: RunInfo): string | null => {
  const t = r.task ?? r.facts?.task;
  return typeof t === "string" && t ? t : null;
};

export class ClaimStore {
  readonly sql: Sql;
  private readonly T: Record<"meta" | "runs" | "loose" | "wrote" | "told" | "turned" | "waits", string>;

  private constructor(sql: Sql) {
    this.sql = sql;
    this.T = { meta: sql.t("meta"), runs: sql.t("runs"), loose: sql.t("loose"), wrote: sql.t("wrote"), told: sql.t("told"), turned: sql.t("turned"), waits: sql.t("waits") };
  }

  static async open(where: Where | Sql = {}): Promise<ClaimStore> {
    const sql = "tx" in where ? where : await map(where)("claim");
    await migrate(sql, MIGRATIONS);
    return new ClaimStore(sql);
  }

  close(): Promise<void> {
    return this.sql.close();
  }

  // ── Runs ───────────────────────────────────────────────────────────────

  /** Hears a run now: its info and when. Says whether it was heard before. */
  async seen(r: RunInfo, at = Date.now()): Promise<boolean> {
    const [row] = await this.sql.query<{ fresh: boolean }>(
      `INSERT INTO ${this.T.runs} (run, item, info, last) VALUES ($1, $2, $3::json, $4)
       ON CONFLICT (run) DO UPDATE SET item = excluded.item, info = excluded.info, last = excluded.last
       RETURNING (xmax = 0) AS fresh`,
      [r.run, taskOf(r), JSON.stringify(r), at],
    );
    return !row?.fresh;
  }

  /**
   * Hears from a run, without its info. One not known (its start was heard
   * before a restart, by a store that kept nothing) is known from now, by its
   * id alone.
   */
  async heard(run: string, at = Date.now()): Promise<void> {
    const info: Pick<RunInfo, "run" | "started"> = { run, started: new Date(at).toISOString() };
    await this.sql.query(
      `INSERT INTO ${this.T.runs} (run, item, info, last) VALUES ($1, NULL, $3::json, $2) ON CONFLICT (run) DO UPDATE SET last = excluded.last`,
      [run, at, JSON.stringify(info)],
    );
  }

  async run(run: string): Promise<{ info: RunInfo; last: number } | undefined> {
    const [r] = await this.sql.query<{ info: RunInfo; last: number }>(`SELECT info, last FROM ${this.T.runs} WHERE run = $1`, [run]);
    return r ? { info: r.info, last: Number(r.last) } : undefined;
  }

  /** Runs heard since `since` (ms): the live ones. */
  async live(since: number): Promise<{ info: RunInfo; last: number }[]> {
    const rows = await this.sql.query<{ info: RunInfo; last: number }>(`SELECT info, last FROM ${this.T.runs} WHERE last >= $1 ORDER BY run`, [since]);
    return rows.map((r) => ({ info: r.info, last: Number(r.last) }));
  }

  /** The runs known at all, by id. */
  async known(runs: string[]): Promise<Set<string>> {
    if (!runs.length) return new Set();
    const rows = await this.sql.query<{ run: string }>(`SELECT run FROM ${this.T.runs} WHERE run = ANY($1)`, [runs]);
    return new Set(rows.map((r) => r.run));
  }

  /** Forgets the runs quiet since before `before` (ms), and gives them: they let go. Two servers expiring at once: each run goes to one. */
  async quiet(before: number): Promise<string[]> {
    const rows = await this.sql.query<{ run: string }>(`DELETE FROM ${this.T.runs} WHERE last < $1 RETURNING run`, [before]);
    const runs = rows.map((r) => r.run);
    if (runs.length) for (const t of [this.T.told, this.T.wrote, this.T.loose]) await this.sql.query(`DELETE FROM ${t} WHERE run = ANY($1)`, [runs]);
    return runs;
  }

  /** A run ended: everything kept of it goes. */
  async ended(run: string): Promise<void> {
    await this.sql.tx(async (q) => {
      for (const t of [this.T.runs, this.T.told, this.T.wrote, this.T.loose]) await q.query(`DELETE FROM ${t} WHERE run = $1`, [run]);
    });
  }

  // ── Turned away ────────────────────────────────────────────────────────

  async turn(t: Turned): Promise<void> {
    await this.sql.tx(async (q) => {
      await q.query(`INSERT INTO ${this.T.turned} (item, body) SELECT (SELECT item FROM ${this.T.runs} WHERE run = $1), $2::json`, [t.run, JSON.stringify(t)]);
      await q.query(`UPDATE ${this.T.meta} SET value = value + 1 WHERE key = 'prevented'`);
      await q.query(`DELETE FROM ${this.T.turned} WHERE n <= (SELECT max(n) FROM ${this.T.turned}) - $1`, [TURNED_KEEP]);
    });
  }

  /** The latest first. */
  async turned(): Promise<Turned[]> {
    return (await this.sql.query<{ body: Turned }>(`SELECT body FROM ${this.T.turned} ORDER BY n DESC LIMIT $1`, [TURNED_KEEP])).map((r) => r.body);
  }

  async prevented(): Promise<number> {
    const [r] = await this.sql.query<{ value: number }>(`SELECT value FROM ${this.T.meta} WHERE key = 'prevented'`);
    return Number(r?.value ?? 0);
  }

  // ── Waits ──────────────────────────────────────────────────────────────

  /** Queues a wait until `until` (ms); gives its number, to end it by. */
  async wait(w: Wait, until: number): Promise<number> {
    const [r] = await this.sql.query<{ n: number }>(
      `INSERT INTO ${this.T.waits} (run, item, until, body) SELECT $1, (SELECT item FROM ${this.T.runs} WHERE run = $1), $2, $3::json RETURNING n`,
      [w.run, until, JSON.stringify(w)],
    );
    return r!.n;
  }

  async waited(n: number): Promise<void> {
    await this.sql.query(`DELETE FROM ${this.T.waits} WHERE n = $1`, [n]);
  }

  /** Waits not yet over at `now`, the longest waiting first. One a server left when it stopped ends at its time. */
  async waits(now = Date.now()): Promise<Wait[]> {
    await this.sql.query(`DELETE FROM ${this.T.waits} WHERE until < $1`, [now - 1000]);
    return (await this.sql.query<{ body: Wait }>(`SELECT body FROM ${this.T.waits} ORDER BY n`)).map((r) => r.body);
  }
}
