/**
 * Quarantine: change sets that didn't fit, kept whole with what was wrong,
 * in the schema `schema` of the map's Postgres database (runtime/store.ts).
 * A held set stays until it is released (sent again, and applied) or dropped
 * by someone's choice; either way the record stays.
 *
 * - `quarantine`: one row per held set, `n` its number (`q<n>`), its body as
 *   JSON, and `item`, the first item it touches, with `items`, all of them:
 *   what row-level security will key on (a held set is seen by whoever sees
 *   every item in it).
 * - `record`: per type, items made of it and sets held for it.
 * - `known`: each type as it was last seen defined, kept after it goes.
 *
 * `record` and `known` are about types, not items: their `item` is null.
 */
import { map, migrate, type Sql, type Where } from "../../runtime/store.ts";
import type { ChangeSetId, Proposed } from "../../spec/changeset.ts";
import type { Page, PageRequest } from "../../spec/common.ts";
import { LIMIT_MAX } from "../../spec/graph.ts";
import type { Problem } from "./check.ts";

export type State = "held" | "released" | "dropped";

export interface Held {
  id: string;
  at: string;
  state: State;
  change: Proposed;
  problems: Problem[];
  /** When released: the change set it was applied as. When dropped: why. */
  released?: ChangeSetId;
  dropped?: { reason: string; by: string };
}

/**
 * A type as it was last seen defined: by which plugin, and its base (`link`
 * for a kind of link). Kept after the type goes, so what is left on the
 * graph can say whose it was.
 */
export interface Known {
  type: string;
  plugin: string;
  base: string;
  at: string;
}

/** A type's record: how many items were made of it, how many held sets it caused, and when last. */
export interface TypeRecord {
  type: string;
  made: number;
  misses: number;
  lastMade?: string;
  lastMiss?: string;
}

/** The store's layout, a step at a time (runtime/store.ts `migrate`). Only ever added to. */
export const MIGRATIONS = [
  `CREATE TABLE {t:quarantine} (
     n integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
     state text NOT NULL,
     item text,
     items text[] NOT NULL DEFAULT '{}',
     body json NOT NULL
   );
   CREATE INDEX ON {t:quarantine} (state, n);
   CREATE INDEX ON {t:quarantine} (item);
   CREATE TABLE {t:record} (
     type text PRIMARY KEY,
     item text,
     made integer NOT NULL DEFAULT 0,
     misses integer NOT NULL DEFAULT 0,
     last_made text,
     last_miss text
   );
   CREATE TABLE {t:known} (
     type text PRIMARY KEY,
     item text,
     plugin text NOT NULL,
     base text,
     at text NOT NULL
   );`,
];

type Body = Omit<Held, "id">;

export class Quarantine {
  readonly sql: Sql;
  private readonly T: { quarantine: string; record: string; known: string };

  private constructor(sql: Sql) {
    this.sql = sql;
    this.T = { quarantine: sql.t("quarantine"), record: sql.t("record"), known: sql.t("known") };
  }

  /** Opens the quarantine in the map's database at `where` (none: a fresh map in memory), or in a store already open. */
  static async open(where: Where | Sql = {}): Promise<Quarantine> {
    const sql = "tx" in where ? where : await map(where)("schema");
    await migrate(sql, MIGRATIONS);
    return new Quarantine(sql);
  }

  /** Remembers each type defined now, by whom; one that was known already takes its newest definer. */
  async knew(types: Omit<Known, "at">[], at: string): Promise<void> {
    if (!types.length) return;
    await this.sql.tx(async (q) => {
      for (const t of types)
        await q.query(
          `INSERT INTO ${this.T.known} (type, plugin, base, at) VALUES ($1, $2, $3, $4)
           ON CONFLICT (type) DO UPDATE SET plugin = excluded.plugin, base = excluded.base, at = excluded.at`,
          [t.type, t.plugin, t.base, at],
        );
    });
  }

  /** Every type ever seen defined, with whom it was last defined by. */
  async known(): Promise<Known[]> {
    return this.sql.query<Known>(`SELECT type, plugin, base, at FROM ${this.T.known} ORDER BY type`);
  }

  /** Counts items made, by type, as of `at`. */
  async made(types: string[], at: string): Promise<void> {
    const counts = new Map<string, number>();
    for (const t of types) counts.set(t, (counts.get(t) ?? 0) + 1);
    if (!counts.size) return;
    await this.sql.tx(async (q) => {
      for (const [t, n] of counts)
        await q.query(
          `INSERT INTO ${this.T.record} (type, made, last_made) VALUES ($1, $2, $3)
           ON CONFLICT (type) DO UPDATE SET made = ${this.T.record}.made + excluded.made, last_made = excluded.last_made`,
          [t, n, at],
        );
    });
  }

  /** Counts one held set against each type it had a misfitting item of. */
  async missed(types: string[], at: string): Promise<void> {
    const once = [...new Set(types)];
    if (!once.length) return;
    await this.sql.tx(async (q) => {
      for (const t of once)
        await q.query(
          `INSERT INTO ${this.T.record} (type, misses, last_miss) VALUES ($1, 1, $2)
           ON CONFLICT (type) DO UPDATE SET misses = ${this.T.record}.misses + 1, last_miss = excluded.last_miss`,
          [t, at],
        );
    });
  }

  async record(): Promise<TypeRecord[]> {
    const rows = await this.sql.query<{ type: string; made: number; misses: number; last_made: string | null; last_miss: string | null }>(
      `SELECT type, made, misses, last_made, last_miss FROM ${this.T.record} ORDER BY type`,
    );
    return rows.map((r) => ({
      type: r.type,
      made: r.made,
      misses: r.misses,
      ...(r.last_made ? { lastMade: r.last_made } : {}),
      ...(r.last_miss ? { lastMiss: r.last_miss } : {}),
    }));
  }

  close(): Promise<void> {
    return this.sql.close();
  }

  async hold(change: Proposed, problems: Problem[]): Promise<Held> {
    const at = new Date().toISOString();
    const body: Body = { at, state: "held", change, problems };
    const items = [...new Set(change.facts.map((f) => f[1]))];
    const [row] = await this.sql.query<{ n: number }>(
      `INSERT INTO ${this.T.quarantine} (state, item, items, body) VALUES ('held', $1, $2, $3::json) RETURNING n`,
      [items[0] ?? null, items, JSON.stringify(body)],
    );
    return { id: `q${row!.n}`, ...body };
  }

  async get(id: string): Promise<Held | undefined> {
    const n = Number(/^q(\d+)$/.exec(id)?.[1]);
    if (!Number.isFinite(n)) return undefined;
    const [r] = await this.sql.query<{ body: Body }>(`SELECT body FROM ${this.T.quarantine} WHERE n = $1`, [n]);
    return r ? { id, ...r.body } : undefined;
  }

  /**
   * Moves a held set to `state`, only while it is held: two servers releasing
   * or dropping one set at once, one wins. Says whether this one did.
   */
  private async settle(id: string, change: (h: Held) => Held): Promise<boolean> {
    const n = Number(/^q(\d+)$/.exec(id)?.[1]);
    if (!Number.isFinite(n)) return false;
    return this.sql.tx(async (q) => {
      const [r] = await q.query<{ body: Body }>(`SELECT body FROM ${this.T.quarantine} WHERE n = $1 AND state = 'held' FOR UPDATE`, [n]);
      if (!r) return false;
      const { id: _id, ...body } = change({ id, ...r.body });
      await q.query(`UPDATE ${this.T.quarantine} SET state = $1, body = $2::json WHERE n = $3`, [body.state, JSON.stringify(body), n]);
      return true;
    });
  }

  released(id: string, change: ChangeSetId): Promise<boolean> {
    return this.settle(id, (h) => ({ ...h, state: "released", released: change }));
  }

  dropped(id: string, reason: string, by: string): Promise<boolean> {
    return this.settle(id, (h) => ({ ...h, state: "dropped", dropped: { reason, by } }));
  }

  async list(state: State | undefined, page?: PageRequest): Promise<Page<Held>> {
    const limit = Math.max(1, Math.min(page?.limit ?? 50, LIMIT_MAX));
    const before = page?.after ? Number(page.after) : 2 ** 31 - 1;
    const rows = await this.sql.query<{ n: number; body: Body }>(
      `SELECT n, body FROM ${this.T.quarantine} WHERE ($1::text IS NULL OR state = $1) AND n < $2 ORDER BY n DESC LIMIT $3`,
      [state ?? null, before, limit + 1],
    );
    const items = rows.slice(0, limit).map((r) => ({ id: `q${r.n}`, ...r.body }));
    return rows.length > limit ? { items, next: String(rows[limit - 1]!.n) } : { items };
  }
}
