/**
 * The record of scoped reads, in memory: the newest `keep`, gone when the
 * plugin unloads. Pure, so it is tested without a runtime.
 */
import type { Cursor, Page, PageRequest, Time } from "../../spec/common.ts";
import { LIMIT_MAX, type ReadFilter, type ReadRecord } from "../../spec/graph.ts";

const matches = (filter: ReadFilter | null | undefined, r: ReadRecord) =>
  (filter?.plugin === undefined || filter.plugin === r.plugin) && (filter?.run === undefined || filter.run === r.run);

/** A page's size: what is asked, from 1 to LIMIT_MAX, 100 when it isn't a number. */
const sizeOf = (limit: unknown) => (typeof limit === "number" && Number.isFinite(limit) ? Math.max(1, Math.min(Math.floor(limit), LIMIT_MAX)) : 100);

export class ReadLog {
  readonly keep: number;
  /** When this record began: nothing from before it is kept. */
  readonly since: Time;
  /** This record's own name, in its ids and cursors: an earlier one's cursor finds nothing here. */
  private readonly name: string;
  private readonly now: () => number;
  /** Oldest first. Their numbers have no gaps. */
  private kept: { n: number; read: ReadRecord }[] = [];
  private n = 0;
  private watchers = new Set<{ filter: ReadFilter | null | undefined; on: (read: ReadRecord) => void }>();
  private readonly failed: (err: unknown) => void;

  constructor(keep: number, failed: (err: unknown) => void = () => {}, now: () => number = Date.now) {
    this.keep = keep;
    this.failed = failed;
    this.now = now;
    this.since = new Date(now()).toISOString();
    this.name = `${now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  }

  get size(): number {
    return this.kept.length;
  }

  /** Records one read, and tells who watches. A watcher that throws is reported, and never fails the read. */
  add(read: Omit<ReadRecord, "id" | "time">): void {
    const n = ++this.n;
    // Frozen: everyone who reads the record is given this one.
    const made: ReadRecord = Object.freeze({
      id: `${this.name}.${n}`,
      time: new Date(this.now()).toISOString(),
      ...read,
      types: Object.freeze([...read.types]) as string[],
      ...(read.actor ? { actor: Object.freeze({ ...read.actor }) } : {}),
    });
    this.kept.push({ n, read: made });
    if (this.kept.length > this.keep) this.kept.shift();
    for (const w of [...this.watchers]) {
      if (!matches(w.filter, made)) continue;
      try {
        w.on(made);
      } catch (err) {
        this.failed(err);
      }
    }
  }

  /** Newest first. A cursor that isn't this record's gives an empty last page. */
  list(filter?: ReadFilter | null, page?: PageRequest | null): Page<ReadRecord> {
    const size = sizeOf(page?.limit);
    const before = page?.after === undefined || page.after === null ? Infinity : this.numberOf(page.after);
    const items: ReadRecord[] = [];
    let last = 0;
    // Numbers have no gaps, so the newest one before the cursor is found by counting.
    const from = Math.min(this.kept.length - 1, before - (this.kept[0]?.n ?? 0) - 1);
    for (let i = from; i >= 0; i--) {
      const { n, read } = this.kept[i]!;
      if (!matches(filter, read)) continue;
      if (items.length === size) return { items, next: `${this.name}.${last}` };
      items.push(read);
      last = n;
    }
    return { items };
  }

  watch(filter: ReadFilter | null | undefined, on: (read: ReadRecord) => void): () => void {
    const w = { filter, on };
    this.watchers.add(w);
    return () => void this.watchers.delete(w);
  }

  /** The number a cursor of this record goes on from; 0, before them all, for any other. */
  private numberOf(after: Cursor): number {
    const m = /^([a-z0-9]+)\.(\d+)$/.exec(String(after));
    return m && m[1] === this.name ? Number(m[2]) : 0;
  }
}
