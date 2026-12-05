/**
 * The journal's store: every committed change set in full, in the schema
 * `history` of the map's Postgres database (runtime/store.ts), changed
 * only by numbered migrations (`MIGRATIONS`).
 *
 * - `entries` holds each set's header, and which later set undid it, if
 *   one has; `facts` its facts, a row each, in order. The inverse is the
 *   facts flipped (spec/changeset.ts), never kept.
 * - `checkpoints` hold the whole map at one seq, each item's fields, for a
 *   map whose entries don't reach back to its first change (a journal
 *   begun late): the log is then the latest checkpoint and every entry
 *   after it.
 * - `snapshots` hold what older entries were folded into, when a map folds
 *   at all (off unless `keep` is set): the range they covered, who made
 *   them, and their net facts (`snapshot_facts`). The log is the truth:
 *   snapshots then entries, in order, rebuild every item (`replay`).
 *
 * Every table that holds map data has an `item` column: a fact's item, a
 * set's own id for its header (its reason is sealed with the set's key),
 * a checkpoint's item. Row-level security keys on it (issue #99).
 *
 * The log is tamper-evident (chain.ts): each set holds the hash of the one
 * before it and is signed by the server's key; snapshots and checkpoints
 * are signed too. `verifyChain` checks it and names the first place it
 * doesn't hold.
 */
import { map, migrate, type Query, type Sql, type Where } from "../../runtime/store.ts";
import type { ChangeSetId, Committed, Fact, Header } from "../../spec/changeset.ts";
import { inverse } from "../../spec/changeset.ts";
import type { Json, Page, PageRequest } from "../../spec/common.ts";
import { Refused } from "../../spec/common.ts";
import { LIMIT_MAX } from "../../spec/graph.ts";
import type { ForgetInSet } from "../../spec/graph.ts";
import type { Sealed } from "../../spec/vault.ts";
import { isSealed } from "../../spec/vault.ts";
import { headerNow } from "../graph/renamed.ts";
import { digestOf, sameStored } from "../vault/crypto.ts";
import { canonical, chainKey, hashOf, setHash, START, type ChainBreak, type ChainKey, type ChainReport, type Signed } from "./chain.ts";
import { createHash } from "node:crypto";

const BY = { plugin: "history" };

/** One item from one point in the log to another. */
export interface Difference {
  id: string;
  /** Made: it had no fields before. Gone: none after. Else changed. */
  change: "made" | "gone" | "changed";
  type?: string;
  title?: string;
  /** Each field whose value differs, with what it held at each point (absent: empty). */
  fields: { field: string; before?: Json; after?: Json }[];
  /** The sets that touched it in between, oldest first, at most 10. */
  changes: string[];
}

/** An item's fields at two points, compared; null when they are the same. Pure. */
export function difference(id: string, before: Record<string, Json> | undefined, after: Record<string, Json> | undefined): Omit<Difference, "changes"> | null {
  const b = before ?? {};
  const a = after ?? {};
  const fields: Difference["fields"] = [];
  for (const field of new Set([...Object.keys(b), ...Object.keys(a)])) {
    if (same(b[field], a[field])) continue;
    fields.push({ field, ...(b[field] !== undefined ? { before: b[field] } : {}), ...(a[field] !== undefined ? { after: a[field] } : {}) });
  }
  if (!fields.length) return null;
  const empty = (x: Record<string, Json>) => Object.keys(x).length === 0;
  const type = (a.type ?? b.type) as string | undefined;
  const title = (a.title ?? b.title) as string | undefined;
  return {
    id,
    change: empty(b) ? "made" : empty(a) ? "gone" : "changed",
    ...(typeof type === "string" ? { type } : {}),
    ...(typeof title === "string" ? { title } : {}),
    fields,
  };
}

export interface Entry {
  id: ChangeSetId;
  seq: number;
  committed: string;
  header: Header;
  facts: Fact[];
  inverse: Fact[];
  /** The set that undid this one, while that undo stands. */
  undoneBy?: ChangeSetId;
}

/** The whole map at one seq. */
export interface Checkpoint {
  n: number;
  seq: number;
  at: string;
  items: number;
}

export interface Snapshot {
  n: number;
  /** The first and last seq folded into it. */
  first: number;
  last: number;
  from: string;
  to: string;
  /** How many sets it folds. */
  count: number;
  actors: string[];
  plugins: string[];
  actions: string[];
  /** The net change across the range: retract what was before, assert what was after. */
  facts: Fact[];
}

const same = (a: Json | undefined, b: Json | undefined) => JSON.stringify(a) === JSON.stringify(b);

/**
 * The net facts of a run of change sets, in order: for each field touched,
 * a retraction of what it held before the first and an assertion of what it
 * held after the last, where they differ. Applied to the graph as it was
 * before the run, it leaves the graph as it was after.
 */
export function netFacts(sets: readonly (readonly Fact[])[]): Fact[] {
  const at = new Map<string, { id: string; field: string; before?: Json; after?: Json }>();
  for (const facts of sets) {
    for (const [op, id, field, value] of facts) {
      const key = JSON.stringify([id, field]);
      let f = at.get(key);
      if (!f) {
        // The first fact on a field says what it held: a retraction names it, an assertion means it was empty.
        f = { id, field, ...(op === "-" ? { before: value, after: value } : {}) };
        at.set(key, f);
      }
      if (op === "+") f.after = value;
      else delete f.after;
    }
  }
  const out: Fact[] = [];
  for (const f of at.values()) {
    if (same(f.before, f.after)) continue;
    if (f.before !== undefined) out.push(["-", f.id, f.field, f.before]);
  }
  for (const f of at.values()) {
    if (same(f.before, f.after)) continue;
    if (f.after !== undefined) out.push(["+", f.id, f.field, f.after]);
  }
  return out;
}

/**
 * The store's layout, a step at a time (runtime/store.ts `migrate`). Only
 * ever added to. Values are `json`, not `jsonb`, so they come back in the
 * order they were written.
 */
export const MIGRATIONS = [
  `CREATE TABLE {t:meta} (key text PRIMARY KEY, value text NOT NULL);
   CREATE TABLE {t:entries} (
     seq bigint PRIMARY KEY,
     id text NOT NULL UNIQUE,
     item text NOT NULL,
     run text,
     committed text NOT NULL,
     header json NOT NULL,
     undone_by text,
     prev text NOT NULL,
     hash text NOT NULL,
     sig text,
     signer text
   );
   CREATE INDEX ON {t:entries} (run, seq);
   CREATE INDEX ON {t:entries} (committed);
   CREATE TABLE {t:facts} (seq bigint NOT NULL, n integer NOT NULL, item text NOT NULL, op text NOT NULL, field text NOT NULL, value json, PRIMARY KEY (seq, n));
   CREATE INDEX ON {t:facts} (item, seq);
   CREATE TABLE {t:touches} (item text NOT NULL, seq bigint NOT NULL, PRIMARY KEY (item, seq));
   CREATE INDEX ON {t:touches} (seq);
   CREATE TABLE {t:checkpoints} (n integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY, seq bigint NOT NULL, at text NOT NULL, items integer NOT NULL, hash text NOT NULL, sig text, signer text);
   CREATE TABLE {t:checkpoint_items} (n bigint NOT NULL, item text NOT NULL, fields json NOT NULL, PRIMARY KEY (n, item));
   CREATE TABLE {t:snapshots} (n integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY, first bigint NOT NULL, last bigint NOT NULL, body json NOT NULL, prev text NOT NULL, head text NOT NULL, sig text, signer text);
   CREATE TABLE {t:snapshot_facts} (snap integer NOT NULL, k integer NOT NULL, item text NOT NULL, op text NOT NULL, field text NOT NULL, value json, PRIMARY KEY (snap, k));
   CREATE INDEX ON {t:snapshot_facts} (item);
   CREATE TABLE {t:sealed} (item text NOT NULL, field text NOT NULL, value json NOT NULL, PRIMARY KEY (item, field));
   CREATE TABLE {t:forgetting} (item text PRIMARY KEY, sets json NOT NULL, at text NOT NULL);
   CREATE TABLE {t:digested} (item text PRIMARY KEY, at text NOT NULL);`,
];

/** A journal in clear: a test's, or one kept without the vault. */
const LAYOUT = "1";
/** A sealed journal (spec/vault.md, edition 15): content values sealed per item, retractions carrying their assertion's sealed form. */
export const SEALED_LAYOUT = "2";

/**
 * The items a set's facts touch: each fact's id, and the items a link's
 * `from` and `to` name, so a link made or cut shows on both its ends.
 */
export function touched(facts: readonly Fact[]): string[] {
  const out = new Set<string>();
  for (const [, id, field, value] of facts) {
    out.add(id);
    if ((field === "from" || field === "to") && typeof value === "string") out.add(value);
  }
  return [...out];
}

type Row = { seq: number; id: string; committed: string; header: Header; undone_by: string | null; prev: string; hash: string; sig: string | null; signer: string | null };
type FactRow = { seq: number; n: number; item: string; op: "+" | "-"; field: string; value: Json };
type SnapRow = { n: number; first: number; last: number; body: Omit<Snapshot, "n" | "facts">; prev: string; head: string; sig: string | null; signer: string | null };

/** A snapshot's hash: its body, its facts, and where it sits in the chain. */
function snapHash(s: Omit<Snapshot, "n">, prev: string, head: string): string {
  return hashOf({ ...s, prev, head });
}

/** A checkpoint's hash: what it is, and the hash of its items in order. */
function checkpointHash(c: Checkpoint, items: string): string {
  return hashOf({ n: c.n, seq: c.seq, at: c.at, items: c.items, hash: items });
}

const num = (v: unknown) => Number(v);

export class Journal {
  readonly sql: Sql;
  readonly key: ChainKey;
  private readonly T: Record<"meta" | "entries" | "facts" | "touches" | "checkpoints" | "checkpoint_items" | "snapshots" | "snapshot_facts" | "sealed" | "forgetting" | "digested", string>;

  /** Whether its content is sealed (layout 2): each sealed field's current sealed form is kept in `sealed`. */
  sealed: boolean;
  /** Opened with `upgrade` on a journal in clear (layout 1): it is sealed by `sealLog` (upgrade.ts) before it takes a set. */
  needsSealing = false;

  private constructor(sql: Sql, sealed: boolean, key: ChainKey) {
    this.sql = sql;
    this.sealed = sealed;
    this.key = key;
    const t = (n: string) => sql.t(n);
    this.T = {
      meta: t("meta"),
      entries: t("entries"),
      facts: t("facts"),
      touches: t("touches"),
      checkpoints: t("checkpoints"),
      checkpoint_items: t("checkpoint_items"),
      snapshots: t("snapshots"),
      snapshot_facts: t("snapshot_facts"),
      sealed: t("sealed"),
      forgetting: t("forgetting"),
      digested: t("digested"),
    };
  }

  /**
   * Opens the journal in the map's database at `where` (none: a fresh map
   * in memory), brought to the newest layout; `sql` opens it in a store
   * already open. `sealed`: the entries it is given are sealed (layout 2);
   * a journal sealed never opens as one that isn't, nor the other way.
   * `key` signs each set (chain.ts); none, the sets are chained unsigned.
   */
  static async open(where: Where | Sql = {}, opts: { sealed?: boolean; upgrade?: boolean; key?: ChainKey } = {}): Promise<Journal> {
    const sql = "tx" in where ? where : await map(where)("history");
    await migrate(sql, MIGRATIONS);
    const j = new Journal(sql, !!opts.sealed, opts.key ?? chainKey());
    const want = j.sealed ? SEALED_LAYOUT : LAYOUT;
    const [layout] = await sql.query<{ value: string }>(`SELECT value FROM ${j.T.meta} WHERE key = 'layout'`);
    if (!layout) await sql.query(`INSERT INTO ${j.T.meta} (key, value) VALUES ('layout', $1)`, [want]);
    else if (layout.value === LAYOUT && j.sealed && opts.upgrade) {
      // A journal kept in clear, to be sealed in place once (upgrade.ts): until then it reads and writes as it is.
      j.sealed = false;
      j.needsSealing = true;
    } else if (layout.value !== want) {
      await sql.close();
      throw new Error(
        `history journal ${sql.schema} has layout ${layout.value}${layout.value === SEALED_LAYOUT ? " (sealed)" : ""}; this plugin reads ${want}${j.sealed ? " (sealed)" : ""}` +
          (j.sealed ? ": the history plugin at rest seals a journal in clear when it loads it (upgrade.ts)" : ": a sealed journal opens only with the vault (plugins/history/at-rest.ts)"),
      );
    }
    // The sealed form of each sealed field now is a projection of the log: made again from it when missing.
    if (j.sealed && !(await sql.query(`SELECT 1 FROM ${j.T.meta} WHERE key = 'sealed'`)).length) {
      const { items } = await j.replay();
      await sql.tx(async (q) => {
        await q.query(`DELETE FROM ${j.T.sealed}`);
        const put: [string, string, Json][] = [];
        for (const [id, fields] of items) for (const [field, value] of Object.entries(fields)) if (isSealed(value)) put.push([id, field, value]);
        await j.putSealed(q, put);
        await q.query(`INSERT INTO ${j.T.meta} (key, value) VALUES ('sealed', '1')`);
      });
    }
    return j;
  }

  /** The same journal read and written inside one transaction `q`: every query runs in it. */
  static within(j: Journal, q: Query): Journal {
    const sql: Sql = { schema: j.sql.schema, t: (n) => j.sql.t(n), query: (text, params) => q.query(text, params), exec: (text) => q.exec(text), tx: (fn) => fn(q), close: async () => {} };
    const view = new Journal(sql, j.sealed, j.key);
    view.needsSealing = j.needsSealing;
    return view;
  }

  close(): Promise<void> {
    return this.sql.close();
  }

  /** Whether the journal holds this set. */
  async has(id: ChangeSetId): Promise<boolean> {
    return (await this.sql.query(`SELECT 1 FROM ${this.T.entries} WHERE id = $1`, [id])).length > 0;
  }

  private async putSealed(q: Query, rows: [string, string, Json][]): Promise<void> {
    for (let i = 0; i < rows.length; i += LIMIT_MAX) {
      const b = rows.slice(i, i + LIMIT_MAX);
      await q.query(
        `INSERT INTO ${this.T.sealed} (item, field, value) SELECT u.i, u.f, u.v::json FROM unnest($1::text[], $2::text[], $3::text[]) AS u(i, f, v)
         ON CONFLICT (item, field) DO UPDATE SET value = excluded.value`,
        [b.map((r) => r[0]), b.map((r) => r[1]), b.map((r) => JSON.stringify(r[2]))],
      );
    }
  }

  /**
   * The sealed form each of these fields holds now, by `id\0field`: what a
   * retraction of it carries. A field missing holds no sealed value.
   */
  async sealedOf(fields: readonly (readonly [string, string])[]): Promise<Map<string, Sealed>> {
    const out = new Map<string, Sealed>();
    for (let i = 0; i < fields.length; i += LIMIT_MAX) {
      const b = fields.slice(i, i + LIMIT_MAX);
      const rows = await this.sql.query<{ item: string; field: string; value: Sealed }>(
        `SELECT s.item, s.field, s.value FROM unnest($1::text[], $2::text[]) AS u(i, f) JOIN ${this.T.sealed} s ON s.item = u.i AND s.field = u.f`,
        [b.map((f) => f[0]), b.map((f) => f[1])],
      );
      for (const r of rows) out.set(`${r.item}\0${r.field}`, r.value);
    }
    return out;
  }

  /** Keeps the sealed form of each field the facts leave, in order: an assertion's, sealed; a retraction empties it. */
  private async keepSealed(q: Query, facts: readonly Fact[]): Promise<void> {
    const end = new Map<string, [string, string, Json | null]>();
    for (const [op, id, field, value] of facts) end.set(`${id}\0${field}`, [id, field, op === "+" && isSealed(value) ? value : null]);
    const drop = [...end.values()].filter((r) => r[2] === null);
    if (drop.length) {
      await q.query(`DELETE FROM ${this.T.sealed} s USING unnest($1::text[], $2::text[]) AS u(i, f) WHERE s.item = u.i AND s.field = u.f`, [drop.map((r) => r[0]), drop.map((r) => r[1])]);
    }
    await this.putSealed(q, [...end.values()].filter((r) => r[2] !== null) as [string, string, Json][]);
  }

  /** The hash a set at `seq` is chained to: the entry before it, else the snapshot before it, else the start. */
  private async headBefore(q: Query, seq: number): Promise<string> {
    const [e] = await q.query<{ hash: string }>(`SELECT hash FROM ${this.T.entries} WHERE seq < $1 ORDER BY seq DESC LIMIT 1`, [seq]);
    if (e) return e.hash;
    const [s] = await q.query<{ head: string }>(`SELECT head FROM ${this.T.snapshots} WHERE last < $1 ORDER BY last DESC LIMIT 1`, [seq]);
    return s?.head ?? START;
  }

  private async insertFacts(q: Query, seq: number, facts: readonly Fact[]): Promise<void> {
    for (let i = 0; i < facts.length; i += LIMIT_MAX) {
      const b = facts.slice(i, i + LIMIT_MAX);
      await q.query(
        `INSERT INTO ${this.T.facts} (seq, n, item, op, field, value) SELECT $1, u.n, u.i, u.o, u.f, u.v::json FROM unnest($2::int[], $3::text[], $4::text[], $5::text[], $6::text[]) AS u(n, i, o, f, v)`,
        [seq, b.map((_, k) => i + k), b.map((f) => f[1]), b.map((f) => f[0]), b.map((f) => f[2]), b.map((f) => JSON.stringify(f[3] ?? null))],
      );
    }
  }

  /**
   * Writes a committed set whole, in one transaction, chained to the set
   * before it and signed. When it undoes another, marks that one undone by
   * it; when the one it undoes was itself an undo, the set that one undid
   * stands again, so its mark is cleared. A set it holds already is left as
   * it is. The graph's commit is its own transaction, before this one
   * (spec/graph.md, the write chain): the journal is written after it.
   */
  async record(c: Committed): Promise<void> {
    await this.sql.tx(async (q) => {
      if ((await q.query(`SELECT 1 FROM ${this.T.entries} WHERE id = $1`, [c.id])).length) return;
      const prev = await this.headBefore(q, c.seq);
      const hash = setHash({ id: c.id, seq: c.seq, committed: c.committed, header: c.header, facts: c.facts, prev });
      const s = this.key.sign(hash);
      await q.query(
        `INSERT INTO ${this.T.entries} (seq, id, item, run, committed, header, prev, hash, sig, signer) VALUES ($1, $2, $2, $3, $4, $5::json, $6, $7, $8, $9)`,
        [c.seq, c.id, c.header.run ?? null, c.committed, JSON.stringify(c.header), prev, hash, s?.sig ?? null, s?.signer ?? null],
      );
      await this.insertFacts(q, c.seq, c.facts);
      const ids = touched(c.facts);
      await q.query(`INSERT INTO ${this.T.touches} (item, seq) SELECT u, $2 FROM unnest($1::text[]) AS u ON CONFLICT DO NOTHING`, [ids, c.seq]);
      if (this.sealed) await this.keepSealed(q, c.facts);
      if (c.header.undoes) {
        const [undone] = await q.query<{ header: Header }>(`SELECT header FROM ${this.T.entries} WHERE id = $1`, [c.header.undoes]);
        await q.query(`UPDATE ${this.T.entries} SET undone_by = $1 WHERE id = $2`, [c.id, c.header.undoes]);
        if (undone?.header.undoes) await q.query(`UPDATE ${this.T.entries} SET undone_by = NULL WHERE id = $1`, [undone.header.undoes]);
      }
    });
  }

  /** Each set's facts, in order, by seq. */
  private async factsOf(seqs: readonly number[], q: Query = this.sql): Promise<Map<number, Fact[]>> {
    const out = new Map<number, Fact[]>();
    if (!seqs.length) return out;
    const rows = await q.query<FactRow>(`SELECT seq, n, item, op, field, value FROM ${this.T.facts} WHERE seq = ANY($1::bigint[]) ORDER BY seq, n`, [seqs]);
    for (const r of rows) {
      const seq = num(r.seq);
      const list = out.get(seq) ?? [];
      list.push([r.op, r.item, r.field, r.value]);
      out.set(seq, list);
    }
    return out;
  }

  private async entriesOf(rows: Row[], q: Query = this.sql): Promise<Entry[]> {
    const facts = await this.factsOf(rows.map((r) => num(r.seq)), q);
    return rows.map((r) => {
      const f = facts.get(num(r.seq)) ?? [];
      const e: Entry = { id: r.id, seq: num(r.seq), committed: r.committed, header: headerNow(r.header), facts: f, inverse: inverse(f) };
      if (r.undone_by) e.undoneBy = r.undone_by;
      return e;
    });
  }

  async get(id: ChangeSetId): Promise<Entry | undefined> {
    const rows = await this.sql.query<Row>(`SELECT * FROM ${this.T.entries} WHERE id = $1`, [id]);
    return rows.length ? (await this.entriesOf(rows))[0] : undefined;
  }

  /** The snapshot a seq was folded into, if any. */
  async foldedInto(seq: number): Promise<number | undefined> {
    const [r] = await this.sql.query<{ n: number }>(`SELECT n FROM ${this.T.snapshots} WHERE first <= $1 AND last >= $1 LIMIT 1`, [seq]);
    return r ? num(r.n) : undefined;
  }

  /** Entries newest first, a page at a time; `item` narrows to those touching one item, else `run` to one run's. */
  async entries(opts: { run?: string; item?: string } = {}, page?: PageRequest): Promise<Page<Entry>> {
    const limit = Math.max(1, Math.min(page?.limit ?? 50, LIMIT_MAX));
    const before = page?.after ? Number(page.after) : Number.MAX_SAFE_INTEGER;
    const E = this.T.entries;
    const rows = opts.item
      ? await this.sql.query<Row>(`SELECT e.* FROM ${this.T.touches} t JOIN ${E} e ON e.seq = t.seq WHERE t.item = $1 AND t.seq < $2 ORDER BY t.seq DESC LIMIT $3`, [opts.item, before, limit + 1])
      : opts.run
        ? await this.sql.query<Row>(`SELECT * FROM ${E} WHERE run = $1 AND seq < $2 ORDER BY seq DESC LIMIT $3`, [opts.run, before, limit + 1])
        : await this.sql.query<Row>(`SELECT * FROM ${E} WHERE seq < $1 ORDER BY seq DESC LIMIT $2`, [before, limit + 1]);
    const items = await this.entriesOf(rows.slice(0, limit));
    return rows.length > limit ? { items, next: String(items.at(-1)!.seq) } : { items };
  }

  /** Snapshots' facts, in order, by snapshot. */
  private async snapFactsOf(ns: readonly number[], q: Query = this.sql): Promise<Map<number, Fact[]>> {
    const out = new Map<number, Fact[]>();
    if (!ns.length) return out;
    const rows = await q.query<{ snap: number; op: "+" | "-"; item: string; field: string; value: Json }>(
      `SELECT snap, op, item, field, value FROM ${this.T.snapshot_facts} WHERE snap = ANY($1::int[]) ORDER BY snap, k`,
      [ns],
    );
    for (const r of rows) {
      const list = out.get(num(r.snap)) ?? [];
      list.push([r.op, r.item, r.field, r.value]);
      out.set(num(r.snap), list);
    }
    return out;
  }

  private async snapsOf(rows: SnapRow[], q: Query = this.sql): Promise<Snapshot[]> {
    const facts = await this.snapFactsOf(rows.map((r) => num(r.n)), q);
    return rows.map((r) => ({ n: num(r.n), ...r.body, facts: facts.get(num(r.n)) ?? [] }));
  }

  async snapshots(page?: PageRequest): Promise<Page<Snapshot>> {
    const limit = Math.max(1, Math.min(page?.limit ?? 50, LIMIT_MAX));
    const before = page?.after ? Number(page.after) : Number.MAX_SAFE_INTEGER;
    const rows = await this.sql.query<SnapRow>(`SELECT * FROM ${this.T.snapshots} WHERE n < $1::bigint ORDER BY n DESC LIMIT $2`, [before, limit + 1]);
    const items = await this.snapsOf(rows.slice(0, limit));
    return rows.length > limit ? { items, next: String(items.at(-1)!.n) } : { items };
  }

  /** Every snapshot, oldest first, a page at a time. */
  private async *allSnaps(q: Query = this.sql): AsyncGenerator<SnapRow & { facts: Fact[] }> {
    for (let after = 0; ; ) {
      const rows = await q.query<SnapRow>(`SELECT * FROM ${this.T.snapshots} WHERE n > $1 ORDER BY n LIMIT 100`, [after]);
      if (!rows.length) return;
      const facts = await this.snapFactsOf(rows.map((r) => num(r.n)), q);
      for (const r of rows) yield { ...r, n: num(r.n), first: num(r.first), last: num(r.last), facts: facts.get(num(r.n)) ?? [] };
      after = num(rows.at(-1)!.n);
    }
  }

  /** Entries with their facts, oldest first, after `after` up to `upTo`, a page at a time. */
  private async *rows(after: number, upTo: number, q: Query = this.sql): AsyncGenerator<Row & { facts: Fact[] }> {
    for (let a = after; ; ) {
      const rows = await q.query<Row>(`SELECT * FROM ${this.T.entries} WHERE seq > $1 AND seq <= $2 ORDER BY seq LIMIT 500`, [a, upTo]);
      if (!rows.length) return;
      const facts = await this.factsOf(rows.map((r) => num(r.seq)), q);
      for (const r of rows) yield { ...r, seq: num(r.seq), facts: facts.get(num(r.seq)) ?? [] };
      a = num(rows.at(-1)!.seq);
    }
  }

  /** Entries oldest first, after `page.after` (a seq), a page at a time. */
  async since(page?: PageRequest): Promise<Page<Entry>> {
    const limit = Math.max(1, Math.min(page?.limit ?? 50, LIMIT_MAX));
    const rows = await this.sql.query<Row>(`SELECT * FROM ${this.T.entries} WHERE seq > $1 ORDER BY seq LIMIT $2`, [page?.after ? Number(page.after) : 0, limit + 1]);
    const items = await this.entriesOf(rows.slice(0, limit));
    return rows.length > limit ? { items, next: String(items.at(-1)!.seq) } : { items };
  }

  /** The last seq the log holds, in an entry or a snapshot; 0 while it is empty. */
  async last(): Promise<number> {
    const [r] = await this.sql.query<{ e: number | null; s: number | null }>(`SELECT (SELECT max(seq) FROM ${this.T.entries}) AS e, (SELECT max(last) FROM ${this.T.snapshots}) AS s`);
    return Math.max(num(r?.e ?? 0), num(r?.s ?? 0));
  }

  /** The latest checkpoint, if one was made. */
  async checkpoint(): Promise<Checkpoint | undefined> {
    const [r] = await this.sql.query<Checkpoint>(`SELECT n, seq, at, items FROM ${this.T.checkpoints} ORDER BY n DESC LIMIT 1`);
    return r ? { n: num(r.n), seq: num(r.seq), at: r.at, items: num(r.items) } : undefined;
  }

  /**
   * A checkpoint is written a page of items at a time, each page in its own
   * transaction (other writes come between), under a draft number that no
   * reader takes for a checkpoint; `endCheckpoint` makes it one, at the seq
   * the items were read at, and `dropCheckpoint` takes a draft away.
   */
  beginCheckpoint(): number {
    return -(Date.now() * 1000 + Math.floor(Math.random() * 1000));
  }

  async addCheckpointItems(draft: number, items: [string, Record<string, Json>][]): Promise<void> {
    await this.sql.tx(async (q) => {
      for (let i = 0; i < items.length; i += LIMIT_MAX) {
        const b = items.slice(i, i + LIMIT_MAX);
        await q.query(`INSERT INTO ${this.T.checkpoint_items} (n, item, fields) SELECT $1, u.i, u.f::json FROM unnest($2::text[], $3::text[]) AS u(i, f)`, [
          draft,
          b.map((x) => x[0]),
          b.map((x) => JSON.stringify(x[1])),
        ]);
      }
    });
  }

  /** The hash of a checkpoint's items, by id: each item's id and fields, canonical, one line each. */
  private async itemsHash(q: Query, n: number): Promise<{ hash: string; count: number }> {
    const h = createHash("sha256");
    let count = 0;
    for (let after = ""; ; ) {
      const rows = await q.query<{ item: string; fields: Record<string, Json> }>(`SELECT item, fields FROM ${this.T.checkpoint_items} WHERE n = $1 AND item > $2 ORDER BY item LIMIT 1000`, [n, after]);
      if (!rows.length) break;
      for (const r of rows) h.update(canonical([r.item, r.fields])).update("\n");
      count += rows.length;
      after = rows.at(-1)!.item;
    }
    return { hash: h.digest("hex"), count };
  }

  async endCheckpoint(draft: number, seq: number): Promise<Checkpoint> {
    return this.sql.tx(async (q) => {
      const at = new Date().toISOString();
      const [{ c }] = (await q.query<{ c: number }>(`SELECT count(*)::int AS c FROM ${this.T.checkpoint_items} WHERE n = $1`, [draft])) as [{ c: number }];
      const [row] = await q.query<{ n: number }>(`INSERT INTO ${this.T.checkpoints} (seq, at, items, hash) VALUES ($1, $2, $3, '') RETURNING n`, [seq, at, c]);
      const n = num(row!.n);
      await q.query(`UPDATE ${this.T.checkpoint_items} SET n = $1 WHERE n = $2`, [n, draft]);
      const cp: Checkpoint = { n, seq, at, items: num(c) };
      await this.signCheckpoint(q, cp);
      // A value sealed fresh for the checkpoint (none was in the log) is the form a later retraction carries.
      if (this.sealed) {
        await q.query(
          `INSERT INTO ${this.T.sealed} (item, field, value)
           SELECT c.item, j.key, j.value FROM ${this.T.checkpoint_items} c, json_each(c.fields) j
           WHERE c.n = $1 AND json_typeof(j.value) = 'object' AND (j.value->>'$k') IS NOT NULL AND (j.value->>'$n') IS NOT NULL AND (j.value->>'$c') IS NOT NULL
           ON CONFLICT (item, field) DO NOTHING`,
          [n],
        );
      }
      return cp;
    });
  }

  private async signCheckpoint(q: Query, cp: Checkpoint): Promise<void> {
    const { hash } = await this.itemsHash(q, cp.n);
    const s = this.key.sign(checkpointHash(cp, hash));
    await q.query(`UPDATE ${this.T.checkpoints} SET hash = $1, sig = $2, signer = $3 WHERE n = $4`, [hash, s?.sig ?? null, s?.signer ?? null, cp.n]);
  }

  async dropCheckpoint(draft: number): Promise<void> {
    await this.sql.query(`DELETE FROM ${this.T.checkpoint_items} WHERE n = $1`, [draft]);
  }

  /** A checkpoint's items, a page at a time, by id. */
  async checkpointItems(n: number, page?: PageRequest): Promise<Page<{ id: string; fields: Record<string, Json> }>> {
    const limit = Math.max(1, Math.min(page?.limit ?? 50, LIMIT_MAX));
    const rows = await this.sql.query<{ item: string; fields: Record<string, Json> }>(`SELECT item, fields FROM ${this.T.checkpoint_items} WHERE n = $1 AND item > $2 ORDER BY item LIMIT $3`, [
      n,
      page?.after ?? "",
      limit + 1,
    ]);
    const items = rows.slice(0, limit).map((r) => ({ id: r.item, fields: r.fields }));
    return rows.length > limit ? { items, next: items.at(-1)!.id } : { items };
  }

  /**
   * Whether the log reaches back: its entries begin at the first change, or
   * a checkpoint holds everything before the entries after it.
   */
  async reachesBack(): Promise<boolean> {
    const begins = await this.begins();
    if (begins === undefined || begins === 1) return true;
    const cp = await this.checkpoint();
    return !!cp && cp.seq + 1 >= begins;
  }

  /** Where the log begins: the first seq it holds, in a snapshot or an entry; undefined while it is empty. */
  async begins(): Promise<number | undefined> {
    const [r] = await this.sql.query<{ s: number | null; e: number | null }>(`SELECT (SELECT min(first) FROM ${this.T.snapshots}) AS s, (SELECT min(seq) FROM ${this.T.entries}) AS e`);
    const s = r?.s ?? null;
    const e = r?.e ?? null;
    return s !== null ? num(s) : e !== null ? num(e) : undefined;
  }

  /**
   * Every item as the log makes it: each snapshot's net facts, then each
   * entry's facts, in order, applied to nothing. A field holds the last
   * value asserted; a retraction empties it; an item with no fields left is
   * gone. Reads the journal's own store, a page at a time.
   */
  replay(): Promise<{ items: Map<string, Record<string, Json>>; sets: number; from?: number }> {
    return this.walk(Number.MAX_SAFE_INTEGER);
  }

  /**
   * Every item as the log makes it up to `upTo` (a seq): the map as that
   * set left it. `each` is called with each set (a snapshot as one, at its
   * first seq) before it is applied. Refused where the log can't say:
   * before it begins or its checkpoint (`history.before`), or inside a
   * fold (`history.compacted`, only the fold's net change is kept).
   */
  async walk(
    upTo: number,
    each?: (set: { seq: number; id?: ChangeSetId; facts: readonly Fact[] }, items: ReadonlyMap<string, Record<string, Json>>) => void,
  ): Promise<{ items: Map<string, Record<string, Json>>; sets: number; from?: number }> {
    const items = new Map<string, Record<string, Json>>();
    /** `net`: a fold's net change, laid over a checkpoint taken inside it (below): a retraction empties the field whatever it holds. */
    const apply = (facts: readonly Fact[], net = false) => {
      for (const [op, id, field, value] of facts) {
        const it = items.get(id) ?? {};
        if (op === "+") it[field] = value;
        else if (net || sameStored(it[field], value)) delete it[field];
        if (Object.keys(it).length) items.set(id, it);
        else items.delete(id);
      }
    };
    let sets = 0;
    const full = upTo === Number.MAX_SAFE_INTEGER;
    // From the start where the entries (and snapshots) reach it; else from the latest checkpoint.
    const cp = (await this.begins()) === 1 ? undefined : await this.checkpoint();
    if (!full && !(await this.reachesBack())) {
      throw new Refused({ code: "history.before", message: "The log doesn't reach back to the map's first change, and no checkpoint covers the start: history.checkpoint keeps one.", by: BY });
    }
    if (cp) {
      if (upTo < cp.seq) {
        throw new Refused({ code: "history.before", message: `The log begins at its checkpoint, c${cp.seq} (${cp.at}): it can't say what the map was before.`, by: BY, detail: { checkpoint: cp.seq } });
      }
      for (let after = ""; ; ) {
        const page = await this.checkpointItems(cp.n, { limit: LIMIT_MAX, after });
        for (const r of page.items) items.set(r.id, r.fields);
        if (!page.next) break;
        after = page.next;
      }
    }
    // Snapshots: all of them from the start; after a checkpoint, the folds that end after it. A fold the
    // checkpoint falls inside is laid over it as the map at the fold's end: each field the fold changed takes
    // its last value, or is emptied; the fields it didn't change are as the checkpoint holds them.
    for await (const snap of this.allSnaps()) {
      if (cp && snap.last <= cp.seq) continue;
      if (snap.first > upTo) break;
      if (snap.last > upTo) {
        throw new Refused({ code: "history.compacted", message: `c${upTo} is inside a fold (c${snap.first}–c${snap.last}): only its net change is kept.`, by: BY, detail: { first: snap.first, last: snap.last } });
      }
      const across = !!cp && snap.first <= cp.seq;
      each?.({ seq: snap.first, facts: snap.facts }, items);
      apply(snap.facts, across);
      sets += across ? snap.last - cp!.seq : snap.body.count;
    }
    for await (const r of this.rows(cp?.seq ?? 0, upTo)) {
      each?.({ seq: r.seq, id: r.id, facts: r.facts }, items);
      apply(r.facts);
      sets++;
    }
    return { items, sets, ...(cp ? { from: cp.seq } : {}) };
  }

  /**
   * The last seq committed at or before `time` (an ISO instant): the map as
   * it was then. 0 when nothing was yet. Refused (`history.compacted`) when
   * the time falls inside a fold, whose sets are no longer told apart.
   */
  async seqAt(time: string): Promise<number> {
    const [r] = await this.sql.query<{ seq: number | null }>(`SELECT max(seq) AS seq FROM ${this.T.entries} WHERE committed <= $1`, [time]);
    let s = 0;
    for await (const snap of this.allSnaps()) {
      if (snap.body.from <= time && time < snap.body.to) {
        throw new Refused({ code: "history.compacted", message: `${time} is inside a fold (${snap.body.from} to ${snap.body.to}): only its net change is kept.`, by: BY, detail: { first: snap.first, last: snap.last } });
      }
      if (snap.body.to <= time) s = Math.max(s, snap.last);
    }
    return Math.max(num(r?.seq ?? 0), s);
  }

  /** When the set at or last before `seq` was committed; undefined before the first. */
  async timeOf(seq: number): Promise<string | undefined> {
    const [e] = await this.sql.query<{ committed: string }>(`SELECT committed FROM ${this.T.entries} WHERE seq <= $1 ORDER BY seq DESC LIMIT 1`, [seq]);
    if (e) return e.committed;
    let t: string | undefined;
    for await (const snap of this.allSnaps()) if (snap.last <= seq) t = snap.body.to;
    return t;
  }

  /**
   * What changed from the map at `from` to the map at `to` (seqs, from ≤
   * to), item by item: each item a set in between touched whose fields
   * differ at the two points, by id. `changes` are the sets that touched
   * it in between (at most 10; a fold counts by its first seq).
   */
  async diff(from: number, to: number): Promise<{ sets: number; items: Difference[] }> {
    const { sets, items } = await this.between(from, to);
    const out: Difference[] = [];
    for (const it of items) {
      const d = difference(it.id, it.before, it.after);
      if (d) out.push({ ...d, changes: it.changes });
    }
    return { sets, items: out };
  }

  /**
   * Each item a set between `from` and `to` touched, by id, whole at both
   * points as the log holds it (sealed values sealed), with the sets that
   * touched it: what `diff` compares, and what a sealed journal's reader
   * opens first.
   */
  async between(from: number, to: number): Promise<{ sets: number; items: { id: string; before?: Record<string, Json>; after?: Record<string, Json>; changes: string[] }[] }> {
    const before = new Map<string, Record<string, Json> | undefined>();
    const by = new Map<string, string[]>();
    let sets = 0;
    // Reaching `from` first refuses where the log can't say what it was.
    if (from < to) await this.walk(from);
    const { items } = await this.walk(to, (set, now) => {
      if (set.seq <= from) return;
      sets++;
      for (const id of touched(set.facts)) {
        if (!before.has(id)) before.set(id, now.has(id) ? { ...now.get(id)! } : undefined);
        const list = by.get(id) ?? [];
        if (list.length < 10) list.push(set.id ?? `c${set.seq}`);
        by.set(id, list);
      }
    });
    const out = [...before.keys()].sort().map((id) => {
      const b = before.get(id);
      const a = items.get(id);
      return { id, ...(b ? { before: b } : {}), ...(a ? { after: a } : {}), changes: by.get(id) ?? [] };
    });
    return { sets, items: out };
  }

  /**
   * A forget about to be committed: the sets the person chose to go with
   * the item. Kept until the forget is finished, so a crash between its
   * commit and its keys finishes it on the next start with the same sets.
   */
  async forgetting(item: string, sets: readonly string[]): Promise<void> {
    await this.sql.query(`INSERT INTO ${this.T.forgetting} (item, sets, at) VALUES ($1, $2::json, $3) ON CONFLICT (item) DO UPDATE SET sets = excluded.sets, at = excluded.at`, [
      item,
      JSON.stringify(sets),
      new Date().toISOString(),
    ]);
  }

  /** The forgets begun and not yet finished, by item, with their sets. */
  async pendingForgets(): Promise<{ item: string; sets: string[] }[]> {
    return this.sql.query<{ item: string; sets: string[] }>(`SELECT item, sets FROM ${this.T.forgetting} ORDER BY at LIMIT $1`, [LIMIT_MAX]);
  }

  /** A forget finished, or one whose set was never committed. */
  async forgotDone(item: string): Promise<void> {
    await this.sql.query(`DELETE FROM ${this.T.forgetting} WHERE item = $1`, [item]);
  }

  /** The forget sets the log holds (made by `history.forget`), oldest first, a page at a time: the item each forgets. */
  async forgetSets(action: string, page?: PageRequest): Promise<Page<{ id: ChangeSetId; seq: number; items: string[] }>> {
    const limit = Math.max(1, Math.min(page?.limit ?? LIMIT_MAX, LIMIT_MAX));
    const rows = await this.sql.query<{ seq: number; id: string }>(`SELECT seq, id FROM ${this.T.entries} WHERE seq > $1 AND header->>'action' = $2 ORDER BY seq LIMIT $3`, [
      Number(page?.after ?? 0) || 0,
      action,
      limit + 1,
    ]);
    const facts = await this.factsOf(rows.slice(0, limit).map((r) => num(r.seq)));
    const items = rows.slice(0, limit).map((r) => ({
      id: r.id,
      seq: num(r.seq),
      items: (facts.get(num(r.seq)) ?? []).filter(([op, , field, value]) => op === "+" && field === "forgotten" && value === true).map(([, id]) => id),
    }));
    return rows.length > limit ? { items, next: String(items.at(-1)!.seq) } : { items };
  }

  /** Which of these ids' values the journal has digested already. */
  async digestedOf(ids: readonly string[]): Promise<Set<string>> {
    const out = new Set<string>();
    for (let i = 0; i < ids.length; i += LIMIT_MAX) {
      for (const r of await this.sql.query<{ item: string }>(`SELECT item FROM ${this.T.digested} WHERE item = ANY($1::text[])`, [ids.slice(i, i + LIMIT_MAX)])) out.add(r.item);
    }
    return out;
  }

  /**
   * Every value sealed under these ids' keys becomes its digest, in one
   * transaction: each fact on one of them, and the header's `reason` and
   * `authority.basis` where the set is one of them; each checkpoint's and
   * snapshot's values on them; and their sealed forms in the index. `ids`
   * are items, links and change sets whose keys are forgotten. Returns, for
   * each entry it changed, what the graph's kept copy of that set must lose
   * (`graph.forget`). The chain still holds (chain.ts: a sealed value and
   * its digest hash alike). The tables are vacuumed after, so no old row
   * version keeps what was overwritten.
   */
  async digest(ids: readonly string[]): Promise<ForgetInSet[]> {
    const gone = [...new Set(ids)];
    const T = this.T;
    const out = await this.sql.tx(async (q) => {
      const bySeq = new Map<number, ForgetInSet>();
      const change = (seq: number, set: string) => {
        let c = bySeq.get(seq);
        if (!c) bySeq.set(seq, (c = { set }));
        return c;
      };
      const setIds = new Map<number, string>();
      // Facts on them, a page at a time.
      for (let after: [number, number] = [0, -1]; ; ) {
        const rows = await q.query<FactRow>(`SELECT seq, n, value FROM ${T.facts} WHERE item = ANY($1::text[]) AND (seq, n) > ($2, $3) ORDER BY seq, n LIMIT 1000`, [gone, after[0], after[1]]);
        if (!rows.length) break;
        const need = [...new Set(rows.map((r) => num(r.seq)))].filter((s) => !setIds.has(s));
        if (need.length) for (const r of await q.query<{ seq: number; id: string }>(`SELECT seq, id FROM ${T.entries} WHERE seq = ANY($1::bigint[])`, [need])) setIds.set(num(r.seq), r.id);
        for (const r of rows) {
          if (!isSealed(r.value)) continue;
          const d = digestOf(r.value);
          await q.query(`UPDATE ${T.facts} SET value = $1::json WHERE seq = $2 AND n = $3`, [JSON.stringify(d), r.seq, r.n]);
          const c = change(num(r.seq), setIds.get(num(r.seq))!);
          (c.facts ??= []).push([num(r.n), d]);
        }
        after = [num(rows.at(-1)!.seq), num(rows.at(-1)!.n)];
      }
      // Headers of the sets among them: their reason and basis.
      for (const r of await q.query<{ seq: number; id: string; header: Header }>(`SELECT seq, id, header FROM ${T.entries} WHERE id = ANY($1::text[])`, [gone])) {
        const header = r.header;
        const c = change(num(r.seq), r.id);
        if (isSealed(header.reason)) {
          c.reason = digestOf(header.reason);
          header.reason = c.reason as unknown as string;
        }
        if (isSealed(header.authority?.basis)) {
          c.basis = digestOf(header.authority.basis);
          header.authority = { ...header.authority, basis: c.basis as unknown as string };
        }
        if (c.reason || c.basis) await q.query(`UPDATE ${T.entries} SET header = $1::json WHERE seq = $2`, [JSON.stringify(header), r.seq]);
      }
      const dig = (v: Json): Json => (isSealed(v) ? (digestOf(v) as unknown as Json) : v);
      for (const r of await q.query<{ n: number; item: string; fields: Record<string, Json> }>(`SELECT n, item, fields FROM ${T.checkpoint_items} WHERE item = ANY($1::text[])`, [gone])) {
        const fields = Object.fromEntries(Object.entries(r.fields).map(([k, v]) => [k, dig(v)]));
        if (!same(fields, r.fields)) await q.query(`UPDATE ${T.checkpoint_items} SET fields = $1::json WHERE n = $2 AND item = $3`, [JSON.stringify(fields), r.n, r.item]);
      }
      for (const r of await q.query<{ snap: number; k: number; value: Json }>(`SELECT snap, k, value FROM ${T.snapshot_facts} WHERE item = ANY($1::text[])`, [gone])) {
        if (isSealed(r.value)) await q.query(`UPDATE ${T.snapshot_facts} SET value = $1::json WHERE snap = $2 AND k = $3`, [JSON.stringify(dig(r.value)), r.snap, r.k]);
      }
      await q.query(`DELETE FROM ${T.sealed} WHERE item = ANY($1::text[])`, [gone]);
      await q.query(`INSERT INTO ${T.digested} (item, at) SELECT u, $2 FROM unnest($1::text[]) AS u ON CONFLICT (item) DO NOTHING`, [gone, new Date().toISOString()]);
      return [...bySeq.entries()].sort((a, b) => a[0] - b[0]).map(([, c]) => c).filter((c) => c.facts || c.reason || c.basis);
    });
    // No old row version keeps a value in clear or sealed under a destroyed key.
    for (const t of [T.facts, T.entries, T.checkpoint_items, T.snapshot_facts, T.sealed]) await this.sql.exec(`VACUUM ${t}`);
    return out;
  }

  async size(): Promise<number> {
    const [r] = await this.sql.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${this.T.entries}`);
    return num(r?.n ?? 0);
  }

  /**
   * Once more than `keep + fold` entries are kept, folds the oldest `fold`
   * into one snapshot and drops them. Returns the snapshot, if it made one.
   * A fold never crosses the checkpoint: the entries up to it fold apart from
   * those after, so a log that begins at the checkpoint replays the folds
   * after it exactly (a net change can't say what a field held before it).
   * The snapshot takes the folded sets' place in the chain, and is signed;
   * sets whose chain doesn't hold are not folded (folding would hide it).
   */
  async compact(keep: number, fold: number): Promise<Snapshot | undefined> {
    if ((await this.size()) <= keep + fold) return undefined;
    const T = this.T;
    return this.sql.tx(async (q) => {
      const [c] = await q.query<{ n: number; s: number; at: string; items: number }>(`SELECT n, seq AS s, at, items FROM ${T.checkpoints} ORDER BY n DESC LIMIT 1`);
      const cpSeq = c ? num(c.s) : undefined;
      let old = await q.query<Row>(`SELECT * FROM ${T.entries} ORDER BY seq LIMIT $1`, [fold]);
      if (cpSeq !== undefined && num(old[0]!.seq) <= cpSeq) old = old.filter((e) => num(e.seq) <= cpSeq);
      const facts = await this.factsOf(old.map((r) => num(r.seq)), q);
      // The folded sets' chain, checked: each its stored hash, each chained to the one before.
      let running = old[0]!.prev;
      for (const r of old) {
        const h = setHash({ id: r.id, seq: num(r.seq), committed: r.committed, header: r.header, facts: facts.get(num(r.seq)) ?? [], prev: r.prev });
        if (r.prev !== running || h !== r.hash) throw new Error(`history: c${r.seq} doesn't hold its place in the chain, so the oldest sets were not folded; history.verify names where it breaks`);
        running = h;
      }
      const entries = await this.entriesOf(old, q);
      const uniq = (xs: string[]) => [...new Set(xs)].sort();
      const body: Omit<Snapshot, "n" | "facts"> = {
        first: entries[0]!.seq,
        last: entries.at(-1)!.seq,
        from: entries[0]!.committed,
        to: entries.at(-1)!.committed,
        count: entries.length,
        actors: uniq(entries.map((e) => e.header.actor.id)),
        plugins: uniq(entries.map((e) => e.header.plugin.id)),
        actions: uniq(entries.map((e) => e.header.action)),
      };
      const net = netFacts(entries.map((e) => e.facts));
      const prev = old[0]!.prev;
      const head = running;
      const s = this.key.sign(snapHash({ ...body, facts: net }, prev, head));
      const [row] = await q.query<{ n: number }>(`INSERT INTO ${T.snapshots} (first, last, body, prev, head, sig, signer) VALUES ($1, $2, $3::json, $4, $5, $6, $7) RETURNING n`, [
        body.first,
        body.last,
        JSON.stringify(body),
        prev,
        head,
        s?.sig ?? null,
        s?.signer ?? null,
      ]);
      const n = num(row!.n);
      for (let i = 0; i < net.length; i += LIMIT_MAX) {
        const b = net.slice(i, i + LIMIT_MAX);
        await q.query(
          `INSERT INTO ${T.snapshot_facts} (snap, k, item, op, field, value) SELECT $1, u.k, u.i, u.o, u.f, u.v::json FROM unnest($2::int[], $3::text[], $4::text[], $5::text[], $6::text[]) AS u(k, i, o, f, v)`,
          [n, b.map((_, k) => i + k), b.map((f) => f[1]), b.map((f) => f[0]), b.map((f) => f[2]), b.map((f) => JSON.stringify(f[3] ?? null))],
        );
      }
      await q.query(`DELETE FROM ${T.facts} WHERE seq <= $1`, [body.last]);
      await q.query(`DELETE FROM ${T.entries} WHERE seq <= $1`, [body.last]);
      await q.query(`DELETE FROM ${T.touches} WHERE seq <= $1`, [body.last]);
      return { n, ...body, facts: net };
    });
  }

  /**
   * Checks the chain: every snapshot and set in order, each chained to the
   * one before (the first to the start), its hash as its content makes it,
   * its signature good by a key this map trusts; once one is signed, every
   * later one is; each `undone_by` mark as the sets' `undoes` make it; and
   * each checkpoint's items as signed. Names the first place it doesn't hold.
   */
  async verifyChain(): Promise<ChainReport> {
    let checked = 0;
    let signed = 0;
    let unsigned = 0;
    let broken: ChainBreak | undefined;
    const fail = (b: ChainBreak) => {
      if (!broken || b.seq < broken.seq) broken = b;
    };
    let running = START;
    let anySigned = false;
    let before = "the start of the log";
    const signature = (hash: string, s: { sig: string | null; signer: string | null }, at: string, seq: number): boolean => {
      if (!s.sig || !s.signer) {
        if (anySigned) {
          fail({ at, seq, why: `it isn't signed, though the sets before it are: put in outside the journal, or its signature taken off` });
          return false;
        }
        unsigned++;
        return true;
      }
      const r = this.key.check(hash, s as Signed);
      if (r === "unknown") {
        fail({ at, seq, why: `it is signed by a key this map doesn't trust (${s.signer})` });
        return false;
      }
      if (r === "bad") {
        fail({ at, seq, why: `its signature doesn't hold: it was changed after it was signed` });
        return false;
      }
      anySigned = true;
      signed++;
      return true;
    };
    for await (const s of this.allSnaps()) {
      checked++;
      const at = `snapshot ${s.n} (c${s.first}–c${s.last})`;
      if (s.prev !== running) fail({ at, seq: s.first, why: `it isn't chained to ${before}: a set or snapshot before it was changed, removed or put in outside the journal` });
      signature(snapHash({ ...s.body, facts: s.facts }, s.prev, s.head), s, at, s.first);
      running = s.head;
      before = at;
      if (broken) break;
    }
    const undoes = new Map<string, string | null>();
    const marks = new Map<string, { seq: number; by: string | null }>();
    /** Each undo the log holds, by id: the set it undid. */
    const undid = new Map<string, string>();
    if (!broken) {
      for await (const r of this.rows(0, Number.MAX_SAFE_INTEGER)) {
        checked++;
        const at = r.id;
        const h = setHash({ id: r.id, seq: r.seq, committed: r.committed, header: r.header, facts: r.facts, prev: r.prev });
        if (r.prev !== running) fail({ at, seq: r.seq, why: `it isn't chained to ${before}: that was changed, removed or put in outside the journal` });
        else if (signature(h, r, at, r.seq) && h !== r.hash) fail({ at, seq: r.seq, why: `its content isn't what its hash says: changed outside the journal` });
        if (broken) break;
        running = h;
        before = at;
        marks.set(r.id, { seq: r.seq, by: r.undone_by });
        if (r.header.undoes) {
          undoes.set(r.header.undoes, r.id);
          undid.set(r.id, r.header.undoes);
          // Undoing an undo: the set that one undid stands again.
          const again = undid.get(r.header.undoes);
          if (again) undoes.set(again, null);
        }
      }
    }
    if (!broken) {
      for (const [id, m] of marks) {
        const want = undoes.get(id) ?? null;
        if ((m.by ?? null) !== want) {
          fail({ at: id, seq: m.seq, why: want ? `it is undone by ${want}, but isn't marked so` : `it is marked undone by ${m.by}, which no set in the log says` });
          break;
        }
      }
    }
    // Checkpoints: their items as signed.
    for (let after = 0; ; ) {
      const cps = await this.sql.query<Checkpoint & { hash: string; sig: string | null; signer: string | null }>(`SELECT * FROM ${this.T.checkpoints} WHERE n > $1 ORDER BY n LIMIT 100`, [after]);
      if (!cps.length) break;
      for (const c of cps) {
        checked++;
        const cp: Checkpoint = { n: num(c.n), seq: num(c.seq), at: c.at, items: num(c.items) };
        const at = `checkpoint ${cp.n} (c${cp.seq})`;
        const { hash, count } = await this.itemsHash(this.sql, cp.n);
        if (hash !== c.hash || count !== cp.items) fail({ at, seq: cp.seq, why: `its items aren't the ones it was made with: changed outside the journal` });
        else signature(checkpointHash(cp, hash), c, at, cp.seq);
      }
      after = num(cps.at(-1)!.n);
    }
    return { holds: !broken, checked, signed, unsigned, ...(broken ? { broken } : {}) };
  }

  /**
   * Chains and signs the whole log again, in order, inside `q`: after the
   * log was rewritten whole on purpose (sealed in place, upgrade.ts), with
   * the chain checked first by its caller.
   */
  async rechain(q: Query): Promise<void> {
    let running = START;
    for await (const s of this.allSnaps(q)) {
      // A snapshot's head stands for the sets it folded: carried over, shifted by nothing it can check.
      const sig = this.key.sign(snapHash({ ...s.body, facts: s.facts }, running, s.head));
      await q.query(`UPDATE ${this.T.snapshots} SET prev = $1, sig = $2, signer = $3 WHERE n = $4`, [running, sig?.sig ?? null, sig?.signer ?? null, s.n]);
      running = s.head;
    }
    for await (const r of this.rows(0, Number.MAX_SAFE_INTEGER, q)) {
      const h = setHash({ id: r.id, seq: r.seq, committed: r.committed, header: r.header, facts: r.facts, prev: running });
      const sig = this.key.sign(h);
      await q.query(`UPDATE ${this.T.entries} SET prev = $1, hash = $2, sig = $3, signer = $4 WHERE seq = $5`, [running, h, sig?.sig ?? null, sig?.signer ?? null, r.seq]);
      running = h;
    }
    for (const c of await q.query<Checkpoint>(`SELECT n, seq, at, items FROM ${this.T.checkpoints} ORDER BY n`)) {
      await this.signCheckpoint(q, { n: num(c.n), seq: num(c.seq), at: c.at, items: num(c.items) });
    }
  }

  /** The table names, for upgrade.ts and tests that reach the rows. */
  get tables(): Readonly<Journal["T"]> {
    return this.T;
  }
}

