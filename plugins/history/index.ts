/**
 * The history plugin: the journal. A record stage on the write chain
 * (spec/graph.md): it calls `next` and writes each committed change set in
 * full, with its inverse (journal.ts). Old entries fold into snapshots.
 *
 * Provides the reserved action `history.undo` (spec/action.md): given a
 * change set id, it writes that set's inverse as one new change set, which
 * the action plugin marks `undoes`. The graph refuses it with
 * `graph.conflict` if a field has moved since; nothing is merged silently.
 * Reads are actions too (`history.list`, `history.since`, `history.get`,
 * `history.snapshots`), so the context interface and agents reach them the same
 * way. The log is the truth (decided 27 Nov 2026): the graph's tables are
 * its projection, and `history.verify` rebuilds them from it and compares.
 * Nothing folds unless `keep` is set. Node only.
 *
 * The journal is the schema `history` in the map's Postgres database
 * (`config.store`, as the graph's), and tamper-evident: each set holds the
 * hash of the one before it and is signed by the server's key (chain.ts),
 * which `history.verify` checks.
 */
import type { ActionContext, ActionRegister, UndoInput } from "../../spec/action.ts";
import { UNDO } from "../../spec/action.ts";
import type { Id, Json } from "../../spec/common.ts";
import { Refused } from "../../spec/common.ts";
import { inverse } from "../../spec/changeset.ts";
import type { GraphAll, GraphForget, GraphRead, GraphSight, GraphStage } from "../../spec/graph.ts";
import { factsSeen, headerSeen, idsToSee, LIMIT_MAX } from "../../spec/graph.ts";
import type { TypesRead } from "../../spec/types.ts";
import type { ForgetInput, VaultForget, VaultForgotten, VaultSeal } from "../../spec/vault.ts";
import { FORGET } from "../../spec/vault.ts";
import type { Context, Plugin } from "../../runtime/core.ts";
import type { Sql, Where } from "../../runtime/store.ts";
import { keyOf } from "../vault/at-rest.ts";
import { chainKey } from "./chain.ts";
import { difference, Journal, type Difference, type Entry } from "./journal.ts";
import { forgetting } from "./forget.ts";
import { Sealer } from "./seal.ts";
import { sealLog } from "./upgrade.ts";

export { Journal, difference, netFacts, type Difference } from "./journal.ts";

export interface HistoryConfig {
  /** Where the map's database is, as the graph's (`{ dir }` or `{ url }`): the journal is its schema `history`. Or the store `history` already open (a check run on a database just moved). None: in memory. */
  store?: Where | Sql;
  /**
   * The server's key the journal signs each set with (chain.ts): `key`,
   * Ed25519 as PKCS#8 PEM; `trust`, public keys (SPKI PEM) of earlier keys
   * whose signatures still hold. Until the vault gives one (`vault.sign`).
   * None: the sets are chained, not signed, and verify says so.
   */
  sign?: { key?: string; trust?: string[] };
  /** How many entries are kept in full before the oldest fold. Unset (the default): every entry is kept, nothing folds. */
  keep?: number;
  /** How many of the oldest fold into one snapshot, once there are `keep + fold`. Default 1000; only with `keep`. */
  fold?: number;
}

const by = { plugin: "history" };

const history: Plugin<HistoryConfig> = {
  id: "history",
  about: "Keeps every change to the map, and undoes any of them.",
  category: "system",
  inject: ["graph.stage", "graph.read", "graph.all", "graph.sight", "action.register"],
  async apply(ctx: Context, config: HistoryConfig = {}) {
    if ("db" in config) {
      throw new Error("history: config.db was the SQLite file; the journal is the schema history in the map's database, config.store now ({ dir } or { url }, as the graph's). Move a map with npm run vault -- migrate.");
    }
    const where: Where = config.store && !("tx" in config.store) ? config.store : {};
    if (where.dir) {
      const { mkdir } = await import("node:fs/promises");
      await mkdir(where.dir, { recursive: true });
    }
    // At rest (at-rest.ts): the journal's content sealed per item. A map kept in clear until it is moved (the vault
    // gives its stores an empty key, plugins/vault) isn't sealed either. Encryption of the database is the database's.
    const place = where.dir ?? where.url;
    const clear = !!place && ctx.fiber.inject.includes("vault.store") && !(await keyOf(ctx, "history.sqlite", place));
    const sealing = ctx.fiber.inject.includes("vault.seal") && !clear;
    const journal = await Journal.open(config.store ?? {}, { sealed: sealing, upgrade: sealing, key: chainKey(config.sign) });
    const keep = config.keep === undefined ? undefined : Math.max(1, config.keep);
    const fold = Math.max(1, config.fold ?? 1000);
    // The journal's own reads of the graph are whole: run in this plugin's context, never as the person whose call
    // they happen in (a set is sealed inside its writer's call). What a person is given is filtered by `graph.sight`.
    const own = <T extends object>(o: T): T =>
      new Proxy(o, { get: (t, k) => (typeof (t as Record<PropertyKey, unknown>)[k] === "function" ? (...a: unknown[]) => ctx.enter(() => ((t as Record<PropertyKey, (...x: unknown[]) => unknown>)[k]!)(...a)) : (t as Record<PropertyKey, unknown>)[k]) });
    const graph = own(ctx.get<GraphRead>("graph.read"));
    const all = own(ctx.get<GraphAll>("graph.all"));
    const sight = ctx.get<GraphSight>("graph.sight");
    /** Of these ids, those the caller sees now, read LIMIT_MAX at a time. */
    const visibleIn = async (ids: Id[]): Promise<Set<Id>> => {
      const want = [...new Set(ids)];
      const out = new Set<Id>();
      for (let i = 0; i < want.length; i += LIMIT_MAX) for (const id of await sight.visible(want.slice(i, i + LIMIT_MAX))) out.add(id);
      return out;
    };
    /** Entries as the caller may have them (spec/graph.ts `factsSeen`): an entry left with nothing is left out. */
    const seenEntries = async <P extends { items: Entry[] }>(page: P): Promise<P> => {
      if (!sight.restricted()) return page;
      const visible = await visibleIn(page.items.flatMap((e) => idsToSee(e.facts)));
      const items = page.items.flatMap((e) => {
        const facts = factsSeen(e.facts, visible);
        return !facts.length ? [] : [facts.length === e.facts.length ? e : { ...e, header: headerSeen(e.header), facts, inverse: inverse(facts) }];
      });
      return { ...page, items };
    };
    /** Refuses a read of the whole map to a caller who sees only part of it. */
    const whole = (what: string) => {
      if (sight.restricted()) throw new Refused({ code: "history.whole", message: `${what} reads the whole map; only an owner of this map may.`, by });
    };
    const sealer = sealing ? new Sealer(ctx.get<VaultSeal>("vault.seal"), ctx.get<TypesRead>("types.read"), graph, journal) : undefined;
    // A journal kept in clear, its store just moved to encryption at rest: sealed in place, once, before it takes a set (upgrade.ts).
    if (sealer && journal.needsSealing) {
      const done = await sealLog(journal, sealer);
      console.log(`history: the journal is sealed now, ${done.sets} sets making ${done.items} items, each value with its item's key (spec/vault.md, Migration)`);
    }
    // The forget (forget.ts): with the vault only, which holds the keys it destroys.
    const forget =
      sealer && ctx.fiber.inject.includes("vault.forget")
        ? forgetting({
            journal,
            sealer,
            graph,
            vault: ctx.get<VaultForget>("vault.forget"),
            forgotten: ctx.get<VaultForgotten>("vault.forgotten"),
            graphForget: ctx.get<GraphForget>("graph.forget"),
          })
        : undefined;
    /** Entries as their reader sees them: opened, where the journal is sealed. */
    const opened = async <P extends { items: Entry[] }>(page: P): Promise<P> => (sealer ? { ...page, items: await sealer.openEntries(page.items) } : page);

    /**
     * The whole map at one seq, read a page at a time (graph.all) and written
     * as it is read, so memory holds one page, never the map. A change
     * committed while it reads moves the seq: the draft goes and it reads
     * again, up to five times; then it says so.
     */
    const checkpoint = async () => {
      for (let tries = 0; tries < 5; tries++) {
        const seq = Number(await graph.now());
        const draft = journal.beginCheckpoint();
        let after: string | undefined;
        do {
          const page = await all.all({ limit: LIMIT_MAX, ...(after ? { after } : {}) });
          const items = page.items.map((it): [string, Record<string, Json>] => [it.id, { type: it.type, ...it.fields }]);
          await journal.addCheckpointItems(draft, sealer ? await sealer.sealItems(items) : items);
          after = page.next;
        } while (after);
        // Sealed, the journal must hold the same seq too: each field then takes the form its log holds.
        if (Number(await graph.now()) === seq && (!sealer || (await journal.last()) === seq)) return journal.endCheckpoint(draft, seq);
        await journal.dropCheckpoint(draft);
      }
      throw new Refused({ code: "history.busy", message: "The map kept changing while it was read whole: try the checkpoint again.", by });
    };
    ctx.effect(() => () => void journal.close());

    ctx.get<GraphStage>("graph.stage").stage(async (change, next) => {
      // Before the commit: a forgotten value is never written again (vault.forgotten).
      if (forget) await forget.guard(change);
      const committed = await next(change);
      // Applied already: a journal that fails to write is reported, never undoes the commit.
      let recorded = false;
      try {
        await journal.record(sealer ? await sealer.sealSet(committed) : committed);
        recorded = true;
        if (keep !== undefined) await journal.compact(keep, fold);
      } catch (err) {
        ctx.runtime.report(ctx.fiber, err);
      }
      // A forget's keys and digests follow once the log says forgotten; what fails here finishes on the next start.
      if (forget && recorded) {
        try {
          await forget.after(committed);
        } catch (err) {
          ctx.runtime.report(ctx.fiber, err);
        }
      }
      return committed;
    });

    // Sets committed before the stage was on the chain (other plugins' first writes, as the map starts, or
    // while the plugin was off) are taken from the graph's recent sets, so the log misses none it still has.
    {
      let after = String(await journal.last());
      let hole = false;
      for (;;) {
        const page = await graph.since({ after, limit: LIMIT_MAX });
        // The graph no longer holds what came after the journal's last set: the log has a hole.
        if (after !== "0" && page.items[0] && page.items[0].seq > Number(after) + 1 && Number(after) === (await journal.last())) hole = true;
        for (const c of page.items) if (!(await journal.has(c.id))) await journal.record(sealer ? await sealer.sealSet(c) : c);
        if (!page.next || !page.items.length) break;
        after = page.next;
      }
      // A log that doesn't reach back to the first change, or has a hole, starts again from the whole map now.
      if (hole || !(await journal.reachesBack())) {
        try {
          await checkpoint();
        } catch (err) {
          ctx.runtime.report(ctx.fiber, err);
        }
      }
    }

    // A forget a crash left half done is finished before anything reads the log.
    if (forget) {
      try {
        await forget.resume();
      } catch (err) {
        ctx.runtime.report(ctx.fiber, err);
      }
    }

    const register = ctx.get<ActionRegister>("action.register");

    /**
     * A sealed journal's diff: each item touched in between, opened at both
     * points, then compared, so a value sealed again unchanged (an undo
     * and its redo) is no change.
     */
    const openedDiff = async (from: number, to: number): Promise<{ sets: number; items: Difference[] }> => {
      const raw = await journal.between(from, to);
      const sides = raw.items.flatMap((it) => [
        ...(it.before ? [{ id: it.id, fields: it.before }] : []),
        ...(it.after ? [{ id: it.id, fields: it.after }] : []),
      ]);
      const open = await sealer!.openItems(sides);
      let k = 0;
      const items: Difference[] = [];
      for (const it of raw.items) {
        const before = it.before ? open[k++]!.fields : undefined;
        const after = it.after ? open[k++]!.fields : undefined;
        const d = difference(it.id, before, after);
        if (d) items.push({ ...d, changes: it.changes });
      }
      return { sets: raw.sets, items };
    };

    register.register({
      name: UNDO,
      title: "Undo a change set: apply its inverse as a new one",
      doc: "Writes the inverse of a committed change set, marked as undoing it. Refused if it is no longer in the journal, already undone, or a field it touched has changed since (graph.conflict): undo the later change first. Undoing an undo redoes.",
      input: {
        type: "object",
        properties: { change: { type: "string", description: "The id of the committed change set, c<seq>" } },
        required: ["change"],
      },
      async run(input: UndoInput, call: ActionContext) {
        const entry = await journal.get(input.change);
        if (!entry) {
          const seq = Number(/^c(\d+)$/.exec(input.change)?.[1]);
          const n = Number.isFinite(seq) ? await journal.foldedInto(seq) : undefined;
          throw new Refused(
            n === undefined
              ? { code: "history.unknown", message: `${input.change} is not in the journal.`, by }
              : { code: "history.compacted", message: `${input.change} was folded into snapshot ${n}; only its net change is kept, so it can't be undone alone.`, by, detail: { snapshot: n } },
          );
        }
        if (entry.undoneBy) {
          throw new Refused({ code: "history.undone", message: `${input.change} is already undone by ${entry.undoneBy}; undo that to redo it.`, by, detail: { by: entry.undoneBy } });
        }
        // Sealed, the inverse is opened first: the graph holds values in clear. A forgotten one refuses the undo.
        call.write(sealer ? await sealer.openToApply(entry.inverse) : entry.inverse);
        return { undoes: entry.id, facts: entry.inverse.length };
      },
    });

    if (forget) {
      register.register({
        name: FORGET,
        title: "Forget an item: its content gone for good, never undone",
        doc: "On a person's word only (authority of human, else vault.authority). Retracts every sealed field of the item and of each link with it at either end, and marks it forgotten; then destroys their keys, and those of the change sets given in `sets` (their reason and basis go too), and every value sealed under them becomes its digest, in the journal and the graph's kept sets. The one change that can't be undone. Ids, type, clear fields and links' ends stay. history.forgetting says first what goes, what stays, and which sets' reasons name the item. A copy outside the map (an export, a file an agent was given, a backup) is out of its reach.",
        input: {
          type: "object",
          properties: {
            item: { type: "string", description: "The item's id" },
            sets: { type: "array", items: { type: "string" }, description: "Change sets whose reason or basis go with it: those the person chose from history.forgetting's mentions" },
          },
          required: ["item"],
        },
        async run(input: ForgetInput, call: ActionContext) {
          whole("Forgetting");
          return forget.run(input, call);
        },
      });

      register.register({
        name: "history.forgetting",
        title: "What forgetting an item would take, and which reasons name it",
        doc: "Writes nothing. The item, each field that would go (on it and on each link with it at either end) and each that stays, the links, and `mentions`: change sets whose reason or basis names the item (its id or title), newest first; `limit` sets are read a call (default and at most 500), `next` goes on. Only those the person picks go with it (history.forget's `sets`).",
        input: {
          type: "object",
          properties: { item: { type: "string" }, limit: { type: "number" }, after: { type: "string", description: "The `next` of the call before: mentions only, further back" } },
          required: ["item"],
        },
        async run(input: { item: string; limit?: number; after?: string }) {
          whole("What forgetting takes");
          const mentions = await forget.mentions(input.item, { limit: input.limit, after: input.after });
          if (input.after) return { mentions } as unknown as Json;
          return { ...(await forget.plan(input.item)), mentions } as unknown as Json;
        },
      });
    }

    const pageInput = {
      limit: { type: "number", description: "At most this many (capped at 500)" },
      after: { type: "string", description: "The `next` cursor of the page before" },
    };

    register.register({
      name: "history.list",
      title: "The journal, newest first",
      doc: "Committed change sets in full (header, facts, inverse, undone by), newest first. `item` narrows to the sets touching one item (its fields, or a link to or from it); else `run` to one run's. Writes nothing.",
      input: { type: "object", properties: { run: { type: "string" }, item: { type: "string", description: "An item's id: the sets that touch it" }, ...pageInput } },
      async run(input: { run?: string; item?: string; limit?: number; after?: string }) {
        const only = input.item ? { item: input.item } : input.run ? { run: input.run } : {};
        return (await seenEntries(await opened(await journal.entries(only, { limit: input.limit, after: input.after })))) as unknown as Json;
      },
    });

    register.register({
      name: "history.since",
      title: "The journal, oldest first, after a seq",
      doc: "Committed change sets in full, in the order they were committed, after `after` (a seq; absent, from the start). `begins` is the first seq the journal holds: above 1, the start is in a snapshot or was never kept. Writes nothing.",
      input: { type: "object", properties: pageInput },
      async run(input: { limit?: number; after?: string }) {
        const page = await seenEntries(await opened(await journal.since({ limit: input.limit, after: input.after })));
        const begins = await journal.begins();
        const cp = await journal.checkpoint();
        return { ...page, ...(begins !== undefined ? { begins } : {}), ...(cp ? { checkpoint: { seq: cp.seq, items: cp.items, at: cp.at } } : {}) } as unknown as Json;
      },
    });

    register.register({
      name: "history.checkpoint",
      title: "Keep the whole map at this seq",
      doc: "Reads every item (graph.all, a page at a time) and keeps them as the log's checkpoint at the seq they were read at: from then on the log is the checkpoint and every entry after it. Made on load when the log doesn't reach back to the first change. Writes nothing to the map.",
      input: { type: "object", properties: {} },
      async run() {
        whole("A checkpoint");
        return (await checkpoint()) as unknown as Json;
      },
    });

    register.register({
      name: "history.state",
      title: "The latest checkpoint's items",
      doc: "The whole map at the latest checkpoint's seq, a page of items at a time (`{ id, fields }`, by id), with that `seq`. Nothing when there is none. Writes nothing.",
      input: { type: "object", properties: pageInput },
      async run(input: { limit?: number; after?: string }) {
        whole("The checkpoint");
        const cp = await journal.checkpoint();
        if (!cp) return { items: [] };
        const page = await journal.checkpointItems(cp.n, { limit: input.limit, after: input.after });
        return { seq: cp.seq, ...page, items: sealer ? await sealer.openItems(page.items) : page.items } as unknown as Json;
      },
    });

    register.register({
      name: "history.verify",
      title: "Rebuild the map from the log and compare",
      doc: "Checks the log's chain, then replays it (snapshots, then entries) into items and compares each with the graph's tables, read by id, LIMIT_MAX at a time. `chain`: whether every set is chained to the one before and signed by a key this map trusts, how many are signed, and `broken`, the first set (or snapshot, or checkpoint) that doesn't hold and why: changed, removed or put in outside the journal. `complete`: the log begins at the first change and holds every one the graph committed. `differ`: how many items the tables hold otherwise than the log makes them, with up to 20. Writes nothing.",
      input: { type: "object", properties: {} },
      async run() {
        whole("Verify");
        const chain = await journal.verifyChain();
        const { items, sets, from } = await journal.replay();
        const begins = await journal.begins();
        const last = (await journal.since({ after: String(Number(await graph.now()) - 1), limit: 1 })).items[0]?.seq;
        const now = Number(await graph.now());
        const ids = [...items.keys()];
        const differ: { id: string; field: string; log?: Json; table?: Json; broken?: true }[] = [];
        let count = 0;
        let broken = 0;
        for (let i = 0; i < ids.length; i += LIMIT_MAX) {
          const batch = ids.slice(i, i + LIMIT_MAX);
          const got = await graph.get(batch);
          // Sealed: each value opened (one unwrap per key); a forgotten one counts as the field removed, a broken one differs.
          const logs = new Map<string, Record<string, Json>>();
          const bad = new Set<string>();
          if (sealer) {
            const places = batch.flatMap((id) => Object.entries(items.get(id)!).map(([field, value]) => ({ id, field, value })));
            const open = await sealer.open(places);
            places.forEach((p, k) => {
              const o = open[k]!;
              const fields = logs.get(p.id) ?? {};
              if ("value" in o) fields[p.field] = o.value;
              else if ("broken" in o) {
                bad.add(`${p.id}\0${p.field}`);
                fields[p.field] = o.broken as unknown as Json;
              }
              logs.set(p.id, fields);
            });
          }
          batch.forEach((id, k) => {
            const log = sealer ? (logs.get(id) ?? {}) : items.get(id)!;
            const it = got[k];
            const table: Record<string, Json> = it ? { type: it.type, ...it.fields } : {};
            const fields = new Set([...Object.keys(log), ...Object.keys(table)]);
            let off = false;
            for (const f of fields) {
              const isBroken = bad.has(`${id}\0${f}`);
              if (isBroken) broken++;
              if (!isBroken && JSON.stringify(log[f]) === JSON.stringify(table[f])) continue;
              off = true;
              if (differ.length < 20) differ.push({ id, field: f, ...(isBroken ? { broken: true as const } : log[f] !== undefined ? { log: log[f] } : {}), ...(table[f] !== undefined ? { table: table[f] } : {}) });
            }
            if (off) count++;
          });
        }
        return { chain, complete: (await journal.reachesBack()) && last === now, ...(begins !== undefined ? { begins } : {}), ...(from !== undefined ? { from } : {}), now, sets, items: items.size, differ: count, ...(sealer ? { sealed: true, broken } : {}), examples: differ } as unknown as Json;
      },
    });

    /**
     * A point in the log: a seq, `c<seq>` (the map as that set left it), an
     * ISO time or date (the map then: the last set committed at or before
     * it; a bare date is its first instant, UTC), or absent / `now`.
     */
    const point = async (p: Json | undefined, name: string): Promise<{ seq: number; time?: string }> => {
      let seq: number | undefined;
      if (p === undefined || p === null || p === "now") seq = await journal.last();
      else if (typeof p === "number" && Number.isInteger(p) && p >= 0) seq = p;
      else if (typeof p === "string") {
        const m = /^c?(\d+)$/.exec(p.trim());
        if (m) seq = Number(m[1]);
        else if (!Number.isNaN(Date.parse(p))) seq = await journal.seqAt(new Date(Date.parse(p)).toISOString());
      }
      if (seq === undefined) {
        throw new Refused({ code: "history.point", message: `${name}: a seq, c<seq>, an ISO time or date, or now; not ${JSON.stringify(p)}.`, by });
      }
      seq = Math.min(seq, await journal.last());
      const time = await journal.timeOf(seq);
      return { seq, ...(time ? { time } : {}) };
    };
    const pointDoc = "A seq, `c<seq>` (the map as that set left it), an ISO time or date (the last set committed at or before it; a bare date is its first instant, UTC), or `now` (the default).";
    const limitOf = (n?: number) => Math.max(1, Math.min(typeof n === "number" ? Math.floor(n) : 50, LIMIT_MAX));

    register.register({
      name: "history.at",
      title: "The map as it was at a point in the log",
      doc: "Replays the log up to a point and answers items as they were then, `{ id, fields }` (type among the fields): those given by `ids` (at most LIMIT_MAX, in order, with `missing` for ids that had no fields then), else every item, by id, a page at a time. Refused before the log begins (`history.before`) or inside a fold (`history.compacted`). Writes nothing.",
      input: {
        type: "object",
        properties: {
          at: { type: ["string", "number"], description: pointDoc },
          ids: { type: "array", items: { type: "string" }, description: `At most ${LIMIT_MAX}.` },
          ...pageInput,
        },
      },
      async run(input: { at?: Json; ids?: string[]; limit?: number; after?: string }) {
        const at = await point(input.at, "at");
        const { items } = await journal.walk(at.seq);
        // Restricted: only items the caller sees now, the rest as if they had no fields then.
        if (sight.restricted()) {
          const visible = await visibleIn([...items.keys()]);
          for (const id of [...items.keys()]) if (!visible.has(id)) items.delete(id);
        }
        if (Array.isArray(input.ids)) {
          if (input.ids.length > LIMIT_MAX) throw new Refused({ code: "history.ids", message: `At most ${LIMIT_MAX} ids.`, by });
          const out = input.ids.filter((id) => items.has(id)).map((id) => ({ id, fields: items.get(id)! }));
          const missing = input.ids.filter((id) => !items.has(id));
          return { at, items: sealer ? await sealer.openItems(out) : out, ...(missing.length ? { missing } : {}) } as unknown as Json;
        }
        const limit = limitOf(input.limit);
        const ids = [...items.keys()].filter((id) => !input.after || id > input.after).sort();
        const page = ids.slice(0, limit);
        const out = page.map((id) => ({ id, fields: items.get(id)! }));
        return { at, items: sealer ? await sealer.openItems(out) : out, ...(ids.length > limit ? { next: page.at(-1)! } : {}) } as unknown as Json;
      },
    });

    register.register({
      name: "history.diff",
      title: "What changed between two points in the log",
      doc: "The map at `from` against the map at `to` (default now), item by item, by id, a page at a time: each item made, gone or changed in between, with each field's value before and after, and the sets that touched it (at most 10). `sets`: how many sets lie between; `total`: how many items differ. Points as in history.at; `from` after `to` is refused. Writes nothing.",
      input: {
        type: "object",
        properties: {
          from: { type: ["string", "number"], description: pointDoc },
          to: { type: ["string", "number"], description: pointDoc },
          ...pageInput,
        },
        required: ["from"],
      },
      async run(input: { from: Json; to?: Json; limit?: number; after?: string }) {
        const from = await point(input.from, "from");
        const to = await point(input.to, "to");
        if (from.seq > to.seq) throw new Refused({ code: "history.order", message: `from (c${from.seq}) is after to (c${to.seq}).`, by });
        const raw = sealer ? await openedDiff(from.seq, to.seq) : await journal.diff(from.seq, to.seq);
        const visible = sight.restricted() ? await visibleIn(raw.items.map((x) => x.id)) : undefined;
        const d = visible ? { ...raw, items: raw.items.filter((x) => visible.has(x.id)) } : raw;
        const limit = limitOf(input.limit);
        const rest = d.items.filter((x) => !input.after || x.id > input.after);
        const page = rest.slice(0, limit);
        return { from, to, sets: d.sets, total: d.items.length, items: page, ...(rest.length > limit ? { next: page.at(-1)!.id } : {}) } as unknown as Json;
      },
    });

    register.register({
      name: "history.get",
      title: "One change set from the journal",
      input: { type: "object", properties: { change: { type: "string" } }, required: ["change"] },
      async run(input: { change: string }) {
        const entry = await journal.get(input.change);
        const [seen] = entry ? (await seenEntries({ items: sealer ? await sealer.openEntries([entry]) : [entry] })).items : [];
        if (!seen) throw new Refused({ code: "history.unknown", message: `${input.change} is not in the journal.`, by });
        return seen as unknown as Json;
      },
    });

    register.register({
      name: "history.snapshots",
      title: "What older change sets were folded into",
      doc: "Each snapshot: the seqs it covers, who and what made them, and their net facts. Newest first. Writes nothing.",
      input: { type: "object", properties: pageInput },
      async run(input: { limit?: number; after?: string }) {
        whole("The snapshots");
        const page = await journal.snapshots({ limit: input.limit, after: input.after });
        return (sealer ? { ...page, items: await sealer.openSnapshots(page.items) } : page) as unknown as Json;
      },
    });
  },
};

export default history;
