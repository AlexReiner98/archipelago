/**
 * The graph's store: items, links and the last committed change sets, in
 * the schema `graph` of the map's Postgres database (runtime/store.ts).
 *
 * - `items` holds each item's fields as one JSON object. `n` is the order
 *   it was first made in, which is the stable order of every page; `type`,
 *   `src` and `dst` are copies of its `type`, `from` and `to` fields, so
 *   reads by type and by link end are indexed.
 * - `changes` keeps the last `keep` committed sets, for `since` and for
 *   watchers resuming from a cursor. Journalling them is history's.
 * - `seen` keeps the type each id last had, after it is gone too, so a
 *   watcher by type hears of a removal.
 * - `meta` holds `seq`, the number of the last committed set. A commit
 *   takes the next one by updating that row, which holds it until the
 *   commit ends: writers in any number of processes are numbered one after
 *   another, with no gaps, in the order they commit.
 *
 * Every read is bounded. `apply` is all or nothing, in one transaction.
 */
import { map, migrate, type Query, type Sql, type Where } from "../../runtime/store.ts";
import type { Committed, Fact, HeaderFor, Proposed } from "../../spec/changeset.ts";
import type { Cursor, Id, Json, Page, PageRequest } from "../../spec/common.ts";
import { Refused } from "../../spec/common.ts";
import type { Direction, ForgetInSet, Item, Link } from "../../spec/graph.ts";
import { LIMIT_MAX } from "../../spec/graph.ts";
import { withHeaderNow } from "./renamed.ts";

export type Fields = Record<string, Json>;

const same = (a: Json | undefined, b: Json | undefined) => JSON.stringify(a) === JSON.stringify(b);

export function limitOf(page?: PageRequest): number {
  return Math.max(1, Math.min(page?.limit ?? 100, LIMIT_MAX));
}

export function itemOf(id: Id, fields: Fields): Item | Link {
  const { type, ...rest } = fields;
  const item: Item = { id, type: String(type), fields: rest };
  if (typeof rest.from === "string" && typeof rest.to === "string") return { ...item, from: rest.from, to: rest.to };
  return item;
}

/**
 * Applies facts to a copy of what they touch, all or nothing. A `+` on a
 * field holding another value, or a `-` of a value the field doesn't hold,
 * fails the whole set with `graph.conflict`. `items` need only hold the
 * ids the facts touch.
 */
export function applyFacts(items: Map<Id, Fields>, facts: readonly Fact[]): Map<Id, Fields | null> {
  const touched = new Map<Id, Fields | null>();
  const fieldsOf = (id: Id) => {
    if (!touched.has(id)) touched.set(id, items.has(id) ? { ...items.get(id)! } : null);
    return touched.get(id);
  };
  const conflicts: Json[] = [];
  for (const fact of facts) {
    const [op, id, field, value] = fact;
    const f = fieldsOf(id) ?? {};
    if (op === "+") {
      if (field in f && !same(f[field], value)) conflicts.push(fact);
      else f[field] = value;
    } else {
      if (!same(f[field], value)) conflicts.push(fact);
      else delete f[field];
    }
    touched.set(id, Object.keys(f).length ? f : null);
  }
  if (conflicts.length) {
    throw new Refused({
      code: "graph.conflict",
      message: `${conflicts.length} fact(s) don't hold against the graph now: a field set to another value, or a retraction of a value it doesn't hold.`,
      by: { plugin: "graph" },
      detail: conflicts,
    });
  }
  return touched;
}

/** The facts that make an item as it is now: its type first, then its other fields. */
export function factsOf(id: Id, fields: Fields): Fact[] {
  const facts: Fact[] = [];
  if ("type" in fields) facts.push(["+", id, "type", fields.type!]);
  for (const [field, value] of Object.entries(fields)) if (field !== "type") facts.push(["+", id, field, value]);
  return facts;
}

/**
 * The store's layout, a step at a time (runtime/store.ts `migrate`). Only
 * ever added to. Fields are kept as `json`, not `jsonb`, so an item's fields
 * come back in the order they were written, as they always have.
 */
export const MIGRATIONS = [
  `CREATE TABLE {t:meta} (key text PRIMARY KEY, value bigint NOT NULL);
   INSERT INTO {t:meta} (key, value) VALUES ('seq', 0);
   CREATE TABLE {t:items} (
     n integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
     id text NOT NULL UNIQUE,
     type text,
     src text,
     dst text,
     fields json NOT NULL
   );
   CREATE INDEX ON {t:items} (type, n);
   CREATE INDEX ON {t:items} (src, type, n);
   CREATE INDEX ON {t:items} (dst, type, n);
   CREATE TABLE {t:changes} (seq bigint PRIMARY KEY, body json NOT NULL);
   CREATE TABLE {t:seen} (id text PRIMARY KEY, type text NOT NULL);`,
];

type Row = { n: number; id: string; fields: Fields };

/**
 * Who a read is for, where the map's sight is enforced (plugins/share): its
 * statements run in a transaction as `role`, with `app.actor` set, so the
 * database's policies give only the rows that actor may see. None: the read
 * is the plugin's own, and sees every row.
 */
export interface Sight {
  actor: string;
  role: string;
}

const readOnlyRefusal = () => new Refused({ code: "graph.read_only", message: "This store is read-only: nothing writes to it.", by: { plugin: "graph" } });

export class Store {
  readonly sql: Sql;
  readonly readOnly: boolean;
  private readonly keep: number;
  private seq = 0;
  private readonly T: { meta: string; items: string; changes: string; seen: string };

  private constructor(sql: Sql, keep: number, readOnly: boolean) {
    this.sql = sql;
    this.keep = keep;
    this.readOnly = readOnly;
    this.T = { meta: sql.t("meta"), items: sql.t("items"), changes: sql.t("changes"), seen: sql.t("seen") };
  }

  /**
   * Opens the graph's store in the map's database at `where` (none: a fresh
   * map in memory), brought to the newest layout. `readOnly` refuses every
   * write: an archive. `sql` opens it in a store already open, the map's.
   */
  static async open(where: Where | Sql = {}, keep = 1000, opts: { readOnly?: boolean } = {}): Promise<Store> {
    const sql = "tx" in where ? where : await map(where)("graph");
    await migrate(sql, MIGRATIONS);
    const store = new Store(sql, keep, !!opts.readOnly);
    store.seq = await store.lastSeq(sql);
    return store;
  }

  private async lastSeq(q: Query): Promise<number> {
    const [row] = await q.query<{ value: number }>(`SELECT value FROM ${this.T.meta} WHERE key = 'seq'`);
    return Number(row?.value ?? 0);
  }

  close(): Promise<void> {
    return this.sql.close();
  }

  /** Applies a change set whole, or throws `Refused` and changes nothing. */
  async apply(change: Proposed): Promise<Committed> {
    if (this.readOnly) throw readOnlyRefusal();
    const ids = [...new Set(change.facts.map((f) => f[1]))];
    const T = this.T;
    // Who the set is for (app.actor): a plugin keeping who made what (plugins/share) reads it in the same transaction.
    // A set an agent made for a person (box, edition 24) is theirs: what it makes, they made.
    const actor = (change.header as HeaderFor | undefined)?.for?.id ?? change.header?.actor?.id;
    const committed = await this.sql.tx(async (q) => {
      // Taking the number first holds the row: the next writer waits here, and reads what this one left.
      const [n] = await q.query<{ value: number }>(`UPDATE ${T.meta} SET value = value + 1 WHERE key = 'seq' RETURNING value`);
      const seq = Number(n!.value);
      const now = new Map<Id, Fields>();
      for (const r of await q.query<Row>(`SELECT id, fields FROM ${T.items} WHERE id = ANY($1)`, [ids])) now.set(r.id, r.fields);
      const touched = applyFacts(now, change.facts);
      for (const [id, f] of touched) {
        if (!f) {
          if (now.has(id)) await q.query(`DELETE FROM ${T.items} WHERE id = $1`, [id]);
          continue;
        }
        const type = f.type === undefined ? null : String(f.type);
        const link = typeof f.from === "string" && typeof f.to === "string";
        const cols = [type, link ? (f.from as string) : null, link ? (f.to as string) : null, JSON.stringify(f)];
        if (now.has(id)) await q.query(`UPDATE ${T.items} SET type = $1, src = $2, dst = $3, fields = $4::json WHERE id = $5`, [...cols, id]);
        else await q.query(`INSERT INTO ${T.items} (type, src, dst, fields, id) VALUES ($1, $2, $3, $4::json, $5)`, [...cols, id]);
        if (type !== null) await q.query(`INSERT INTO ${T.seen} (id, type) VALUES ($1, $2) ON CONFLICT (id) DO UPDATE SET type = excluded.type`, [id, type]);
      }
      const done: Committed = { ...change, id: `c${seq}`, seq, committed: new Date().toISOString() };
      await q.query(`INSERT INTO ${T.changes} (seq, body) VALUES ($1, $2::json)`, [seq, JSON.stringify(done)]);
      if (seq > this.keep) await q.query(`DELETE FROM ${T.changes} WHERE seq <= $1`, [seq - this.keep]);
      return done;
    }, actor ? { actor } : undefined);
    this.seq = Math.max(this.seq, committed.seq);
    return committed;
  }

  /**
   * Forgotten values out of the sets it keeps (`graph.forget`, edition 15):
   * each fact named by its index, and the header's `reason` and
   * `authority.basis`, become the digest the journal holds for them. A set
   * it no longer keeps is passed over. The old row versions are vacuumed
   * after, so the table keeps no copy of what was overwritten.
   */
  async forget(changes: readonly ForgetInSet[]): Promise<number> {
    if (this.readOnly) throw readOnlyRefusal();
    const T = this.T;
    const n = await this.sql.tx(async (q) => {
      let n = 0;
      for (const c of changes) {
        const seq = Number(/^c(\d+)$/.exec(c.set)?.[1]);
        if (!Number.isFinite(seq)) continue;
        const [row] = await q.query<{ body: Committed }>(`SELECT body FROM ${T.changes} WHERE seq = $1`, [seq]);
        if (!row) continue;
        const body = row.body;
        for (const [i, d] of c.facts ?? []) {
          const f = body.facts[i];
          if (f) body.facts[i] = [f[0], f[1], f[2], d as unknown as Json];
        }
        if (c.reason) body.header.reason = c.reason as unknown as string;
        if (c.basis && body.header.authority) body.header.authority = { ...body.header.authority, basis: c.basis as unknown as string };
        await q.query(`UPDATE ${T.changes} SET body = $1::json WHERE seq = $2`, [JSON.stringify(body), seq]);
        n++;
      }
      return n;
    });
    if (n) await this.sql.exec(`VACUUM ${T.changes}`);
    return n;
  }

  /** Rows of one read: as the sight's actor and role when there is one, else the store's own. */
  private read<T>(sight: Sight | undefined, text: string, params: readonly unknown[]): Promise<T[]> {
    if (!sight) return this.sql.query<T>(text, params);
    return this.sql.tx((q) => q.query<T>(text, params), { actor: sight.actor, role: sight.role });
  }

  async get(ids: Id[], sight?: Sight): Promise<(Item | null)[]> {
    const want = ids.slice(0, LIMIT_MAX);
    const found = new Map<Id, Item>();
    for (const r of await this.read<Row>(sight, `SELECT id, fields FROM ${this.T.items} WHERE id = ANY($1)`, [want])) found.set(r.id, itemOf(r.id, r.fields));
    return want.map((id) => found.get(id) ?? null);
  }

  async of(type: string, page?: PageRequest, sight?: Sight): Promise<Page<Item>> {
    const limit = limitOf(page);
    return this.paged(await this.read<Row>(sight, `SELECT n, id, fields FROM ${this.T.items} WHERE type = $1 AND n > $2 ORDER BY n LIMIT $3`, [type, after(page), limit + 1]), limit);
  }

  async links(id: Id, opts: { type?: string; dir: Direction }, page?: PageRequest, sight?: Sight): Promise<Page<Link>> {
    const limit = limitOf(page);
    const end = opts.dir === "out" ? "src = $1" : opts.dir === "in" ? "dst = $1" : "(src = $1 OR dst = $1)";
    const rows = await this.read<Row>(
      sight,
      `SELECT n, id, fields FROM ${this.T.items} WHERE ${end} AND ($2::text IS NULL OR type = $2) AND n > $3 ORDER BY n LIMIT $4`,
      [id, opts.type ?? null, after(page), limit + 1],
    );
    return this.paged(rows, limit) as Page<Link>;
  }

  /** Every item, a page at a time, in the order they were made: for export, not for plugins. */
  async all(page?: PageRequest, sight?: Sight): Promise<Page<Item>> {
    const limit = limitOf(page);
    return this.paged(await this.read<Row>(sight, `SELECT n, id, fields FROM ${this.T.items} WHERE n > $1 ORDER BY n LIMIT $2`, [after(page), limit + 1]), limit);
  }

  async since(page?: PageRequest): Promise<Page<Committed>> {
    const limit = limitOf(page);
    const rows = await this.sql.query<{ seq: number; body: Committed }>(`SELECT seq, body FROM ${this.T.changes} WHERE seq > $1 ORDER BY seq LIMIT $2`, [
      page?.after ? Number(page.after) || 0 : 0,
      limit + 1,
    ]);
    const items = rows.slice(0, limit).map((r) => withHeaderNow(r.body));
    return rows.length > limit ? { items, next: String(items.at(-1)!.seq) } : { items };
  }

  /** The cursor of the last set committed: read from the database, so another writer's sets count. */
  async now(): Promise<Cursor> {
    this.seq = await this.lastSeq(this.sql);
    return String(this.seq);
  }

  /** The types the ids have or last had. */
  async typesOf(ids: readonly Id[]): Promise<Map<Id, string>> {
    const rows = await this.sql.query<{ id: string; type: string }>(`SELECT id, type FROM ${this.T.seen} WHERE id = ANY($1)`, [[...new Set(ids)]]);
    return new Map(rows.map((r) => [r.id, r.type]));
  }

  /** How many items there are, all told and by type. */
  async counts(): Promise<{ items: number; types: Record<string, number> }> {
    const types: Record<string, number> = {};
    let items = 0;
    for (const r of await this.sql.query<{ type: string | null; n: number }>(`SELECT type, count(*)::int AS n FROM ${this.T.items} GROUP BY type ORDER BY type`)) {
      types[String(r.type)] = r.n;
      items += r.n;
    }
    return { items, types };
  }

  private paged(rows: Row[], limit: number): Page<Item> {
    const items = rows.slice(0, limit).map((r) => itemOf(r.id, r.fields));
    return rows.length > limit ? { items, next: String(rows[limit - 1]!.n) } : { items };
  }
}

function after(page?: PageRequest): number {
  return page?.after ? Number(page.after) || 0 : 0;
}
