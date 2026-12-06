/**
 * The exchange plugin: one event per say, refusal and act, kept and streamed.
 * Provides exchange.append, exchange.read, exchange.watch and (edition 17)
 * exchange.person (spec/exchange.md).
 *
 * Events and runs are rows in the schema `exchange` of the map's Postgres
 * database (runtime/store.ts; `config.store`, none: in memory), so the
 * record outlives a restart, and two servers serving one map keep one
 * record: an event's seq is taken in its run's row, in the append's
 * transaction, so appends to one run from anywhere are numbered in turn.
 * Memory keeps nothing of the record. Each row has `item`, the item the
 * run took on (its `task`), for row-level security to key on, and each run
 * its `person`, the person who began it on a shared map.
 *
 * Runs are kept for `config.keepDays` (90 by default) after their last
 * event, then dropped whole (`prune`), on load and every hour.
 *
 * At rest (at-rest.ts, with `vault.seal` and `vault.forget`), each event's
 * content (`text`, `act`, `detail`) is sealed with its run's own key, and a
 * run's begins with it; `exchange.forget` destroys that key and drops the
 * run, and what the run sends after is not kept.
 *
 * The old journal file (`config.journal`, JSON lines) is refused with
 * words; `importJournal` (journal.ts) moves one into the tables.
 */
import type { RunId, RunInfo } from "../../spec/agent.ts";
import type { ActionRegister } from "../../spec/action.ts";
import type { Dispose, Json, Page, PageRequest } from "../../spec/common.ts";
import { Refused } from "../../spec/common.ts";
import type {
  ExchangeAppend,
  ExchangeEvent,
  ExchangeFilter,
  ExchangePerson,
  ExchangeRead,
  ExchangeWatch,
} from "../../spec/exchange.ts";
import { LIMIT_MAX } from "../../spec/graph.ts";
import type { Sealed, VaultForget, VaultSeal } from "../../spec/vault.ts";
import { CODES } from "../../spec/vault.ts";
import type { Context, Plugin } from "../../runtime/core.ts";
import { map, migrate, type Query, type Sql, type Where } from "../../runtime/store.ts";

export interface ExchangeConfig {
  /** Where the map's database is (runtime/store.ts): `{ dir }` or `{ url }`. None: in memory. */
  store?: Where | Sql;
  /**
   * How many days a run is kept after its last event (default KEEP_DAYS).
   * Older runs are dropped whole, on load and every hour. 0 keeps every run for good.
   */
  keepDays?: number;
}

/** The action that forgets a run (its events, and its key where they are sealed). */
export const FORGET_RUN = "exchange.forget";

/** How many days a run is kept after its last event, unless the config says otherwise. */
export const KEEP_DAYS = 90;

type Watcher = { filter: ExchangeFilter; on: (event: ExchangeEvent) => void; person?: string };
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

/** The person a run is, by its fact `person` (spec/exchange.ts, ExchangePerson); undefined for a run with none. */
export function personOf(info: RunInfo | undefined): string | undefined {
  const p = info?.facts?.person;
  return typeof p === "string" && p ? p : undefined;
}

/** The item a run took on: the row-level security key of its events. */
const itemOf = (merged: RunInfo | undefined): string | null => {
  const task = merged?.task ?? merged?.facts?.task;
  return typeof task === "string" && task ? task : null;
};

/**
 * How the record seals each event's content with its run's own key, so
 * forgetting the run (destroying the key) makes it unreadable wherever the
 * database is kept, backups too. Made from `vault.seal` and `vault.forget`
 * (`runSealer`); a test may give its own.
 */
export interface RunSealer {
  /** Seals one event's content under its run's key; undefined when the run is forgotten. */
  seal(run: RunId, content: Json): Promise<Sealed | undefined>;
  /** Opens contents, in order: the content, or undefined where its run is forgotten or it doesn't open. At most LIMIT_MAX. */
  open(items: { run: RunId; value: Sealed }[]): Promise<(Json | undefined)[]>;
  /** Destroys the run's key, for good. */
  forget(run: RunId): Promise<void>;
}

/** The id a run's key is kept under in the vault: never an item's. */
export const runKeyId = (run: RunId): string => `run:${run}`;

/** A RunSealer over the vault: each run's key under `run:<run>`, field `exchange.event`. */
export function runSealer(seal: VaultSeal, forget: VaultForget): RunSealer {
  const FIELD = "exchange.event";
  return {
    async seal(run, content) {
      try {
        const [s] = await seal.seal([{ id: runKeyId(run), field: FIELD, value: content }]);
        return s;
      } catch (err) {
        if ((err as { refusal?: { code?: string } }).refusal?.code === CODES.forgotten) return undefined;
        throw err;
      }
    },
    async open(items) {
      if (!items.length) return [];
      const out = await seal.open(items.map((i) => ({ id: runKeyId(i.run), field: FIELD, value: i.value })));
      return out.map((o) => ("value" in o ? o.value : undefined));
    },
    async forget(run) {
      await forget.forget([runKeyId(run)]);
    },
  };
}

/** What of an event is sealed: what was said and done, and the begin's run (its title, task, checkout). */
const CONTENT = ["text", "act", "detail"] as const;

/** An event as its row keeps it: its content under `$s` when sealed. */
export type Kept = Omit<ExchangeEvent, (typeof CONTENT)[number]> & Partial<Pick<ExchangeEvent, (typeof CONTENT)[number]>> & { $s?: Sealed };

function contentOf(e: ExchangeEvent): Json | undefined {
  const c: { [k: string]: Json } = {};
  for (const k of CONTENT) if (e[k] !== undefined) c[k] = e[k] as Json;
  return Object.keys(c).length ? c : undefined;
}

function withoutContent(e: ExchangeEvent): Kept {
  const out = { ...e } as Kept;
  for (const k of CONTENT) delete out[k];
  return out;
}

/** A run's merged begins as its row keeps them: in clear, or sealed with the run's key. */
type MergedRow = RunInfo | { $s: Sealed } | null;
const isSealed = (v: unknown): v is { $s: Sealed } => !!v && typeof v === "object" && "$s" in v;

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
  // Edition 17: each run's person, its begins apart (sealed at rest), its last time for keepDays, and the runs forgotten.
  `ALTER TABLE {t:runs} ADD COLUMN person text;
   ALTER TABLE {t:runs} ADD COLUMN merged json;
   ALTER TABLE {t:runs} ADD COLUMN started text;
   ALTER TABLE {t:runs} ADD COLUMN ended text;
   ALTER TABLE {t:runs} ADD COLUMN last text;
   ALTER TABLE {t:runs} ADD COLUMN last_ms bigint;
   UPDATE {t:runs} SET
     merged = summary->'merged',
     started = summary->>'started',
     ended = summary->>'ended',
     last = summary->>'last',
     last_ms = (extract(epoch FROM (summary->>'last')::timestamptz) * 1000)::bigint,
     person = NULLIF(summary->'merged'->'facts'->>'person', '');
   ALTER TABLE {t:runs} DROP COLUMN summary;
   CREATE INDEX ON {t:runs} (person, n);
   CREATE INDEX ON {t:runs} (last_ms);
   CREATE TABLE {t:forgotten} (run text PRIMARY KEY);`,
];

/** What an append did: the event as numbered, whether it was kept (not when its run is forgotten), and its run's person. */
export interface Appended {
  event: ExchangeEvent;
  kept: boolean;
  person?: string;
}

type RunRow = { run: string; n: number; merged: MergedRow; started: string | null; ended: string | null; last: string | null };

/**
 * The record: runs and their events, in the map's database. `runs` keeps
 * each run's begins merged (`merged`), when it started, ended and was last
 * heard from, how many events it has (the last seq), its person, and `n`,
 * the number of its latest event, which orders runs newest first; `shown`
 * once a begin made it a run to list.
 */
export class ExchangeStore {
  readonly sql: Sql;
  private readonly sealer: RunSealer | undefined;
  private readonly T: { runs: string; events: string; forgotten: string };

  private constructor(sql: Sql, sealer?: RunSealer) {
    this.sql = sql;
    this.sealer = sealer;
    this.T = { runs: sql.t("runs"), events: sql.t("events"), forgotten: sql.t("forgotten") };
  }

  /** Opens the record in the map's database at `where` (none: a fresh map in memory), or in a store already open; with a sealer, at rest. */
  static async open(where: Where | Sql = {}, sealer?: RunSealer): Promise<ExchangeStore> {
    const sql = "tx" in where ? where : await map(where)("exchange");
    await migrate(sql, MIGRATIONS);
    return new ExchangeStore(sql, sealer);
  }

  close(): Promise<void> {
    return this.sql.close();
  }

  /** Records an event in a transaction of its own: numbered after the run's last, its run's summary moved on. */
  append(e: NewEvent): Promise<Appended> {
    return this.sql.tx((q) => this.add(q, e));
  }

  private noVault(): Error {
    return new Error("exchange: the record holds sealed events, and this exchange has no vault to open them");
  }

  /** A run's merged begins, opened. */
  private async opened(rows: { run: string; merged: MergedRow }[]): Promise<(RunInfo | undefined)[]> {
    const sealed = rows.map((r, i) => ({ r, i })).filter(({ r }) => isSealed(r.merged));
    const out = rows.map((r) => (r.merged && !isSealed(r.merged) ? r.merged : undefined));
    if (!sealed.length) return out;
    if (!this.sealer) throw this.noVault();
    for (let k = 0; k < sealed.length; k += LIMIT_MAX) {
      const part = sealed.slice(k, k + LIMIT_MAX);
      const got = await this.sealer.open(part.map(({ r }) => ({ run: r.run, value: (r.merged as { $s: Sealed }).$s })));
      part.forEach(({ i }, j) => (out[i] = got[j] as RunInfo | undefined));
    }
    return out;
  }

  /** Events as their rows keep them, their content opened. */
  private async events_(kept: Kept[]): Promise<ExchangeEvent[]> {
    const sealed = kept.filter((e) => e.$s);
    if (sealed.length && !this.sealer) throw this.noVault();
    const got = sealed.length ? await this.sealer!.open(sealed.map((e) => ({ run: e.run, value: e.$s! }))) : [];
    let j = 0;
    return kept.map((e) => {
      if (!e.$s) return e as ExchangeEvent;
      const { $s: _, ...rest } = e;
      return { ...rest, ...((got[j++] ?? {}) as object) } as ExchangeEvent;
    });
  }

  /**
   * Records an event in a transaction already open (`importJournal` moves a
   * journal in one). An event of a forgotten run is numbered and not kept.
   * A row given already sealed (`$s`, from an old journal) is kept as it is.
   */
  async add(q: Query, e: NewEvent | (Kept & Partial<Pick<ExchangeEvent, "id" | "seq">>)): Promise<Appended> {
    const T = this.T;
    // The run's row, held to the end of the transaction: the next append to this run waits, and numbers after.
    await q.query(`INSERT INTO ${T.runs} (run) VALUES ($1) ON CONFLICT (run) DO NOTHING`, [e.run]);
    const [run] = await q.query<{ count: number; merged: MergedRow; started: string | null; ended: string | null; person: string | null }>(
      `SELECT count, merged, started, ended, person FROM ${T.runs} WHERE run = $1 FOR UPDATE`,
      [e.run],
    );
    const seq = e.seq ?? run!.count + 1;
    const event = { ...e, seq, id: e.id ?? `${e.run}:${seq}` } as ExchangeEvent & { $s?: Sealed };
    const [gone] = await q.query(`SELECT 1 FROM ${T.forgotten} WHERE run = $1`, [e.run]);
    const notKept = async (): Promise<Appended> => {
      await q.query(`DELETE FROM ${T.runs} WHERE run = $1 AND count = 0`, [e.run]);
      return { event, kept: false };
    };
    if (gone) return notKept();

    // The content, sealed with the run's key at rest; a run whose key is gone is forgotten.
    let row: Kept = event;
    let detail = event.detail;
    if (event.$s) {
      if (event.kind === "begin" || event.kind === "end") {
        if (!this.sealer) throw this.noVault();
        detail = ((await this.sealer.open([{ run: event.run, value: event.$s }]))[0] as { detail?: Json } | undefined)?.detail as ExchangeEvent["detail"];
      }
    } else if (this.sealer) {
      const content = contentOf(event);
      if (content !== undefined) {
        const sealed = await this.sealer.seal(event.run, content);
        if (!sealed) {
          await q.query(`INSERT INTO ${T.forgotten} (run) VALUES ($1) ON CONFLICT DO NOTHING`, [e.run]);
          return notKept();
        }
        row = { ...withoutContent(event), $s: sealed };
      }
    }

    // The run's summary: its begins merged (sealed again at rest), its end, its last time.
    const [prior] = run!.merged ? await this.opened([{ run: e.run, merged: run!.merged }]) : [undefined];
    const s = see({ ...(prior ? { merged: prior } : {}), ...(run!.started ? { started: run!.started } : {}), ...(run!.ended ? { ended: run!.ended } : {}) }, {
      ...event,
      ...(detail !== undefined ? { detail } : {}),
    });
    let merged: MergedRow = s.merged ?? null;
    if (s.merged && s.merged !== prior && this.sealer) {
      const sealed = await this.sealer.seal(e.run, s.merged as unknown as Json);
      if (!sealed) {
        await q.query(`INSERT INTO ${T.forgotten} (run) VALUES ($1) ON CONFLICT DO NOTHING`, [e.run]);
        return notKept();
      }
      merged = { $s: sealed };
    } else if (s.merged === prior) merged = run!.merged;
    const person = personOf(s.merged) ?? null;
    const item = itemOf(s.merged);
    const [inserted] = await q.query<{ n: number }>(
      `INSERT INTO ${T.events} (run, seq, item, node, body) VALUES ($1, $2, $3, $4, $5::json) RETURNING n`,
      [e.run, seq, item, event.node ?? null, JSON.stringify(row)],
    );
    const lastMs = Date.parse(event.time);
    await q.query(
      `UPDATE ${T.runs} SET item = $2, n = $3, count = GREATEST(count, $4), merged = $5::json, started = $6, ended = $7, last = $8, last_ms = $9, person = $10, shown = $11 WHERE run = $1`,
      [e.run, item, inserted!.n, seq, merged === null ? null : JSON.stringify(merged), s.started ?? null, s.ended ?? null, s.last ?? null, Number.isNaN(lastMs) ? null : lastMs, person, !!s.merged],
    );
    const out = { ...event } as ExchangeEvent & { $s?: Sealed };
    if (out.$s) {
      delete out.$s;
      if (detail !== undefined) out.detail = detail;
    }
    return { event: out, kept: true, ...(person ? { person } : {}) };
  }

  private async infos(rows: RunRow[]): Promise<RunInfo[]> {
    const merged = await this.opened(rows);
    return rows.flatMap((r, i) => {
      const info = infoOf({
        ...(merged[i] ? { merged: merged[i] } : {}),
        ...(r.started ? { started: r.started } : {}),
        ...(r.ended ? { ended: r.ended } : {}),
        ...(r.last ? { last: r.last } : {}),
      });
      return info ? [info] : [];
    });
  }

  /** A run's summary, or nothing for a run with no begin (or one forgotten). */
  async info(run: RunId): Promise<RunInfo | undefined> {
    const rows = await this.sql.query<RunRow>(`SELECT run, n, merged, started, ended, last FROM ${this.T.runs} WHERE run = $1`, [run]);
    return (await this.infos(rows))[0];
  }

  /** The person whose run it is; undefined for a run with none. */
  async personOf(run: RunId): Promise<string | undefined> {
    const [r] = await this.sql.query<{ person: string | null }>(`SELECT person FROM ${this.T.runs} WHERE run = $1`, [run]);
    return r?.person ?? undefined;
  }

  /** Runs with a begin, the one whose latest event came last first; with `person`, only theirs. The cursor is that event's number. */
  async runs(page?: PageRequest, person?: string): Promise<Page<RunInfo>> {
    const limit = limitOf(page);
    const before = page?.after ? Number(page.after) : Number.MAX_SAFE_INTEGER;
    const rows = await this.sql.query<RunRow>(
      `SELECT run, n, merged, started, ended, last FROM ${this.T.runs} WHERE shown AND n < $1 ${person !== undefined ? "AND person = $3" : ""} ORDER BY n DESC LIMIT $2`,
      person !== undefined ? [before, limit + 1, person] : [before, limit + 1],
    );
    const items = await this.infos(rows.slice(0, limit));
    return rows.length > limit ? { items, next: String(rows[limit - 1]!.n) } : { items };
  }

  /** A run's events in seq order. The cursor is the last seq given. */
  async events(run: RunId, page?: PageRequest): Promise<Page<ExchangeEvent>> {
    const limit = limitOf(page);
    const after = page?.after ? Number(page.after) : 0;
    const rows = await this.sql.query<{ seq: number; body: Kept }>(
      `SELECT seq, body FROM ${this.T.events} WHERE run = $1 AND seq > $2 ORDER BY seq LIMIT $3`,
      [run, after, limit + 1],
    );
    const items = await this.events_(rows.slice(0, limit).map((r) => r.body));
    return rows.length > limit ? { items, next: String(rows[limit - 1]!.seq) } : { items };
  }

  /** A node's events across runs, newest first; with `person`, only in their runs. The cursor is the last one's number. */
  async said(node: string, page?: PageRequest, person?: string): Promise<Page<ExchangeEvent>> {
    const limit = limitOf(page);
    const before = page?.after ? Number(page.after) : Number.MAX_SAFE_INTEGER;
    const T = this.T;
    const rows = await this.sql.query<{ n: number; body: Kept }>(
      person !== undefined
        ? `SELECT e.n, e.body FROM ${T.events} e JOIN ${T.runs} r ON r.run = e.run WHERE e.node = $1 AND e.n < $2 AND r.person = $4 ORDER BY e.n DESC LIMIT $3`
        : `SELECT n, body FROM ${T.events} WHERE node = $1 AND n < $2 ORDER BY n DESC LIMIT $3`,
      person !== undefined ? [node, before, limit + 1, person] : [node, before, limit + 1],
    );
    const items = await this.events_(rows.slice(0, limit).map((r) => r.body));
    return rows.length > limit ? { items, next: String(rows[limit - 1]!.n) } : { items };
  }

  /** Drops every run last heard from before `before` (ms since 1970), whole, in one transaction; gives the runs dropped. */
  prune(before: number): Promise<RunId[]> {
    const T = this.T;
    return this.sql.tx(async (q) => {
      const gone = await q.query<{ run: string }>(`DELETE FROM ${T.runs} WHERE last_ms < $1 RETURNING run`, [before]);
      if (gone.length) await q.query(`DELETE FROM ${T.events} WHERE run = ANY($1::text[])`, [gone.map((g) => g.run)]);
      return gone.map((g) => g.run);
    });
  }

  /**
   * Forgets a run for good: its key destroyed (at rest), its rows gone, and
   * anything it sends later not kept. In clear, the database is scrubbed
   * after, so no copy of what it said is left in its files.
   */
  async forget(run: RunId): Promise<void> {
    const T = this.T;
    await this.sealer?.forget(run);
    await this.sql.tx(async (q) => {
      await q.query(`INSERT INTO ${T.forgotten} (run) VALUES ($1) ON CONFLICT DO NOTHING`, [run]);
      await q.query(`DELETE FROM ${T.events} WHERE run = $1`, [run]);
      await q.query(`DELETE FROM ${T.runs} WHERE run = $1`, [run]);
    });
    if (!this.sealer) await this.sql.scrub();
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
    // At rest, with the vault's seal and forget: each run's content sealed with its own key (at-rest.ts).
    const sealing = ctx.fiber.inject.includes("vault.seal") && ctx.fiber.inject.includes("vault.forget");
    const sealer = sealing ? runSealer(ctx.get<VaultSeal>("vault.seal"), ctx.get<VaultForget>("vault.forget")) : undefined;
    const record = await ExchangeStore.open(config.store ?? {}, sealer);
    // Appends and prunes in flight finish before the store closes.
    let pending: Promise<unknown> = Promise.resolve();
    const track = <T>(p: Promise<T>): Promise<T> => {
      pending = Promise.all([pending, p.catch(() => {})]);
      return p;
    };
    ctx.effect(() => () => void pending.finally(() => record.close()));
    const watchers = new Set<Watcher>();

    // Runs older than keepDays go, now and every hour.
    const days = config.keepDays ?? KEEP_DAYS;
    if (days > 0) {
      const prune = () => track(record.prune(Date.now() - days * 86_400_000));
      await prune();
      ctx.effect(() => {
        const every = setInterval(() => void prune().catch((err) => ctx.runtime.report(ctx.fiber, err)), 3_600_000);
        every.unref?.();
        return () => clearInterval(every);
      });
    }

    ctx.provide<ExchangeAppend>("exchange.append", () => ({
      async append(e) {
        const { event, kept, person } = await track(record.append(e));
        // Streamed once kept: an event of a forgotten run goes nowhere.
        if (!kept) return event;
        for (const w of [...watchers]) {
          if (w.person !== undefined && w.person !== person) continue;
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

    // Forgetting a run, where the map declares actions: on a person's word, theirs only on a shared map.
    if (ctx.fiber.inject.includes("action.register")) {
      ctx.get<ActionRegister>("action.register").register({
        name: FORGET_RUN,
        title: "Forget an agent run for good",
        doc:
          "On a person's word only (authority of human, else exchange.authority). Everything the run's events said (prompts, tool input and output, replies, its title, task and checkout) goes from the exchange; where it is sealed, its key is destroyed, so no copy of the database (a backup) opens it again. Anything more the run sends is not kept. On a run with the fact person, only that person may. The one thing here that can't be undone; the map's items and change sets are untouched.",
        input: { type: "object", properties: { run: { type: "string" } }, required: ["run"], additionalProperties: false },
        output: { type: "object", properties: { forgotten: { type: "string" } } },
        async run(input, call) {
          const run = (input as { run: string }).run;
          if (call.authority.of !== "human") {
            throw new Refused({ code: "exchange.authority", message: `Only a person forgets a run: an agent asks them, and runs ${FORGET_RUN} on their word (authority of "human").`, by: { plugin: "exchange" } });
          }
          const info = await record.info(run);
          if (!info) throw new Refused({ code: "exchange.unknown", message: `${run} is not a run the exchange keeps.`, by: { plugin: "exchange" } });
          const owner = personOf(info);
          if (owner && call.caller.actor?.id !== `person:${owner}`) {
            throw new Refused({ code: "exchange.not_yours", message: "This run is another person's: only the person who began it can forget it.", by: { plugin: "exchange" } });
          }
          await track(record.forget(run));
          return { forgotten: run };
        },
      });
    }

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

    // Edition 17: one person's runs only. A run is theirs by its fact `person`, kept in its row.
    ctx.provide<ExchangePerson>("exchange.person", (_caller, from) => ({
      async runs(person, page) {
        return person ? record.runs(page, person) : { items: [] };
      },
      async events(person, run, page) {
        return person && (await record.personOf(run)) === person ? record.events(run, page) : { items: [] };
      },
      async said(person, node, page) {
        return person ? record.said(node, page, person) : { items: [] };
      },
      watch(person, filter, on): Dispose {
        return from.effect(() => {
          // A person of "" is no one: a watch that never fires.
          const w = { filter, on, person: person || "\u0000" };
          watchers.add(w);
          return () => watchers.delete(w);
        });
      },
    }));
  },
};

export default exchange;
