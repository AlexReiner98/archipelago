/**
 * The graph plugin: items and links in the map's Postgres database
 * (store.ts, runtime/store.ts), and the
 * write chain. Provides graph.read, graph.all (edition 12), graph.watch, graph.stage,
 * graph.commit and graph.forget (edition 15, to history alone) (spec/graph.md).
 *
 * The tables are the log's projection (the log is the truth, history's
 * journal): `config.db` names the database, kept across restarts; without
 * one it is in memory. The last `config.keep` committed sets are kept with
 * it, for `since` and for watchers resuming from a cursor; the whole log is
 * history's. Node only.
 *
 * `config.store` says where the map's database is; none, in memory. Encryption at
 * rest of that database is the vault's, as the database's own (issue #99):
 * the graph no longer takes a store key.
 */
import type { Committed, Proposed } from "../../spec/changeset.ts";
import type { Caller, Cursor, Dispose } from "../../spec/common.ts";
import { byPosition } from "../../spec/common.ts";
import type { GraphAll, GraphCommit, GraphForget, GraphRead, GraphSight, GraphStage, GraphWatch, Stage, WatchFilter } from "../../spec/graph.ts";
import { LIMIT_MAX } from "../../spec/graph.ts";
import { Refused } from "../../spec/common.ts";
import type { Context, Plugin } from "../../runtime/core.ts";
import type { Sql, Where } from "../../runtime/store.ts";
import { Store, type Sight } from "./store.ts";
import { sighted, sightedPage, visibleOf } from "./sight.ts";

export { applyFacts } from "./store.ts";

export interface GraphConfig {
  /** Where the map's database is: a server's url, or a folder Postgres runs in. None: in memory. */
  store?: Where;
  /** How many committed change sets to keep. Default 1000. */
  keep?: number;
}

function touches(filter: WatchFilter, change: Committed, typeOf: (id: string) => string | undefined): boolean {
  return change.facts.some(([, id, field, value]) => {
    if (filter.ids && !filter.ids.includes(id)) return false;
    if (filter.fields && !filter.fields.includes(field)) return false;
    if (filter.types) {
      const t = field === "type" ? String(value) : typeOf(id);
      if (!t || !filter.types.includes(t)) return false;
    }
    return true;
  });
}

/** Who may digest the kept sets: the provider of `history.forget`. */
const FORGETTER = "history";

/** `graph.db`'s key: the graph's database, for the plugin that enforces sight in it. This plugin's key, not a spec contract. */
export const GRAPH_DB = "graph.db";
/** Who may have it: the share plugin (plugins/share), which puts its policies on the graph's tables. */
const SIGHT_KEEPER = "share";

/** `graph.db`: the graph's store, and the role its reads take for an actor while a guard is up. */
export interface GraphDb {
  /** The graph's schema in the map's database. Its tables: `sql.t("items")`. */
  sql: Sql;
  /**
   * From now on every read through graph.read and graph.all is for its
   * caller: it runs as `role` with `app.actor` set to who the call is for
   * (`caller.as`), so the policies on the tables decide what it sees, except
   * for actors `open` says see everything. The disposer takes the guard down.
   */
  guard(role: string, open: (actor: string) => boolean): Dispose;
}

const graph: Plugin<GraphConfig> = {
  id: "graph",
  about: "Stores the map: its items and the links between them.",
  category: "system",
  async apply(ctx: Context, config: GraphConfig = {}) {
    // The JSON graph's key: a tree still naming it must fail, not run on an empty graph in memory.
    if ("file" in config) throw new Error("graph: config.file was the JSON graph; move it with node scripts/graph.ts from-json, then import");
    // A SQLite file must fail, not run on an empty graph in memory.
    if ("db" in config) throw new Error("graph: config.db was the SQLite file; the map's database is config.store now ({ dir } or { url }). Move a map with npm run vault -- migrate.");
    if (config.store?.dir) {
      const { mkdir } = await import("node:fs/promises");
      await mkdir(config.store.dir, { recursive: true });
    }
    const store = await Store.open(config.store ?? {}, config.keep ?? 1000);
    const stages: { run: Stage; caller: Caller; n: number }[] = [];
    let stageN = 0;
    const watchers = new Set<{ filter: WatchFilter; on: (c: Committed, cursor: Cursor) => void }>();
    /** The types of the ids a set touches, as the graph had them once it was applied, for watchers by type. */
    const typesFor = async (c: Committed) => {
      const types = await store.typesOf(c.facts.map((f) => f[1]));
      return (id: string) => types.get(id);
    };

    /** One commit at a time, so stages and the store see the graph as each set left it. */
    let queue: Promise<unknown> = Promise.resolve();
    // Unloading waits for the last commit and the store's close: the map's database is closed when the graph is gone.
    ctx.effect(() => () => queue.catch(() => {}).finally(() => store.close()));

    const toStore = async (change: Proposed): Promise<Committed> => {
      const committed = await store.apply(change);
      const typeOf = watchers.size ? await typesFor(committed) : () => undefined;
      for (const w of [...watchers]) {
        if (!touches(w.filter, committed, typeOf)) continue;
        try {
          w.on(committed, String(committed.seq));
        } catch (err) {
          ctx.runtime.report(ctx.fiber, err);
        }
      }
      return committed;
    };

    const chain = (change: Proposed): Promise<Committed> => {
      const ordered = [...stages].sort((a, b) => byPosition(a.caller, b.caller) || a.n - b.n);
      const at = (i: number) => (c: Proposed): Promise<Committed> => (i < ordered.length ? ordered[i]!.run(c, at(i + 1)) : toStore(c));
      const next = queue.then(() => at(0)(change));
      queue = next.catch(() => {});
      return next;
    };

    // Sight: while a guard is up (plugins/share), a read is for the actor its call is for.
    let guard: { role: string; open: (actor: string) => boolean } | undefined;
    const sight = (caller: { readonly as: string }): Sight | undefined => {
      if (!guard) return undefined;
      const actor = caller.as;
      return guard.open(actor) ? undefined : { actor, role: guard.role };
    };
    ctx.provide<GraphDb>(GRAPH_DB, (caller, from) => {
      if (caller.plugin !== SIGHT_KEEPER) throw new Refused({ code: "graph.db", message: `Only ${SIGHT_KEEPER} reaches the graph's database; not ${caller.plugin}.`, by: { plugin: "graph" } });
      return {
        sql: store.sql,
        guard: (role, open) =>
          from.effect(() => {
            const g = { role, open };
            guard = g;
            return () => {
              if (guard === g) guard = undefined;
            };
          }),
      };
    });

    ctx.provide<GraphSight>("graph.sight", (caller) => ({
      restricted: () => sight(caller) !== undefined,
      async visible(ids) {
        const s = sight(caller);
        const want = ids.slice(0, LIMIT_MAX);
        if (!s) return want;
        return [...(await visibleOf(want, (part) => store.get(part, s)))];
      },
    }));

    ctx.provide<GraphRead>("graph.read", (caller) => ({
      async get(ids) {
        return store.get(ids, sight(caller));
      },
      async of(type, page) {
        return store.of(type, page, sight(caller));
      },
      async links(id, opts, page) {
        return store.links(id, opts, page, sight(caller));
      },
      async since(page) {
        // For a restricted reader, only the facts on what it sees (sight.ts).
        const s = sight(caller);
        const got = await store.since(page);
        return s ? sightedPage(got, (ids) => store.get(ids, s)) : got;
      },
      async now() {
        return store.now();
      },
    }));

    ctx.provide<GraphAll>("graph.all", (caller) => ({
      async all(page) {
        return store.all(page, sight(caller));
      },
    }));

    ctx.provide<GraphWatch>("graph.watch", (caller, from) => ({
      watch(filter, watched): Dispose {
        let on = watched;
        // Who it watches for, as the call that began it was for: a restricted reader hears only what it sees.
        const s = sight(caller);
        return from.effect(() => {
          // A watcher hears in its own context, not the one of the call that committed: what it reads then is its own.
          const hear = (c: Committed, cursor: Cursor) => from.enter(() => watched(c, cursor));
          if (!s) on = hear as typeof on;
          else {
            // Sets are filtered one after another, so they arrive in order.
            let line: Promise<unknown> = Promise.resolve();
            on = ((c: Committed, cursor: Cursor) => {
              line = line
                .then(async () => {
                  const [given] = await sighted([c], (ids) => store.get(ids, s));
                  if (given) hear(given, cursor);
                })
                .catch((err) => ctx.runtime.report(ctx.fiber, err));
            }) as typeof on;
          }
          if (filter.after === undefined) {
            const w = { filter, on };
            watchers.add(w);
            return () => watchers.delete(w);
          }
          // Catching up reads the store, which takes time: sets committed meanwhile wait, and pass in order after.
          let last = Number(filter.after) || 0;
          let caught = false;
          const waiting: [Committed, Cursor][] = [];
          const deliver = (c: Committed, cursor: Cursor) => {
            if (c.seq <= last) return;
            last = c.seq;
            on(c, cursor);
          };
          const w = { filter, on: (c: Committed, cursor: Cursor) => (caught ? deliver(c, cursor) : void waiting.push([c, cursor])) };
          watchers.add(w);
          let stopped = false;
          void (async () => {
            let after: string | undefined = filter.after;
            do {
              const page = await store.since({ after, limit: 500 });
              for (const c of page.items) {
                if (stopped) return;
                if (touches(filter, c, await typesFor(c))) deliver(c, String(c.seq));
              }
              after = page.next;
            } while (after);
            caught = true;
            for (const [c, cursor] of waiting.splice(0)) if (!stopped) deliver(c, cursor);
          })().catch((err) => ctx.runtime.report(ctx.fiber, err));
          return () => {
            stopped = true;
            watchers.delete(w);
          };
        });
      },
    }));

    ctx.provide<GraphStage>("graph.stage", (caller, from) => ({
      stage(run): Dispose {
        return from.effect(() => {
          const s = { run, caller, n: stageN++ };
          stages.push(s);
          return () => {
            const i = stages.indexOf(s);
            if (i >= 0) stages.splice(i, 1);
          };
        });
      },
    }));

    ctx.provide<GraphCommit>("graph.commit", () => ({ commit: chain }));

    // Given only to the provider of history.forget (spec/vault.md): it names, from its journal, what a forget digests.
    ctx.provide<GraphForget>("graph.forget", (caller) => ({
      async forget(changes) {
        if (caller.plugin !== FORGETTER) {
          throw new Refused({ code: "graph.forget", message: `Only ${FORGETTER}, the provider of history.forget, digests the sets the graph keeps; not ${caller.plugin}.`, by: { plugin: "graph" } });
        }
        await store.forget(changes);
      },
    }));
  },
};

export default graph;
