/**
 * The record of refused calls (`action.refusals`, edition 13), in memory:
 * the newest `keep`, gone when the plugin unloads. Pure, so it is tested
 * without a runtime.
 */
import type { RefusalFilter, RefusalRecord } from "../../spec/action.ts";
import type { Page, PageRequest } from "../../spec/common.ts";
import { LIMIT_MAX } from "../../spec/graph.ts";

const matches = (f: RefusalFilter | null | undefined, r: RefusalRecord) =>
  (f?.action === undefined || f.action === r.action) && (f?.by === undefined || f.by === r.refused.by?.plugin);

/** Whose refusals a reader is given: every one, or only those made as `actor` (a reader who doesn't see the whole map). */
export type Whose = string | undefined;
const theirs = (whose: Whose, r: RefusalRecord) => whose === undefined || (r.for ?? r.actor)?.id === whose;

/** A page's size: what is asked, from 1 to LIMIT_MAX, 100 when it isn't a number. */
const sizeOf = (limit: unknown) => (typeof limit === "number" && Number.isFinite(limit) ? Math.max(1, Math.min(Math.floor(limit), LIMIT_MAX)) : 100);

export class RefusalLog {
  readonly keep: number;
  /** This record's own name, in its ids and cursors: an earlier one's cursor finds nothing here. */
  private readonly name = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  /** Oldest first; their numbers have no gaps. */
  private kept: { n: number; r: RefusalRecord }[] = [];
  private n = 0;
  private watchers = new Set<{ filter: RefusalFilter | null | undefined; whose: Whose; on: (r: RefusalRecord) => void }>();

  private readonly failed: (err: unknown) => void;

  constructor(keep: number, failed: (err: unknown) => void = () => {}) {
    this.keep = keep;
    this.failed = failed;
  }

  /** Records one refusal and tells who watches. A watcher that throws is reported, never the caller's failure. */
  add(record: Omit<RefusalRecord, "id" | "time">): void {
    const n = ++this.n;
    const r: RefusalRecord = Object.freeze({ id: `${this.name}.${n}`, time: new Date().toISOString(), ...record });
    this.kept.push({ n, r });
    if (this.kept.length > this.keep) this.kept.shift();
    for (const w of [...this.watchers]) {
      if (!matches(w.filter, r) || !theirs(w.whose, r)) continue;
      try {
        w.on(r);
      } catch (err) {
        this.failed(err);
      }
    }
  }

  /** Newest first. A cursor that isn't this record's gives an empty last page. `whose`: only the refusals made as that actor. */
  list(filter?: RefusalFilter | null, page?: PageRequest | null, whose?: Whose): Page<RefusalRecord> {
    const size = sizeOf(page?.limit);
    let before = Infinity;
    if (page?.after !== undefined && page.after !== null) {
      const m = String(page.after).split(".");
      before = m[0] === this.name && /^\d+$/.test(m[1] ?? "") ? Number(m[1]) : 0;
    }
    const items: RefusalRecord[] = [];
    let last = 0;
    const from = Math.min(this.kept.length - 1, before - (this.kept[0]?.n ?? 0) - 1);
    for (let i = from; i >= 0; i--) {
      const { n, r } = this.kept[i]!;
      if (!matches(filter, r) || !theirs(whose, r)) continue;
      if (items.length === size) return { items, next: `${this.name}.${last}` };
      items.push(r);
      last = n;
    }
    return { items };
  }

  watch(filter: RefusalFilter | null | undefined, on: (r: RefusalRecord) => void, whose?: Whose): () => void {
    const w = { filter, whose, on };
    this.watchers.add(w);
    return () => void this.watchers.delete(w);
  }
}
