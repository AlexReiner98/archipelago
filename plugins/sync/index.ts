/**
 * The sync plugin: one map's side of syncing with another (README). It
 * knows this map's id, how far each other map has had this one's change
 * sets (a cursor per peer), and makes a plan's writes true here as one
 * change set (`sync.apply`). The merge is merge.ts; the run between two
 * maps is run.ts, which `npm run map -- sync` drives.
 *
 * Injects `graph.read` and `action.register`. Node only.
 */
import { randomUUID } from "node:crypto";
import { map, migrate, type Sql, type Where } from "../../runtime/store.ts";
import type { ActionContext, ActionRegister } from "../../spec/action.ts";
import type { Id, Json } from "../../spec/common.ts";
import { Refused } from "../../spec/common.ts";
import type { GraphRead } from "../../spec/graph.ts";
import { LIMIT_MAX } from "../../spec/graph.ts";
import type { Context, Plugin } from "../../runtime/core.ts";
import { factsFor, idsOf, type Fields, type Write } from "./merge.ts";

export interface SyncConfig {
  /** Where the map's database is (runtime/store.ts): `{ dir }` or `{ url }`. This map's id and its peers' cursors are kept in its schema `sync`. None: in memory. */
  store?: Where | Sql;
  /** This map's name, said to its peers. Absent, a peer names it by where it reached it. */
  name?: string;
}

/** A map synced with this one: how far it has had this map's sets, and the last run's report. */
export interface Peer {
  id: string;
  name: string;
  /** This map's cursor up to which its sets have gone to the peer. */
  cursor?: string;
  /** When they last synced. */
  synced?: string;
  /** What the last run did, as run.ts reports it. */
  report?: Json;
}

/** The actor a sync writes as on this map, for the sets that came from `peer`. */
export const actorOf = (peer: string) => ({ id: `agent:sync/${peer}`, kind: "agent" as const });

/** The store's layout, a step at a time (runtime/store.ts `migrate`). Only ever added to. */
export const MIGRATIONS = [
  `CREATE TABLE {t:meta} (key text PRIMARY KEY, value text NOT NULL);
   CREATE TABLE {t:peers} (id text PRIMARY KEY, item text, name text NOT NULL, cursor text, synced text, report json);
   CREATE TABLE {t:pairs} (peer text NOT NULL, mine text NOT NULL, item text, theirs text NOT NULL, PRIMARY KEY (peer, mine));
   CREATE TABLE {t:merged} (id text PRIMARY KEY, item text, keep text NOT NULL);`,
];

/**
 * This map's side of syncing, in the schema `sync` of the map's database
 * (runtime/store.ts). `item` on each row is the map item it is about, for
 * row-level security: a pair's own id, an item merged away; a peer is about
 * no item (null).
 */
export class SyncStore {
  readonly sql: Sql;
  readonly id: string;
  private readonly T: { meta: string; peers: string; pairs: string; merged: string };

  private constructor(sql: Sql, id: string) {
    this.sql = sql;
    this.id = id;
    this.T = { meta: sql.t("meta"), peers: sql.t("peers"), pairs: sql.t("pairs"), merged: sql.t("merged") };
  }

  /** Opens the store in the map's database at `where` (none: a fresh map in memory), or in a store already open. */
  static async open(where: Where | Sql = {}): Promise<SyncStore> {
    const sql = "tx" in where ? where : await map(where)("sync");
    await migrate(sql, MIGRATIONS);
    const meta = sql.t("meta");
    // Two servers opening one map at once: the first id written is the map's.
    await sql.query(`INSERT INTO ${meta} (key, value) VALUES ('id', $1) ON CONFLICT (key) DO NOTHING`, [randomUUID()]);
    const [row] = await sql.query<{ value: string }>(`SELECT value FROM ${meta} WHERE key = 'id'`);
    return new SyncStore(sql, row!.value);
  }

  async peers(): Promise<Peer[]> {
    const rows = await this.sql.query<{ id: string; name: string; cursor: string | null; synced: string | null; report: Json | null }>(
      `SELECT id, name, cursor, synced, report FROM ${this.T.peers} ORDER BY synced DESC NULLS LAST, id LIMIT ${LIMIT_MAX}`,
    );
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      ...(r.cursor ? { cursor: r.cursor } : {}),
      ...(r.synced ? { synced: r.synced } : {}),
      ...(r.report !== null ? { report: r.report } : {}),
    }));
  }

  async mark(p: Peer): Promise<void> {
    await this.sql.query(
      `INSERT INTO ${this.T.peers} (id, name, cursor, synced, report) VALUES ($1, $2, $3, $4, $5::json)
       ON CONFLICT (id) DO UPDATE SET name = excluded.name, cursor = excluded.cursor, synced = excluded.synced, report = excluded.report`,
      [p.id, p.name, p.cursor ?? null, p.synced ?? null, p.report === undefined ? null : JSON.stringify(p.report)],
    );
  }

  /** Ids paired with a peer's, a page at a time, by this map's id. */
  async pairs(peer: string, after: string | undefined, limit: number): Promise<{ items: [string, string][]; next?: string }> {
    const rows = await this.sql.query<{ mine: string; theirs: string }>(
      `SELECT mine, theirs FROM ${this.T.pairs} WHERE peer = $1 AND mine COLLATE "C" > $2 ORDER BY mine COLLATE "C" LIMIT $3`,
      [peer, after ?? "", limit + 1],
    );
    const items = rows.slice(0, limit).map((r) => [r.mine, r.theirs] as [string, string]);
    return rows.length > limit ? { items, next: items.at(-1)![0] } : { items };
  }

  async pair(peer: string, pairs: [string, string][]): Promise<void> {
    await this.sql.tx(async (q) => {
      for (const [mine, theirs] of pairs)
        await q.query(
          `INSERT INTO ${this.T.pairs} (peer, mine, item, theirs) VALUES ($1, $2, $2, $3) ON CONFLICT (peer, mine) DO UPDATE SET theirs = excluded.theirs`,
          [peer, mine, theirs],
        );
    });
  }

  /** Items merged away on this map (items.merge), each with where it went: a page at a time, by id. */
  async merged(after: string | undefined, limit: number): Promise<{ items: [string, string][]; next?: string }> {
    const rows = await this.sql.query<{ id: string; keep: string }>(
      `SELECT id, keep FROM ${this.T.merged} WHERE id COLLATE "C" > $1 ORDER BY id COLLATE "C" LIMIT $2`,
      [after ?? "", limit + 1],
    );
    const items = rows.slice(0, limit).map((r) => [r.id, r.keep] as [string, string]);
    return rows.length > limit ? { items, next: items.at(-1)![0] } : { items };
  }

  async merge(merged: [string, string][], unmerged: string[] = []): Promise<void> {
    await this.sql.tx(async (q) => {
      // A known keep is never overwritten by an unknown one.
      for (const [id, keep] of merged)
        await q.query(
          `INSERT INTO ${this.T.merged} (id, item, keep) VALUES ($1, $1, $2) ON CONFLICT (id) DO UPDATE SET keep = excluded.keep WHERE excluded.keep <> ''`,
          [id, keep],
        );
      if (unmerged.length) await q.query(`DELETE FROM ${this.T.merged} WHERE id = ANY($1)`, [unmerged]);
    });
  }

  close(): Promise<void> {
    return this.sql.close();
  }
}

const by = { plugin: "sync" };
const isWrite = (w: unknown): w is Write =>
  !!w && typeof w === "object" && typeof (w as Write).id === "string" && !!(w as Write).id &&
  ((typeof (w as { field?: unknown }).field === "string" && !!(w as { field: string }).field) ||
    (w as { remove?: unknown }).remove === true ||
    (!!(w as { whole?: unknown }).whole && typeof (w as { whole?: unknown }).whole === "object"));

const sync: Plugin<SyncConfig> = {
  id: "sync",
  about: "Keeps this map and another in step, both ways.",
  category: "data",
  inject: ["graph.read", "action.register"],
  async apply(ctx: Context, config: SyncConfig = {}) {
    // A SQLite file must fail, not run as a new map with a new id in memory.
    if ("db" in config) throw new Error("sync: config.db was the SQLite file; the map's database is config.store now ({ dir } or { url }). Move a map with npm run vault -- migrate.");
    if (config.store && "dir" in config.store && config.store.dir) {
      const { mkdir } = await import("node:fs/promises");
      await mkdir(config.store.dir, { recursive: true });
    }
    const store = await SyncStore.open(config.store ?? {});
    ctx.effect(() => () => void store.close());
    const graph = ctx.get<GraphRead>("graph.read");
    const register = ctx.get<ActionRegister>("action.register");
    const name = config.name;

    register.register({
      name: "sync.status",
      title: "This map's sync id and the maps it syncs with",
      doc: "This map's id and name, and each peer: how far it has had this map's change sets, when they last synced, and what that run did. Writes nothing.",
      input: { type: "object", properties: {} },
      async run() {
        return { id: store.id, ...(name ? { name } : {}), peers: await store.peers() } as unknown as Json;
      },
    });

    register.register({
      name: "sync.mark",
      title: "Record a sync run with a peer",
      doc: "Keeps how far a peer has had this map's change sets (`cursor`, from graph.read.since), and the run's report. Writes nothing to the map.",
      input: {
        type: "object",
        properties: {
          peer: { type: "string" },
          name: { type: "string" },
          cursor: { type: "string" },
          report: {},
          pairs: { type: "array", description: `[mine, theirs]: an item made on each map with its own id; at most ${LIMIT_MAX} a call` },
          merged: { type: "array", description: `[dropped, kept]: an item merged away on this map (items.merge) and where it went, "" where unknown; at most ${LIMIT_MAX} a call` },
          unmerged: { type: "array", description: "Ids merged away here that are back (the merge undone): merged no more" },
          only: { type: "boolean", description: "Keep the pairs (and merges) only: the cursor and report stay as they are" },
        },
        required: ["peer", "name"],
      },
      async run(input: { peer: string; name: string; cursor?: string; report?: Json; pairs?: Json[]; merged?: Json[]; unmerged?: Json[]; only?: boolean }) {
        if (!input.peer || input.peer === store.id) throw new Refused({ code: "sync.peer", message: "Name another map's sync id as the peer.", by });
        const pairs = (input.pairs ?? []).filter((p): p is [string, string] => Array.isArray(p) && p.length === 2 && typeof p[0] === "string" && typeof p[1] === "string");
        if (pairs.length > LIMIT_MAX) throw new Refused({ code: "sync.too_many", message: `At most ${LIMIT_MAX} pairs a call.`, by });
        if (pairs.length) await store.pair(input.peer, pairs);
        const merged = (input.merged ?? []).filter((p): p is [string, string] => Array.isArray(p) && p.length === 2 && typeof p[0] === "string" && !!p[0] && typeof p[1] === "string" && p[0] !== p[1]);
        if (merged.length > LIMIT_MAX) throw new Refused({ code: "sync.too_many", message: `At most ${LIMIT_MAX} merges a call.`, by });
        const unmerged = (input.unmerged ?? []).filter((x): x is string => typeof x === "string");
        if (unmerged.length > LIMIT_MAX) throw new Refused({ code: "sync.too_many", message: `At most ${LIMIT_MAX} ids a call.`, by });
        if (merged.length || unmerged.length) await store.merge(merged, unmerged);
        if (input.only) return { ok: true, pairs: pairs.length };
        await store.mark({ id: input.peer, name: input.name, ...(input.cursor ? { cursor: input.cursor } : {}), synced: new Date().toISOString(), ...(input.report !== undefined ? { report: input.report } : {}) });
        return { ok: true, pairs: pairs.length };
      },
    });

    register.register({
      name: "sync.pairs",
      title: "Ids paired with a peer's",
      doc: "Items made on this map and a peer each with its own id, paired as one: [this map's id, the peer's]. A page at a time. Writes nothing.",
      input: { type: "object", properties: { peer: { type: "string" }, after: { type: "string" }, limit: { type: "number" } }, required: ["peer"] },
      async run(input: { peer: string; after?: string; limit?: number }) {
        return (await store.pairs(input.peer, input.after, Math.max(1, Math.min(input.limit ?? LIMIT_MAX, LIMIT_MAX)))) as unknown as Json;
      },
    });

    register.register({
      name: "sync.merged",
      title: "Items merged away on this map",
      doc: "Each item an items.merge took away here, and the item it went into (\"\" where the merge didn't say): a peer's later change to it lands there. A page at a time. Writes nothing.",
      input: { type: "object", properties: { after: { type: "string" }, limit: { type: "number" } } },
      async run(input: { after?: string; limit?: number }) {
        return (await store.merged(input.after, Math.max(1, Math.min(input.limit ?? LIMIT_MAX, LIMIT_MAX)))) as unknown as Json;
      },
    });

    register.register({
      name: "sync.apply",
      title: "Make another map's change true here",
      doc: "Writes, as one change set, what makes `writes` true on this map: each field set or unset, an item brought back whole, or taken away. A field already so writes nothing. Made by `npm run map -- sync`, as agent:sync/<the other map's id>.",
      input: {
        type: "object",
        properties: { writes: { type: "array", description: "{ id, field, value? } | { id, whole: fields } | { id, remove: true }" } },
        required: ["writes"],
      },
      async run(input: { writes: Json[] }, call: ActionContext) {
        const writes = Array.isArray(input.writes) ? input.writes : [];
        const bad = writes.findIndex((w) => !isWrite(w));
        if (bad >= 0) throw new Refused({ code: "sync.writes", message: `Write ${bad + 1} is not { id, field, value? }, { id, whole }, or { id, remove: true }.`, by });
        const ids = idsOf(writes as Write[]);
        const now = new Map<Id, Fields | null>();
        for (let i = 0; i < ids.length; i += LIMIT_MAX) {
          const batch = ids.slice(i, i + LIMIT_MAX);
          const items = await graph.get(batch);
          batch.forEach((id, k) => {
            const it = items[k];
            now.set(id, it ? { type: it.type, ...it.fields } : null);
          });
        }
        const facts = factsFor(writes as Write[], now);
        if (facts.length) call.write(facts);
        return { facts: facts.length };
      },
    });
  },
};

export default sync;
