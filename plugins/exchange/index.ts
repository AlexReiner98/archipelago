/**
 * The exchange plugin: one event per say, refusal and act, kept and streamed.
 * Provides exchange.append, exchange.read and exchange.watch (spec/exchange.md).
 *
 * Without a journal (a test, a page), events are kept in memory (`Log`).
 * When `config.journal` names a file, events are appended to it as JSON
 * lines (sealed records, from the at-rest entry: plugins/vault/records.ts)
 * and read back on load, so the record outlives a restart, and memory
 * keeps no event at all (`FileLog`): only where each one's line is, which
 * runs and nodes it belongs to, and each run's summary (its begins merged,
 * its end, its last time). A page of events is read back from the file, a
 * line at a time. Loading streams the file the same way. So the heap holds
 * an index of the record, never the record: a hosted map's journal of
 * 180,000 events (300 MB) is a few MB of it.
 *
 * Runs are kept for `config.keepDays` (90 by default) after their last
 * event, then dropped whole (`prune`), on load and every hour: the record
 * of what passed with agents is not kept for good.
 *
 * Edition 17: exchange.person, the record as one person sees it on a map
 * several people share: only the runs whose fact `person` is theirs.
 */
import type { RunId, RunInfo } from "../../spec/agent.ts";
import type { Dispose, Page, PageRequest } from "../../spec/common.ts";
import type {
  ExchangeAppend,
  ExchangeEvent,
  ExchangeFilter,
  ExchangePerson,
  ExchangeRead,
  ExchangeWatch,
} from "../../spec/exchange.ts";
import { LIMIT_MAX } from "../../spec/graph.ts";
import type { Context, Plugin } from "../../runtime/core.ts";
import { eventNow } from "../graph/renamed.ts";
import { keyOf } from "../vault/at-rest.ts";
import { PLAIN, recordCodec, type LineCodec } from "../vault/records.ts";

export interface ExchangeConfig {
  /** A file to keep events in, one JSON object per line. Node only. */
  journal?: string;
  /**
   * How many days a run is kept after its last event (default KEEP_DAYS).
   * Older runs are dropped whole, on load and every hour. 0 keeps every run for good.
   */
  keepDays?: number;
}

/** How many days a run is kept after its last event, unless the config says otherwise. */
export const KEEP_DAYS = 90;

type Watcher = { filter: ExchangeFilter; on: (event: ExchangeEvent) => void };
type NewEvent = Omit<ExchangeEvent, "id" | "seq"> & Partial<Pick<ExchangeEvent, "id" | "seq">>;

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

/** Pages a list by index; the cursor is the index to start at. */
function pageOf<T>(list: T[], page?: PageRequest): Page<T> {
  const start = page?.after ? Number(page.after) : 0;
  const end = start + limitOf(page);
  const items = list.slice(start, end);
  return end < list.length ? { items, next: String(end) } : { items };
}

/** What the plugin needs of a record, in memory or in a file. */
interface Record {
  readonly order: Set<RunId>;
  info(run: RunId): RunInfo | undefined;
  /** Records an event; `done` once it is kept (written, with a journal). */
  append(e: NewEvent): { event: ExchangeEvent; done: Promise<void> };
  events(run: RunId, page?: PageRequest): Promise<Page<ExchangeEvent>>;
  /** A node's events, newest first; with `keep`, only those of the runs it keeps. */
  said(node: string, page?: PageRequest, keep?: (run: RunId) => boolean): Promise<Page<ExchangeEvent>>;
  /** Drops every run whose last event is before `before` (ms since 1970), whole; gives the runs dropped. */
  prune(before: number): Promise<RunId[]>;
}

/** The person a run is, by its fact `person` (spec/exchange.ts, ExchangePerson); undefined for a run with none. */
export function personOf(info: RunInfo | undefined): string | undefined {
  const p = info?.facts?.person;
  return typeof p === "string" && p ? p : undefined;
}

/** A run's summary as its events arrive: begins merged, the first's start, an end after the last begin, the last time. */
class RunSummary {
  private merged: RunInfo | undefined;
  private started: string | undefined;
  private ended: string | undefined;
  private last: string | undefined;
  see(e: ExchangeEvent): void {
    if (e.kind === "begin" && e.detail) {
      const d = e.detail as unknown as RunInfo;
      if (!this.merged) this.started = d.started;
      this.merged = Object.assign({}, this.merged, d);
      this.ended = undefined;
    } else if (e.kind === "end" && this.merged) this.ended = e.time;
    this.last = e.time;
  }
  /** When it was last heard from, in ms; NaN when never. */
  get lastMs(): number {
    return this.last ? Date.parse(this.last) : NaN;
  }
  info(): RunInfo | undefined {
    if (!this.merged) return undefined;
    return { ...this.merged, started: this.started!, ...(this.ended ? { ended: this.ended } : {}), ...(this.last ? { last: this.last } : {}) };
  }
}

/** The record in memory, for a map with no journal. */
export class Log implements Record {
  /** Events per run, in seq order. */
  readonly runs = new Map<RunId, ExchangeEvent[]>();
  /** Runs by their last event: the one that acted last is last. */
  readonly order = new Set<RunId>();
  /** Events per node, oldest first. */
  readonly byNode = new Map<string, ExchangeEvent[]>();
  private readonly summaries = new Map<RunId, RunSummary>();

  add(e: NewEvent): ExchangeEvent {
    let list = this.runs.get(e.run);
    if (!list) {
      list = [];
      this.runs.set(e.run, list);
    }
    this.order.delete(e.run);
    this.order.add(e.run);
    const seq = e.seq ?? list.length + 1;
    const event: ExchangeEvent = { ...e, seq, id: e.id ?? `${e.run}:${seq}` };
    list.push(event);
    if (event.node) {
      const n = this.byNode.get(event.node) ?? [];
      n.push(event);
      this.byNode.set(event.node, n);
    }
    const s = this.summaries.get(e.run) ?? new RunSummary();
    s.see(event);
    this.summaries.set(e.run, s);
    return event;
  }

  /**
   * A run as its `begin` events recorded it: a later one says more (a
   * title, its task) and keeps when the first began. With its end if one
   * came after its last begin: a run that begins again (a server restart)
   * is open again.
   */
  info(run: RunId): RunInfo | undefined {
    return this.summaries.get(run)?.info();
  }

  append(e: NewEvent) {
    return { event: this.add(e), done: Promise.resolve() };
  }

  async events(run: RunId, page?: PageRequest) {
    return pageOf(this.runs.get(run) ?? [], page);
  }

  async said(node: string, page?: PageRequest, keep?: (run: RunId) => boolean) {
    const list = [...(this.byNode.get(node) ?? [])].reverse();
    return pageOf(keep ? list.filter((e) => keep(e.run)) : list, page);
  }

  async prune(before: number) {
    const gone = expired(this.summaries, before);
    if (!gone.size) return [];
    for (const run of gone) {
      this.runs.delete(run);
      this.order.delete(run);
      this.summaries.delete(run);
    }
    for (const [node, list] of this.byNode) {
      const kept = list.filter((e) => !gone.has(e.run));
      if (kept.length) this.byNode.set(node, kept);
      else this.byNode.delete(node);
    }
    return [...gone];
  }
}

/** The runs last heard from before `before` (ms). */
function expired(summaries: Map<RunId, RunSummary>, before: number): Set<RunId> {
  const gone = new Set<RunId>();
  for (const [run, s] of summaries) if (s.lastMs < before) gone.add(run);
  return gone;
}

/**
 * The record in a journal file. Memory holds, per event, where its line is
 * (its first byte and its length) and its seq; per run and per node, its
 * events' numbers in order; and each run's summary. Events are read back
 * from the file a page at a time.
 */
export class FileLog implements Record {
  readonly file: string;
  readonly order = new Set<RunId>();
  /** Event numbers per run, in seq order, and per node, oldest first. */
  readonly runs = new Map<RunId, number[]>();
  readonly byNode = new Map<string, number[]>();
  private readonly summaries = new Map<RunId, RunSummary>();
  /** Per event, by its number: where its line starts, how long it is (newline left out), its seq. */
  private at: number[] = [];
  private len: number[] = [];
  private seqs: number[] = [];
  /** Per event, by its number: its run. */
  private runOf: RunId[] = [];
  /** Where the next line goes, counted as each is queued, so a line's place is known before it is written. */
  private size = 0;
  /** How many events, and bytes, are in the file now: those queued and not yet written come after. */
  private written = 0;
  private writtenSize = 0;
  private queue: Promise<unknown> = Promise.resolve();

  /** How a line is kept: as it is, or sealed with the store's key (`recordCodec`). */
  private readonly codec: LineCodec;

  /** Runs `fn` once everything queued before it is done, and holds what is queued after until it is. */
  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.queue.then(fn);
    this.queue = p.catch(() => {});
    return p;
  }

  constructor(file: string, codec: LineCodec = PLAIN) {
    this.file = file;
    this.codec = codec;
  }

  /** Indexes an event at its line's place. */
  private index(e: ExchangeEvent, at: number, len: number): void {
    const n = this.at.length;
    this.at.push(at);
    this.len.push(len);
    this.seqs.push(e.seq);
    this.runOf.push(e.run);
    const list = this.runs.get(e.run) ?? [];
    list.push(n);
    this.runs.set(e.run, list);
    if (e.node) {
      const byNode = this.byNode.get(e.node) ?? [];
      byNode.push(n);
      this.byNode.set(e.node, byNode);
    }
    this.order.delete(e.run);
    this.order.add(e.run);
    const s = this.summaries.get(e.run) ?? new RunSummary();
    s.see(e);
    this.summaries.set(e.run, s);
  }

  /** An event as the record gives it: a seq and an id even on a line from before they were written. */
  private complete(e: ExchangeEvent, seq: number): ExchangeEvent {
    const s = e.seq ?? seq;
    return { ...e, seq: s, id: e.id ?? `${e.run}:${s}` };
  }

  /** Streams the file in, a line at a time. A missing file is an empty record. */
  async load(): Promise<void> {
    const { createReadStream } = await import("node:fs");
    const { stat } = await import("node:fs/promises");
    try {
      await stat(this.file);
    } catch {
      return;
    }
    let at = 0;
    let rest = Buffer.alloc(0);
    const take = (line: Buffer, start: number) => {
      const text = line.toString("utf8");
      if (!text.trim()) return;
      const raw = eventNow(JSON.parse(this.codec.decode(text)) as ExchangeEvent);
      this.index(this.complete(raw, (this.runs.get(raw.run)?.length ?? 0) + 1), start, line.length);
    };
    for await (const chunk of createReadStream(this.file) as AsyncIterable<Buffer>) {
      const buf = rest.length ? Buffer.concat([rest, chunk]) : chunk;
      let from = 0;
      for (let nl = buf.indexOf(10, from); nl !== -1; nl = buf.indexOf(10, from)) {
        take(buf.subarray(from, nl), at + from);
        from = nl + 1;
      }
      at += from;
      rest = Buffer.from(buf.subarray(from));
    }
    if (rest.length) take(rest, at);
    this.size = at + rest.length;
    this.written = this.at.length;
    this.writtenSize = this.size;
  }

  info(run: RunId): RunInfo | undefined {
    return this.summaries.get(run)?.info();
  }

  /** Appends an event: indexed at once, its bytes written once the queue reaches it. */
  append(e: NewEvent) {
    const seq = e.seq ?? (this.runs.get(e.run)?.length ?? 0) + 1;
    const event: ExchangeEvent = { ...e, seq, id: e.id ?? `${e.run}:${seq}` };
    const line = Buffer.from(this.codec.encode(JSON.stringify(event)) + "\n", "utf8");
    this.index(event, this.size, line.length - 1);
    this.size += line.length;
    const done = this.exclusive(async () => {
      const { appendFile } = await import("node:fs/promises");
      await appendFile(this.file, line);
      this.written++;
      this.writtenSize += line.length;
    });
    return { event, done };
  }

  /** Events by their numbers, read back from the file, one open for them all. Only inside `exclusive`. */
  private async read(numbers: number[]): Promise<ExchangeEvent[]> {
    if (!numbers.length) return [];
    const { open } = await import("node:fs/promises");
    const fh = await open(this.file, "r");
    try {
      const out: ExchangeEvent[] = [];
      for (const n of numbers) {
        const buf = Buffer.alloc(this.len[n]!);
        await fh.read(buf, 0, buf.length, this.at[n]!);
        out.push(this.complete(eventNow(JSON.parse(this.codec.decode(buf.toString("utf8"))) as ExchangeEvent), this.seqs[n]!));
      }
      return out;
    } finally {
      await fh.close();
    }
  }

  // A page is read in the queue, after the writes before it and never during a prune.
  events(run: RunId, page?: PageRequest) {
    return this.exclusive(async () => {
      const p = pageOf(this.runs.get(run) ?? [], page);
      return { ...p, items: await this.read(p.items) };
    });
  }

  said(node: string, page?: PageRequest, keep?: (run: RunId) => boolean) {
    return this.exclusive(async () => {
      const list = [...(this.byNode.get(node) ?? [])].reverse();
      const p = pageOf(keep ? list.filter((n) => keep(this.runOf[n]!)) : list, page);
      return { ...p, items: await this.read(p.items) };
    });
  }

  /**
   * Drops the runs last heard from before `before`: the file is written
   * again without their lines (beside it, then moved over it), and the index
   * with it. In the queue, so no write or read is under way meanwhile. An
   * event appended while it copies is indexed past the old end and written
   * after it, so it is moved along with the end. Which runs are old is
   * decided when the prune's turn comes: a run heard from since is kept.
   */
  prune(before: number) {
    return this.exclusive(async () => {
      const gone = expired(this.summaries, before);
      if (!gone.size) return [];
      const { open, rename, rm } = await import("node:fs/promises");
      // What the file holds now; what is indexed past it is written after this.
      const count = this.written;
      const oldSize = this.writtenSize;
      const tmp = `${this.file}.prune`;
      /** Old number to new, for the events kept, and each kept one's new place. */
      const moved = new Map<number, number>();
      const at: number[] = [];
      let pos = 0;
      const from = await open(this.file, "r");
      const to = await open(tmp, "w");
      try {
        const chunks: Buffer[] = [];
        let held = 0;
        for (let n = 0; n < count; n++) {
          if (gone.has(this.runOf[n]!)) continue;
          const buf = Buffer.alloc(this.len[n]! + 1);
          await from.read(buf, 0, this.len[n]!, this.at[n]!);
          buf[this.len[n]!] = 10;
          moved.set(n, at.length);
          at.push(pos);
          pos += buf.length;
          chunks.push(buf);
          held += buf.length;
          if (held >= 1 << 20) {
            await to.write(Buffer.concat(chunks));
            chunks.length = 0;
            held = 0;
          }
        }
        if (chunks.length) await to.write(Buffer.concat(chunks));
        await to.sync();
      } finally {
        await from.close();
        await to.close();
      }
      try {
        await rename(tmp, this.file);
      } catch (err) {
        await rm(tmp, { force: true });
        throw err;
      }
      // From here to the end nothing awaits: the index is moved in one go.
      const kept = [...moved.keys()];
      const writtenKept = kept.length;
      for (let n = count; n < this.at.length; n++) {
        moved.set(n, at.length);
        at.push(this.at[n]! - oldSize + pos);
        kept.push(n);
      }
      this.len = kept.map((n) => this.len[n]!);
      this.seqs = kept.map((n) => this.seqs[n]!);
      this.runOf = kept.map((n) => this.runOf[n]!);
      this.at = at;
      this.size = this.size - oldSize + pos;
      this.written = writtenKept;
      this.writtenSize = pos;
      const remap = (list: number[]) => list.map((n) => moved.get(n)).filter((n): n is number => n !== undefined);
      for (const [run, list] of this.runs) {
        const next = remap(list);
        if (next.length) this.runs.set(run, next);
        else {
          this.runs.delete(run);
          this.order.delete(run);
          this.summaries.delete(run);
        }
      }
      for (const [node, list] of this.byNode) {
        const next = remap(list);
        if (next.length) this.byNode.set(node, next);
        else this.byNode.delete(node);
      }
      return [...gone].filter((r) => !this.runs.has(r));
    });
  }

  /** How many events it indexes. */
  get count(): number {
    return this.at.length;
  }
}

const exchange: Plugin<ExchangeConfig> = {
  id: "exchange",
  about: "Keeps everything said to agents and everything they do, in order.",
  category: "system",
  async apply(ctx: Context, config: ExchangeConfig = {}) {
    let record: Record;
    if (config.journal) {
      const key = await keyOf(ctx, "exchange.jsonl", config.journal);
      const file = new FileLog(config.journal, key ? recordCodec(key.key, "exchange.jsonl", config.journal) : PLAIN);
      await file.load();
      record = file;
    } else record = new Log();
    const watchers = new Set<Watcher>();

    // Runs older than keepDays go, now and every hour.
    const days = config.keepDays ?? KEEP_DAYS;
    if (days > 0) {
      const prune = () => record.prune(Date.now() - days * 86_400_000);
      await prune();
      ctx.effect(() => {
        const every = setInterval(() => void prune().catch((err) => ctx.runtime.report(ctx.fiber, err)), 3_600_000);
        every.unref?.();
        return () => clearInterval(every);
      });
    }

    ctx.provide<ExchangeAppend>("exchange.append", () => ({
      async append(e) {
        const { event, done } = record.append(e);
        for (const w of [...watchers]) {
          if (!matches(w.filter, event)) continue;
          try {
            w.on(event);
          } catch (err) {
            ctx.runtime.report(ctx.fiber, err);
          }
        }
        await done;
        return event;
      },
    }));

    ctx.provide<ExchangeRead>("exchange.read", () => ({
      async runs(page) {
        const infos = [...record.order]
          .reverse()
          .map((r) => record.info(r))
          .filter((r): r is RunInfo => !!r);
        return pageOf(infos, page);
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

    // Edition 17: one person's runs only. A run is theirs by its fact `person`, read when each is asked for.
    const theirs = (person: string) => (run: RunId) => !!person && personOf(record.info(run)) === person;
    ctx.provide<ExchangePerson>("exchange.person", (_caller, from) => ({
      async runs(person, page) {
        const mine = theirs(person);
        const infos = [...record.order]
          .reverse()
          .filter(mine)
          .map((r) => record.info(r))
          .filter((r): r is RunInfo => !!r);
        return pageOf(infos, page);
      },
      async events(person, run, page) {
        return theirs(person)(run) ? record.events(run, page) : { items: [] };
      },
      async said(person, node, page) {
        return record.said(node, page, theirs(person));
      },
      watch(person, filter, on): Dispose {
        const mine = theirs(person);
        return from.effect(() => {
          const w = { filter, on: (e: ExchangeEvent) => (mine(e.run) ? on(e) : undefined) };
          watchers.add(w);
          return () => watchers.delete(w);
        });
      },
    }));
  },
};

export default exchange;
