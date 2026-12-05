/**
 * `history.forget` (spec/vault.md, "Forget", edition 15): the one change
 * that can't be undone. In order:
 *
 * 1. The forget's change set, down the write chain like any change: every
 *    sealed field of the item, and of each link with it at either end,
 *    retracted, and `forgotten: true` asserted.
 * 2. The keys: `vault.forget` the item's, those links', and those of the
 *    sets the person chose (`sets`).
 * 3. Every value sealed under those keys becomes its digest: the journal's
 *    entries, checkpoints and snapshots (`Journal.digest`), and the sets the
 *    graph keeps (`graph.forget`). The journal's chain still holds: a
 *    sealed value and its digest hash alike (chain.ts).
 *
 * Steps 2 and 3 run in the record stage once the forget's set is in the
 * journal, so the log says forgotten first; on load, `resume` finishes any
 * forget a crash left half done. Before a set is committed, `guard`
 * refuses one that writes a sealed field of a forgotten item, or touches
 * `forgotten` other than through a forget.
 */
import type { ActionContext } from "../../spec/action.ts";
import type { ChangeSetId, Committed, Fact, Proposed } from "../../spec/changeset.ts";
import type { Id, Json } from "../../spec/common.ts";
import { Refused } from "../../spec/common.ts";
import type { GraphForget, GraphRead, Item, Link } from "../../spec/graph.ts";
import { LIMIT_MAX } from "../../spec/graph.ts";
import type { ForgetInput, VaultForget, VaultForgotten } from "../../spec/vault.ts";
import { CLEAR_FIELDS, CODES, FORGET } from "../../spec/vault.ts";
import type { Journal } from "./journal.ts";
import { Sealer } from "./seal.ts";

const by = { plugin: "history" };

/** What a forget of one item takes, and what it leaves. */
export interface ForgetPlan {
  item: { id: Id; type: string; title?: string };
  /** Each field that goes: on the item, or on a link with it at either end. */
  goes: { id: Id; field: string }[];
  /** Each field that stays (its type, its clear fields, a link's ends). */
  stays: { id: Id; field: string }[];
  /** The links with it at either end: their content goes, the link stays. */
  links: { id: Id; type: string; from: Id; to: Id }[];
}

/** A change set whose reason or basis names the item, for the person to choose. */
export interface Mention {
  id: ChangeSetId;
  seq: number;
  committed: string;
  action: string;
  actor: string;
  reason?: string;
  basis?: string;
}

export interface Forgetting {
  /** Before the commit: a set that would write a forgotten value is refused. */
  guard(change: Proposed): Promise<void>;
  /** After the set is in the journal: a forget's steps 2 and 3. */
  after(committed: Committed): Promise<void>;
  /** On load: every forget a crash left half done, finished. */
  resume(): Promise<void>;
  /** What a forget of `item` takes and leaves. */
  plan(item: Id): Promise<ForgetPlan>;
  /** The sets whose reason or basis names the item, newest first: `limit` sets read a call, the matches among them, and where to go on. */
  mentions(item: Id, page?: { limit?: number; after?: string }): Promise<{ items: Mention[]; read: number; next?: string }>;
  /** The action: the forget's set written, its sets kept for step 2. */
  run(input: ForgetInput, call: ActionContext): Promise<Json>;
}

export function forgetting(deps: {
  journal: Journal;
  sealer: Sealer;
  graph: GraphRead;
  vault: VaultForget;
  forgotten: VaultForgotten;
  graphForget: GraphForget;
}): Forgetting {
  const { journal, sealer, graph, vault, forgotten, graphForget } = deps;

  /** Every link with the item at either end, read a page at a time. */
  const linksOf = async (item: Id): Promise<Link[]> => {
    const out: Link[] = [];
    let after: string | undefined;
    do {
      const page = await graph.links(item, { dir: "both" }, { limit: LIMIT_MAX, ...(after ? { after } : {}) });
      out.push(...page.items);
      after = page.next;
    } while (after);
    return out;
  };

  const chunks = <T>(xs: readonly T[]): T[][] => {
    const out: T[][] = [];
    for (let i = 0; i < xs.length; i += LIMIT_MAX) out.push(xs.slice(i, i + LIMIT_MAX));
    return out;
  };

  /** Step 3 for these ids: the journal's values digested, then the graph's kept sets. */
  const digest = async (ids: readonly Id[]) => {
    const changes = await journal.digest(ids);
    for (const part of chunks(changes)) await graphForget.forget(part);
    // A peer learns of it by its log: sync reads this set and runs history.forget there for the item it
    // pairs with (plugins/sync/run.ts, forgetOn; spec/vault.md, "Sync and export").
  };

  /** Steps 2 and 3 for one item: its keys, its links' and the chosen sets', then their values digested. */
  const finish = async (item: Id, sets: readonly ChangeSetId[]) => {
    const ids = [item, ...(await linksOf(item)).map((l) => l.id), ...sets];
    for (const part of chunks(ids)) await vault.forget(part);
    await digest(ids);
    await journal.forgotDone(item);
    // No copy left in the database's files: old row versions, free space, the write-ahead log (runtime/store.ts).
    await journal.sql.scrub();
  };

  const isForgotten = async (id: Id) => (await forgotten.has([id])).length > 0;

  const plan = async (item: Id): Promise<ForgetPlan & { facts: Fact[]; it: Item }> => {
    const [it] = await graph.get([item]);
    if (!it) throw new Refused({ code: "history.unknown", message: `${item} is not on the map.`, by });
    const links = await linksOf(item);
    const all: { id: Id; fields: Record<string, Json> }[] = [{ id: it.id, fields: it.fields }, ...links.map((l) => ({ id: l.id, fields: l.fields }))];
    // A field goes where the log holds it sealed: that is what its key can be forgotten from.
    const sealed = await journal.sealedOf(all.flatMap(({ id, fields }) => Object.keys(fields).map((f) => [id, f] as const)));
    const goes: ForgetPlan["goes"] = [];
    const stays: ForgetPlan["stays"] = [{ id: it.id, field: "type" }];
    const facts: Fact[] = [];
    for (const { id, fields } of all) {
      for (const [field, value] of Object.entries(fields)) {
        if (!(CLEAR_FIELDS as readonly string[]).includes(field) && sealed.has(`${id}\0${field}`)) {
          goes.push({ id, field });
          facts.push(["-", id, field, value]);
        } else stays.push({ id, field });
      }
    }
    const title = typeof it.fields.title === "string" ? it.fields.title : undefined;
    return {
      it,
      facts,
      item: { id: it.id, type: it.type, ...(title ? { title } : {}) },
      goes,
      stays: stays.filter((s) => !(s.id === it.id && s.field === "forgotten")),
      links: links.map((l) => ({ id: l.id, type: l.type, from: l.from, to: l.to })),
    };
  };

  return {
    async guard(change) {
      const marks = change.facts.filter(([, , field]) => field === "forgotten");
      if (marks.length && change.header.action !== FORGET) {
        throw new Refused({
          code: CODES.forgotten,
          message: `forgotten is written by ${FORGET} alone, and a forget can't be undone: ${[...new Set(marks.map(([, id]) => id))].join(", ")}.`,
          by,
          detail: marks.map(([, id, field]) => ({ id, field })),
        });
      }
      const places = await sealer.forgottenWrites(change, (ids) => forgotten.has(ids));
      if (places.length) {
        throw new Refused({
          code: CODES.forgotten,
          message: `${[...new Set(places.map((p) => p.id))].join(", ")} ${places.length === 1 ? "is" : "are"} forgotten: ${places.map((p) => p.field).join(", ")} can't be written again.`,
          by,
          detail: places as unknown as Json,
        });
      }
    },

    async after(committed) {
      if (committed.header.action !== FORGET) return;
      const items = committed.facts.filter(([op, , field, value]) => op === "+" && field === "forgotten" && value === true).map(([, id]) => id);
      const pending = new Map((await journal.pendingForgets()).map((p) => [p.item, p.sets]));
      for (const item of items) await finish(item, pending.get(item) ?? []);
    },

    async resume() {
      // A forget begun: its set committed (the item is marked), or never (the row only goes).
      for (const p of await journal.pendingForgets()) {
        const [it] = await graph.get([p.item]);
        if (it?.fields.forgotten === true) await finish(p.item, p.sets);
        else await journal.forgotDone(p.item);
      }
      // An item the log marks forgotten whose key isn't tombstoned yet.
      let after: string | undefined;
      do {
        const page = await journal.forgetSets(FORGET, { limit: LIMIT_MAX, ...(after ? { after } : {}) });
        for (const s of page.items) for (const item of s.items) if (!(await isForgotten(item))) await finish(item, []);
        after = page.next;
      } while (after);
      // A tombstoned key whose values the journal still holds sealed.
      const left: Id[] = [];
      after = undefined;
      do {
        const page = await forgotten.since({ limit: LIMIT_MAX, ...(after ? { after } : {}) });
        const done = await journal.digestedOf(page.items.map((t) => t.id));
        left.push(...page.items.map((t) => t.id).filter((id) => !done.has(id)));
        after = page.next;
      } while (after);
      if (left.length) await digest(left);
    },

    async plan(item) {
      const { it: _it, facts: _facts, ...p } = await plan(item);
      return p;
    },

    async mentions(item, page = {}) {
      const limit = Math.max(1, Math.min(page.limit ?? LIMIT_MAX, LIMIT_MAX));
      const [it] = await graph.get([item]);
      const title = typeof it?.fields.title === "string" && it.fields.title.trim().length >= 3 ? it.fields.title.trim().toLowerCase() : undefined;
      const names = (text: unknown) => typeof text === "string" && (text.includes(item) || (!!title && text.toLowerCase().includes(title)));
      const read = await journal.entries({}, { limit, ...(page.after ? { after: page.after } : {}) });
      // Only each set's reason and basis are opened: the facts aren't read.
      const said = await sealer.open(read.items.flatMap((e) => [
        { id: e.id, field: "reason", value: e.header.reason as Json },
        { id: e.id, field: "authority.basis", value: (e.header.authority?.basis ?? null) as Json },
      ]));
      const items: Mention[] = [];
      for (const [k, e] of read.items.entries()) {
        const reason = Sealer.shown(said[2 * k]!) as unknown;
        const basis = Sealer.shown(said[2 * k + 1]!) as unknown;
        if (!names(reason) && !names(basis)) continue;
        items.push({
          id: e.id,
          seq: e.seq,
          committed: e.committed,
          action: e.header.action,
          actor: e.header.actor.id,
          ...(typeof reason === "string" ? { reason } : {}),
          ...(typeof basis === "string" ? { basis } : {}),
        });
      }
      return { items, read: read.items.length, ...(read.next ? { next: read.next } : {}) };
    },

    async run(input, call) {
      if (call.authority.of !== "human") {
        throw new Refused({ code: CODES.authority, message: `Only a person forgets: an agent asks them, and runs ${FORGET} on their word (authority of "human", the basis saying what they said).`, by });
      }
      const sets = [...new Set(input.sets ?? [])];
      if (sets.length > LIMIT_MAX) throw new Refused({ code: "history.ids", message: `At most ${LIMIT_MAX} sets.`, by });
      const missing: string[] = [];
      for (const s of sets) if (!(await journal.has(s))) missing.push(s);
      if (missing.length) throw new Refused({ code: "history.unknown", message: `Not in the journal: ${missing.join(", ")}.`, by, detail: missing });
      const p = await plan(input.item);
      if (p.it.fields.forgotten === true || (await isForgotten(input.item))) {
        throw new Refused({ code: CODES.forgotten, message: `${input.item} is forgotten already.`, by, detail: [{ id: input.item, field: "forgotten" }] });
      }
      // Kept before the commit, so a crash after it still forgets these sets with the item (resume).
      await journal.forgetting(input.item, sets);
      const had = p.it.fields.forgotten;
      call.write([...p.facts, ...(had !== undefined ? ([["-", input.item, "forgotten", had]] as Fact[]) : []), ["+", input.item, "forgotten", true]]);
      return { item: input.item, fields: p.goes.length, links: p.links.length, sets: sets.length } as Json;
    },
  };
}
