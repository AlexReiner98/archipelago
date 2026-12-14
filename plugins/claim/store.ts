/**
 * What the claim plugin knows that is not on the map, in the schema `claim`
 * of the map's Postgres database (runtime/store.ts), so two servers serving
 * one map hold agents to one plan: a run heard on one is live on the other.
 *
 * - `runs`: each run heard, its info and when it was last heard (ms).
 * - `turned`: claims turned away, the latest TURNED_KEEP; `meta.prevented`
 *   counts them all.
 * - `waits`: runs waiting in claim.take, until when.
 * - `leases` (layout 2): each claim's lease: its files, the run that holds
 *   it now, the hash of the key that proves the claim is the caller's, how
 *   long it lasts after it was last renewed, and when and why it ended. A
 *   file is given to one lease at a time: `grant` checks and writes in one
 *   transaction, so two takes, on one server or two, can't both get it.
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
import { map, migrate, type Query, type Sql, type Where } from "../../runtime/store.ts";
import { TURNED_KEEP, type Lease, type Turned, type Wait } from "./plan.ts";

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
  `CREATE TABLE {t:leases} (
     intent text PRIMARY KEY,
     run text NOT NULL,
     item text,
     key text NOT NULL,
     scope text NOT NULL,
     body json NOT NULL,
     hold_ms bigint NOT NULL,
     renewed bigint NOT NULL,
     ended bigint,
     why text
   );
   CREATE INDEX ON {t:leases} (run);
   CREATE INDEX ON {t:leases} (key);`,
];

/** Ended leases are kept this long, to tell a holder what became of its claim. */
export const LEASE_KEEP_MS = 7 * 24 * 3_600_000;

type LeaseBody = Pick<Lease, "files" | "title" | "intent_title" | "since" | "branch" | "where">;
type LeaseRow = { intent: string; run: string; key: string; scope: string; body: LeaseBody; hold_ms: number; renewed: number; ended: number | null; why: string | null };
const leaseOf = (r: LeaseRow): Lease => ({
  intent: r.intent,
  run: r.run,
  scope: r.scope,
  ...r.body,
  hold_ms: Number(r.hold_ms),
  renewed: Number(r.renewed),
  ...(r.ended !== null && r.ended !== undefined ? { ended: Number(r.ended) } : {}),
  ...(r.why ? { why: r.why } : {}),
});

const taskOf = (r: RunInfo): string | null => {
  const t = r.task ?? r.facts?.task;
  return typeof t === "string" && t ? t : null;
};

export class ClaimStore {
  readonly sql: Sql;
  private readonly T: Record<"meta" | "runs" | "loose" | "wrote" | "told" | "turned" | "waits" | "leases", string>;

  private constructor(sql: Sql) {
    this.sql = sql;
    this.T = { meta: sql.t("meta"), runs: sql.t("runs"), loose: sql.t("loose"), wrote: sql.t("wrote"), told: sql.t("told"), turned: sql.t("turned"), waits: sql.t("waits"), leases: sql.t("leases") };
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
    // Any call from a run renews the leases it holds.
    await this.sql.query(`UPDATE ${this.T.leases} SET renewed = $2 WHERE run = $1 AND ended IS NULL AND renewed < $2`, [run, at]);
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

  /**
   * Forgets the runs quiet since before `before` (ms), and gives them: they let go. Two servers expiring at once: each
   * run goes to one. A run with a lease, open or ended within LEASE_KEEP_MS, is kept: its lease lasts its own time, and
   * a run whose claim lapsed is told so when it calls again.
   */
  async quiet(before: number): Promise<string[]> {
    const rows = await this.sql.query<{ run: string }>(
      `DELETE FROM ${this.T.runs} WHERE last < $1 AND run NOT IN (SELECT run FROM ${this.T.leases}) RETURNING run`,
      [before],
    );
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

  // ── Leases ─────────────────────────────────────────────────────────────

  /**
   * Gives a lease its files, or grows the one its intent has, unless `clash`
   * finds another lease holding any of them: then it writes nothing and gives
   * the clash. `clash` gets the other open leases as read in the same
   * transaction (which a server runs again when another writer conflicted),
   * so two grants of one file can't both pass.
   */
  async grant<C>(lease: Lease, key: string, clash: (open: Lease[]) => C | undefined): Promise<C | undefined> {
    return this.sql.tx(async (q) => {
      const open = (await q.query<LeaseRow>(`SELECT * FROM ${this.T.leases} WHERE ended IS NULL AND intent <> $1`, [lease.intent])).map(leaseOf);
      const found = clash(open);
      if (found !== undefined) return found;
      await this.put(q, lease, key);
      return undefined;
    });
  }

  private async put(q: Query, l: Lease, key: string): Promise<void> {
    const body: LeaseBody = { files: l.files, title: l.title, intent_title: l.intent_title, since: l.since, ...(l.branch ? { branch: l.branch } : {}), ...(l.where ? { where: l.where } : {}) };
    await q.query(
      `INSERT INTO ${this.T.leases} (intent, run, item, key, scope, body, hold_ms, renewed, ended, why)
       VALUES ($1, $2, (SELECT item FROM ${this.T.runs} WHERE run = $2), $3, $4, $5::json, $6, $7, NULL, NULL)
       ON CONFLICT (intent) DO UPDATE SET run = excluded.run, key = excluded.key, body = excluded.body, hold_ms = excluded.hold_ms, renewed = excluded.renewed, ended = NULL, why = NULL`,
      [l.intent, l.run, key, l.scope, JSON.stringify(body), l.hold_ms, l.renewed],
    );
  }

  /** Every lease kept, open and ended. */
  async leases(): Promise<Lease[]> {
    return (await this.sql.query<LeaseRow>(`SELECT * FROM ${this.T.leases} ORDER BY renewed`)).map(leaseOf);
  }

  /** The key (its hash) an intent's lease was given; none for an intent with no lease. */
  async keyOf(intent: string): Promise<string | undefined> {
    const [r] = await this.sql.query<{ key: string }>(`SELECT key FROM ${this.T.leases} WHERE intent = $1`, [intent]);
    return r?.key;
  }

  /** The leases a key (its hash) proves, the latest renewed first. */
  async keyed(key: string): Promise<Lease[]> {
    return (await this.sql.query<LeaseRow>(`SELECT * FROM ${this.T.leases} WHERE key = $1 ORDER BY renewed DESC`, [key])).map(leaseOf);
  }

  /** Renews open leases now, held by `run` from now on (a session that reconnected is a new run), for `hold_ms` when given. */
  async renew(intents: string[], run: string, at = Date.now(), hold_ms?: number): Promise<void> {
    if (!intents.length) return;
    await this.sql.query(
      `UPDATE ${this.T.leases} SET run = $2, renewed = $3, hold_ms = COALESCE($4, hold_ms) WHERE intent = ANY($1) AND ended IS NULL`,
      [intents, run, at, hold_ms ?? null],
    );
  }

  /** A lease's files now (some were dropped). */
  async files(intent: string, files: string[]): Promise<void> {
    await this.sql.query(`UPDATE ${this.T.leases} SET body = (jsonb_set(body::jsonb, '{files}', $2::jsonb))::json WHERE intent = $1`, [intent, JSON.stringify(files)]);
  }

  /** Ends open leases, saying why (dropped, released, closed on the map, the session ended). */
  async end(intents: string[], why: string, at = Date.now()): Promise<void> {
    if (!intents.length) return;
    await this.sql.query(`UPDATE ${this.T.leases} SET ended = $2, why = $3 WHERE intent = ANY($1) AND ended IS NULL`, [intents, at, why]);
  }

  /** Opens an ended lease again, for `run` (an intent undone back to doing on the map, or a lapsed claim nobody took since). */
  async reopen(intent: string, run: string, at = Date.now()): Promise<void> {
    await this.sql.query(`UPDATE ${this.T.leases} SET ended = NULL, why = NULL, run = $2, renewed = $3 WHERE intent = $1`, [intent, run, at]);
  }

  /** Lapsed leases whose holder has been told: not told again. */
  async told(intents: string[]): Promise<void> {
    if (!intents.length) return;
    await this.sql.query(`UPDATE ${this.T.leases} SET why = 'lapsed, told' WHERE intent = ANY($1) AND why = 'lapsed'`, [intents]);
  }

  /**
   * The open leases not renewed within their time at `now`: each lapses
   * once, on whichever server finds it first, and is given. Leases that
   * ended over LEASE_KEEP_MS ago go.
   */
  async lapse(now = Date.now()): Promise<Lease[]> {
    await this.sql.query(`DELETE FROM ${this.T.leases} WHERE ended IS NOT NULL AND ended < $1`, [now - LEASE_KEEP_MS]);
    const rows = await this.sql.query<LeaseRow>(`UPDATE ${this.T.leases} SET ended = $1, why = 'lapsed' WHERE ended IS NULL AND renewed + hold_ms < $1 RETURNING *`, [now]);
    return rows.map(leaseOf);
  }
}
