/**
 * The exchange plugin: one event per say, refusal and act, kept and streamed.
 * Provides exchange.append, exchange.read and exchange.watch (spec/exchange.md).
 *
 * Events and runs are rows in the schema `exchange` of the map's Postgres
 * database (runtime/store.ts; `config.store`, none: in memory), so the
 * record outlives a restart, and two servers serving one map keep one
 * record: an event's seq is taken in its run's row, in the append's
 * transaction, so appends to one run from anywhere are numbered in turn.
 * Memory keeps nothing of the record. Each row has `item`, the item the
 * run took on (its `task`), for row-level security to key on.
 *
 * The old journal file (`config.journal`, JSON lines) is refused with
 * words; `importJournal` (journal.ts) moves one into the tables.
 */
import type { RunId, RunInfo } from "../../spec/agent.ts";
import type { Dispose, Json, Page, PageRequest } from "../../spec/common.ts";
import type {
  ExchangeAppend,
  ExchangeEvent,
  ExchangeFilter,
  ExchangeRead,
  ExchangeWatch,
} from "../../spec/exchange.ts";
import { LIMIT_MAX } from "../../spec/graph.ts";
import type { Context, Plugin } from "../../runtime/core.ts";
import { map, migrate, type Query, type Sql, type Where } from "../../runtime/store.ts";

export interface ExchangeConfig {
  /** Where the map's database is (runtime/store.ts): `{ dir }` or `{ url }`. None: in memory. */
  store?: Where | Sql;
}

type Watcher = { filter: ExchangeFilter; on: (event: ExchangeEvent) => void };
export type NewEvent = Omit<ExchangeEvent, "id" | "seq"> & Partial<Pick<ExchangeEvent, "id" | "seq">>;

function limitOf(page?: PageRequest): number {
  return Math.max(1, Math.min(page?.limit ?? 100, LIMIT_MAX));
}

function matches(f: ExchangeFilter, e: ExchangeEvent): boolean {
  if (f.run !== undefined && f.run !== e.run) return false;
  if (f.node !== undefined && f.node !== e.node) return false;
  if (f.plugin !== undefined && f.plugin !== e.plugin) return false;
  if (f.kinds && !f.kinds.includes(e.kind)) return false;
  return true;
}

/** A run's summary as its events arrive: begins merged, the first's start, an end after the last begin, the last time. */
export interface Summary {
  merged?: RunInfo;
  started?: string;
  ended?: string;
  last?: string;
}

/** The summary after one more event. */
export function see(s: Summary, e: ExchangeEvent): Summary {
  const out: Summary = { ...s };
  if (e.kind === "begin" && e.detail) {
    const d = e.detail as unknown as RunInfo;
    if (!out.merged) out.started = d.started;
    out.merged = Object.assign({}, out.merged, d);
    out.ended = undefined;
  } else if (e.kind === "end" && out.merged) out.ended = e.time;
  out.last = e.time;
  return out;
}

/**
 * A run as its `begin` events recorded it: a later one says more (a title,
 * its task) and keeps when the first began. With its end if one came after
 * its last begin: a run that begins again (a server restart) is open again.
 */
export function infoOf(s: Summary): RunInfo | undefined {
  if (!s.merged) return undefined;
  return { ...s.merged, started: s.started!, ...(s.ended ? { ended: s.ended } : {}), ...(s.last ? { last: s.last } : {}) };
}

/** The item a run took on: the row-level security key of its events. */
const itemOf = (s: Summary): string | null => {
  const task = s.merged?.task ?? s.merged?.facts?.task;
  return typeof task === "string" && task ? task : null;
};

/** The store's layout, a step at a time (runtime/store.ts `migrate`). Only ever added to. */
export const MIGRATIONS = [
  `CREATE TABLE {t:runs} (
     run text PRIMARY KEY,
     item text,
     n bigint NOT NULL DEFAULT 0,
     count integer NOT NULL DEFAULT 0,
     summary json NOT NULL DEFAULT '{}',
     shown boolean NOT NULL DEFAULT false
   );
   CREATE INDEX ON {t:runs} (shown, n);
   CREATE TABLE {t:events} (
     n bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
     run text NOT NULL,
     seq integer NOT NULL,
     item text,
     node text,
     body json NOT NULL,
     UNIQUE (run, seq)
   );
   CREATE INDEX ON {t:events} (node, n);
   CREATE INDEX ON {t:events} (item);`,
];

/**
 * The record: runs and their events, in the map's database. `runs` keeps
 * each run's summary, how many events it has (the last seq), and `n`, the
 * number of its latest event, which orders runs newest first; `shown` once
 * a begin made it a run to list.
 */
export class ExchangeStore {
  readonly sql: Sql;
  private readonly T: { runs: string; events: string };

  private constructor(sql: Sql) {
    this.sql = sql;
    this.T = { runs: sql.t("runs"), events: sql.t("events") };
  }

  /** Opens the record in the map's database at `where` (none: a fresh map in memory), or in a store already open. */
  static async open(where: Where | Sql = {}): Promise<ExchangeStore> {
    const sql = "tx" in where ? where : await map(where)("exchange");
    await migrate(sql, MIGRATIONS);
    return new ExchangeStore(sql);
  }

  close(): Promise<void> {
    return this.sql.close();
  }

  /** Records an event in a transaction of its own: numbered after the run's last, its run's summary moved on. */
  append(e: NewEvent): Promise<ExchangeEvent> {
    return this.sql.tx((q) => this.add(q, e));
  }

  /** Records an event in a transaction already open (`importJournal` moves a journal in one). */
  async add(q: Query, e: NewEvent): Promise<ExchangeEvent> {
    const T = this.T;
    // The run's row, held to the end of the transaction: the next append to this run waits, and numbers after.
    await q.query(`INSERT INTO ${T.runs} (run) VALUES ($1) ON CONFLICT (run) DO NOTHING`, [e.run]);
    const [run] = await q.query<{ count: number; summary: Summary }>(`SELECT count, summary FROM ${T.runs} WHERE run = $1 FOR UPDATE`, [e.run]);
    const seq = e.seq ?? run!.count + 1;
    const event: ExchangeEvent = { ...e, seq, id: e.id ?? `${e.run}:${seq}` };
    const summary = see(run!.summary, event);
    const item = itemOf(summary);
    const [row] = await q.query<{ n: number }>(
      `INSERT INTO ${T.events} (run, seq, item, node, body) VALUES ($1, $2, $3, $4, $5::json) RETURNING n`,
      [e.run, seq, item, event.node ?? null, JSON.stringify(event)],
    );
    await q.query(`UPDATE ${T.runs} SET item = $2, n = $3, count = GREATEST(count, $4), summary = $5::json, shown = $6 WHERE run = $1`, [
      e.run,
      item,
      row!.n,
      seq,
      JSON.stringify(summary),
      !!summary.merged,
    ]);
    return event;
  }

  /** A run's summary, or nothing for a run with no begin. */
  async info(run: RunId): Promise<RunInfo | undefined> {
    const [r] = await this.sql.query<{ summary: Summary }>(`SELECT summary FROM ${this.T.runs} WHERE run = $1`, [run]);
    return r ? infoOf(r.summary) : undefined;
  }

  /** Runs with a begin, the one whose latest event came last first. The cursor is that event's number. */
  async runs(page?: PageRequest): Promise<Page<RunInfo>> {
    const limit = limitOf(page);
    const before = page?.after ? Number(page.after) : Number.MAX_SAFE_INTEGER;
    const rows = await this.sql.query<{ n: number; summary: Summary }>(
      `SELECT n, summary FROM ${this.T.runs} WHERE shown AND n < $1 ORDER BY n DESC LIMIT $2`,
      [before, limit + 1],
    );
    const items = rows.slice(0, limit).map((r) => infoOf(r.summary)!);
    return rows.length > limit ? { items, next: String(rows[limit - 1]!.n) } : { items };
  }

  /** A run's events in seq order. The cursor is the last seq given. */
  async events(run: RunId, page?: PageRequest): Promise<Page<ExchangeEvent>> {
    const limit = limitOf(page);
    const after = page?.after ? Number(page.after) : 0;
    const rows = await this.sql.query<{ seq: number; body: ExchangeEvent }>(
      `SELECT seq, body FROM ${this.T.events} WHERE run = $1 AND seq > $2 ORDER BY seq LIMIT $3`,
      [run, after, limit + 1],
    );
    const items = rows.slice(0, limit).map((r) => r.body);
    return rows.length > limit ? { items, next: String(rows[limit - 1]!.seq) } : { items };
  }

  /** A node's events across runs, newest first. The cursor is the last one's number. */
  async said(node: string, page?: PageRequest): Promise<Page<ExchangeEvent>> {
    const limit = limitOf(page);
    const before = page?.after ? Number(page.after) : Number.MAX_SAFE_INTEGER;
    const rows = await this.sql.query<{ n: number; body: ExchangeEvent }>(
      `SELECT n, body FROM ${this.T.events} WHERE node = $1 AND n < $2 ORDER BY n DESC LIMIT $3`,
      [node, before, limit + 1],
    );
    const items = rows.slice(0, limit).map((r) => r.body);
    return rows.length > limit ? { items, next: String(rows[limit - 1]!.n) } : { items };
  }

  /** How many events it holds. */
  async count(): Promise<number> {
    const [r] = await this.sql.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${this.T.events}`);
    return r!.n;
  }
}

const exchange: Plugin<ExchangeConfig> = {
  id: "exchange",
  about: "Keeps everything said to agents and everything they do, in order.",
  category: "system",
  async apply(ctx: Context, config: ExchangeConfig = {}) {
    // A journal file must fail, not run on an empty record in memory.
    if ("journal" in config)
      throw new Error("exchange: config.journal was the JSON lines file; the record is in the map's database now, config.store ({ dir } or { url }). Move a journal in with importJournal (plugins/exchange/journal.ts), which npm run vault -- migrate runs.");
    if (config.store && "dir" in config.store && config.store.dir) {
      const { mkdir } = await import("node:fs/promises");
      await mkdir(config.store.dir, { recursive: true });
    }
    const record = await ExchangeStore.open(config.store ?? {});
    // Appends in flight finish before the store closes.
    let pending: Promise<unknown> = Promise.resolve();
    ctx.effect(() => () => void pending.finally(() => record.close()));
    const watchers = new Set<Watcher>();

    ctx.provide<ExchangeAppend>("exchange.append", () => ({
      async append(e) {
        const kept = record.append(e);
        pending = Promise.all([pending, kept.catch(() => {})]);
        const event = await kept;
        for (const w of [...watchers]) {
          if (!matches(w.filter, event)) continue;
          try {
            w.on(event);
          } catch (err) {
            ctx.runtime.report(ctx.fiber, err);
          }
        }
        return event;
      },
    }));

    ctx.provide<ExchangeRead>("exchange.read", () => ({
      async runs(page) {
        return record.runs(page);
      },
      async events(run, page) {
        return record.events(run, page);
      },
      async said(node, page) {
        return record.said(node, page);
      },
    }));

    ctx.provide<ExchangeWatch>("exchange.watch", (_caller, from) => ({
      watch(filter, on): Dispose {
        return from.effect(() => {
          const w = { filter, on };
          watchers.add(w);
          return () => watchers.delete(w);
        });
      },
    }));
  },
};

export default exchange;
