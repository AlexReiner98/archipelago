/**
 * What the claim plugin knows that is not on the map, in the schema `claim`
 * of the map's Postgres database (runtime/store.ts), so two servers serving
 * one map hold agents to one plan: a run heard on one is live on the other,
 * a file held on first write there is held here.
 *
 * - `runs`: each run heard, its info and when it was last heard (ms).
 * - `loose`: holds on first write (no claim, so not on the map).
 * - `wrote`: the files each run wrote: a claim let go after writing is done.
 * - `told`: runs told how to claim.
 * - `turned`: writes turned away, the latest TURNED_KEEP; `meta.prevented`
 *   counts them all.
 * - `waits`: runs waiting in claim.take, until when.
 *
 * Every row has `item`, the item its run took on (its `task`), for
 * row-level security to key on; null for a run with none.
 */
import type { RunInfo } from "../../spec/agent.ts";
import { map, migrate, type Sql, type Where } from "../../runtime/store.ts";
import { TURNED_KEEP, type Hold, type Turned, type Wait } from "./plan.ts";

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

  /** Hears from a run already known, without its info. */
  async heard(run: string, at = Date.now()): Promise<void> {
    await this.sql.query(`UPDATE ${this.T.runs} SET last = $2 WHERE run = $1`, [run, at]);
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
    if (runs.length) await this.sql.query(`DELETE FROM ${this.T.told} WHERE run = ANY($1)`, [runs]);
    return runs;
  }

  /** A run ended: everything kept of it goes. */
  async ended(run: string): Promise<void> {
    await this.sql.tx(async (q) => {
      for (const t of [this.T.runs, this.T.told, this.T.wrote]) await q.query(`DELETE FROM ${t} WHERE run = $1`, [run]);
    });
  }

  // ── Told ───────────────────────────────────────────────────────────────

  /** Marks a run told; says whether this call was the one that told it. */
  async tell(run: string): Promise<boolean> {
    const rows = await this.sql.query(`INSERT INTO ${this.T.told} (run, item) SELECT $1, (SELECT item FROM ${this.T.runs} WHERE run = $1) ON CONFLICT (run) DO NOTHING RETURNING run`, [run]);
    return rows.length > 0;
  }

  async told(run: string): Promise<boolean> {
    return (await this.sql.query(`SELECT 1 FROM ${this.T.told} WHERE run = $1`, [run])).length > 0;
  }

  // ── Holds on first write ───────────────────────────────────────────────

  async loose(): Promise<Hold[]> {
    return (await this.sql.query<{ hold: Hold }>(`SELECT hold FROM ${this.T.loose} ORDER BY n`)).map((r) => r.hold);
  }

  async hold(h: Hold): Promise<void> {
    await this.sql.query(`INSERT INTO ${this.T.loose} (run, item, scope, file, hold) SELECT $1, (SELECT item FROM ${this.T.runs} WHERE run = $1), $2, $3, $4::json`, [h.run, h.scope, h.file, JSON.stringify(h)]);
  }

  /** Lets go of a run's holds on first write: all, or those whose file `drop` says. Says how many went. */
  async letGo(run: string, drop?: (file: string) => boolean): Promise<number> {
    if (!drop) return (await this.sql.query(`DELETE FROM ${this.T.loose} WHERE run = $1 RETURNING n`, [run])).length;
    const rows = await this.sql.query<{ n: number; file: string }>(`SELECT n, file FROM ${this.T.loose} WHERE run = $1`, [run]);
    const gone = rows.filter((r) => drop(r.file)).map((r) => r.n);
    if (gone.length) await this.sql.query(`DELETE FROM ${this.T.loose} WHERE n = ANY($1)`, [gone]);
    return gone.length;
  }

  // ── Written ────────────────────────────────────────────────────────────

  async wrote(run: string, files: string[]): Promise<void> {
    if (!files.length) return;
    await this.sql.query(
      `INSERT INTO ${this.T.wrote} (run, file, item) SELECT $1, f, (SELECT item FROM ${this.T.runs} WHERE run = $1) FROM unnest($2::text[]) AS f ON CONFLICT DO NOTHING`,
      [run, files],
    );
  }

  async written(run: string): Promise<string[]> {
    return (await this.sql.query<{ file: string }>(`SELECT file FROM ${this.T.wrote} WHERE run = $1 ORDER BY file`, [run])).map((r) => r.file);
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
