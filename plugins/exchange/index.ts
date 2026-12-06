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
import type { Dispose, Json, Page, PageRequest } from "../../spec/common.ts";
import { Refused } from "../../spec/common.ts";
import type { ActionRegister } from "../../spec/action.ts";
import type { Sealed, VaultForget, VaultSeal } from "../../spec/vault.ts";
import { CODES } from "../../spec/vault.ts";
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

/** The action that forgets a run (its events, and its key where they are sealed). */
export const FORGET_RUN = "exchange.forget";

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
  /** Records an event; `done` once it is kept (written, with a journal), false when it isn't (its run is forgotten). */
  append(e: NewEvent): { event: ExchangeEvent; done: Promise<boolean> };
  events(run: RunId, page?: PageRequest): Promise<Page<ExchangeEvent>>;
  /** A node's events, newest first; with `keep`, only those of the runs it keeps. */
  said(node: string, page?: PageRequest, keep?: (run: RunId) => boolean): Promise<Page<ExchangeEvent>>;
  /** Drops every run whose last event is before `before` (ms since 1970), whole; gives the runs dropped. */
  prune(before: number): Promise<RunId[]>;
  /** Forgets a run for good: its events gone, and any it sends later not kept. */
  forget(run: RunId): Promise<void>;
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

  /** Runs forgotten: their events are not kept. */
  private readonly forgotten = new Set<RunId>();

  append(e: NewEvent) {
    if (this.forgotten.has(e.run)) {
      const seq = e.seq ?? (this.runs.get(e.run)?.length ?? 0) + 1;
      return { event: { ...e, seq, id: e.id ?? `${e.run}:${seq}` }, done: Promise.resolve(false) };
    }
    return { event: this.add(e), done: Promise.resolve(true) };
  }

  async forget(run: RunId) {
    this.forgotten.add(run);
    this.drop(new Set([run]));
  }

  async events(run: RunId, page?: PageRequest) {
    return pageOf(this.runs.get(run) ?? [], page);
  }

  async said(node: string, page?: PageRequest, keep?: (run: RunId) => boolean) {
    const list = [...(this.byNode.get(node) ?? [])].reverse();
    return pageOf(keep ? list.filter((e) => keep(e.run)) : list, page);
  }

  async prune(before: number) {
    return this.drop(expired(this.summaries, before));
  }

  private drop(gone: Set<RunId>): RunId[] {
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
 * How a journal seals each event's content with its run's own key, so
 * forgetting the run (destroying the key) makes it unreadable wherever the
 * journal is kept, backups too. Made from `vault.seal` and `vault.forget`
 * (`runSealer`); a test may give its own.
 */
export interface RunSealer {
  /** Seals one event's content under its run's key; undefined when the run is forgotten. */
  seal(run: RunId, content: Json): Promise<Sealed | undefined>;
  /** Opens contents, in order: the content, or undefined where its run is forgotten or it doesn't open. At most LIMIT_MAX. */
  open(items: { run: RunId; value: Sealed }[]): Promise<(Json | undefined)[]>;
  /** Destroys the run's key, for good. */
  forget(run: RunId): Promise<void>;
}

/** The id a run's key is kept under in the vault: never an item's. */
export const runKeyId = (run: RunId): string => `run:${run}`;

/** A RunSealer over the vault: each run's key under `run:<run>`, field `exchange.event`. */
export function runSealer(seal: VaultSeal, forget: VaultForget): RunSealer {
  const FIELD = "exchange.event";
  return {
    async seal(run, content) {
      try {
        const [s] = await seal.seal([{ id: runKeyId(run), field: FIELD, value: content }]);
        return s;
      } catch (err) {
        if ((err as { refusal?: { code?: string } }).refusal?.code === CODES.forgotten) return undefined;
        throw err;
      }
    },
    async open(items) {
      if (!items.length) return [];
      const out = await seal.open(items.map((i) => ({ id: runKeyId(i.run), field: FIELD, value: i.value })));
      return out.map((o) => ("value" in o ? o.value : undefined));
    },
    async forget(run) {
      await forget.forget([runKeyId(run)]);
    },
  };
}

/** What of an event is sealed: what was said and done, and the begin's run (its title, task, checkout). */
const CONTENT = ["text", "act", "detail"] as const;

/** An event as a line keeps it: its content under `$s` when sealed. */
type Kept = Omit<ExchangeEvent, (typeof CONTENT)[number]> & Partial<Pick<ExchangeEvent, (typeof CONTENT)[number]>> & { $s?: Sealed };

function contentOf(e: ExchangeEvent): Json | undefined {
  const c: { [k: string]: Json } = {};
  for (const k of CONTENT) if (e[k] !== undefined) c[k] = e[k] as Json;
  return Object.keys(c).length ? c : undefined;
}

function withoutContent(e: ExchangeEvent): Kept {
  const out = { ...e } as Kept;
  for (const k of CONTENT) delete out[k];
  return out;
}

/**
 * The record in a journal file. Memory holds, per event, where its line is
 * (its first byte and its length) and its seq; per run and per node, its
 * events' numbers in order; and each run's summary. Events are read back
 * from the file a page at a time.
 *
 * With a `RunSealer`, each event's content (`text`, `act`, `detail`) is
 * sealed with its run's key before it is written, and opened as a page is
 * read; a line from before is read as it is. An event of a run whose key is
 * forgotten is not kept.
 */
export class FileLog implements Record {
  readonly file: string;
  readonly order = new Set<RunId>();
  /** Event numbers per run, in seq order, and per node, oldest first. */
  readonly runs = new Map<RunId, number[]>();
  readonly byNode = new Map<string, number[]>();
  private readonly summaries = new Map<RunId, RunSummary>();
  /** Per run, the seq the last event appended was given: written or still queued. */
  private readonly seqOf = new Map<RunId, number>();
  /** Runs forgotten while this runs: their events are not kept. */
  private readonly forgotten = new Set<RunId>();
  /** Per event, by its number: where its line starts, how long it is (newline left out), its seq. */
  private at: number[] = [];
  private len: number[] = [];
  private seqs: number[] = [];
  /** Per event, by its number: its run. */
  private runOf: RunId[] = [];
  /** The file's length: every line indexed is written. */
  private size = 0;
  private queue: Promise<unknown> = Promise.resolve();

  /** How a line is kept: as it is, or sealed with the store's key (`recordCodec`). */
  private readonly codec: LineCodec;
  private readonly sealer: RunSealer | undefined;

  constructor(file: string, codec: LineCodec = PLAIN, sealer?: RunSealer) {
    this.file = file;
    this.codec = codec;
    this.sealer = sealer;
  }

  /** Runs `fn` once everything queued before it is done, and holds what is queued after until it is. */
  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.queue.then(fn);
    this.queue = p.catch(() => {});
    return p;
  }

  /** A run's summary sees an event: its order among runs, its begins, its end, its last time. */
  private see(e: ExchangeEvent): void {
    this.order.delete(e.run);
    this.order.add(e.run);
    const s = this.summaries.get(e.run) ?? new RunSummary();
    s.see(e);
    this.summaries.set(e.run, s);
  }

  /** Indexes an event at its line's place. */
  private place(e: Pick<ExchangeEvent, "run" | "seq" | "node">, at: number, len: number): void {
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
  }

  /** An event as the record gives it: a seq and an id even on a line from before they were written. */
  private complete(e: ExchangeEvent, seq: number): ExchangeEvent {
    const s = e.seq ?? seq;
    return { ...e, seq: s, id: e.id ?? `${e.run}:${s}` };
  }

  /**
   * Streams the file in, a line at a time. A missing file is an empty
   * record. A sealed begin is opened after, a page at a time, and each
   * run's summary is made from its begins and ends in order.
   */
  async load(): Promise<void> {
    const { createReadStream } = await import("node:fs");
    const { stat } = await import("node:fs/promises");
    try {
      await stat(this.file);
    } catch {
      return;
    }
    /** Per run, its begins and ends in order (a sealed begin opened later), and its last time. */
    const marks = new Map<RunId, { kind: "begin" | "end"; time: string; detail?: Json; sealed?: Sealed }[]>();
    const last = new Map<RunId, string>();
    let at = 0;
    let rest = Buffer.alloc(0);
    const take = (line: Buffer, start: number) => {
      const text = line.toString("utf8");
      if (!text.trim()) return;
      const raw = eventNow(JSON.parse(this.codec.decode(text)) as ExchangeEvent) as Kept;
      const seq = raw.seq ?? (this.runs.get(raw.run)?.length ?? 0) + 1;
      this.place({ run: raw.run, seq, ...(raw.node ? { node: raw.node } : {}) }, start, line.length);
      this.seqOf.set(raw.run, seq);
      this.order.delete(raw.run);
      this.order.add(raw.run);
      if (raw.kind === "begin" || raw.kind === "end") {
        const m = marks.get(raw.run) ?? [];
        m.push({ kind: raw.kind, time: raw.time, ...(raw.$s ? { sealed: raw.$s } : raw.detail !== undefined ? { detail: raw.detail } : {}) });
        marks.set(raw.run, m);
      }
      last.set(raw.run, raw.time);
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
    // The sealed begins, opened a page at a time: a run's title, task and checkout are sealed with it.
    const sealed = [...marks].flatMap(([run, list]) => list.filter((m) => m.sealed).map((m) => ({ run, m })));
    if (sealed.length && !this.sealer) throw new Error(`${this.file} holds sealed events, and this exchange has no vault to open them`);
    for (let i = 0; i < sealed.length; i += LIMIT_MAX) {
      const part = sealed.slice(i, i + LIMIT_MAX);
      const opened = await this.sealer!.open(part.map(({ run, m }) => ({ run, value: m.sealed! })));
      part.forEach(({ m }, j) => {
        const c = opened[j] as { detail?: Json } | undefined;
        if (c?.detail !== undefined) m.detail = c.detail;
      });
    }
    for (const run of this.order) {
      const s = new RunSummary();
      for (const m of marks.get(run) ?? []) s.see({ run, seq: 0, id: "", direction: "from_agent", kind: m.kind, time: m.time, ...(m.detail !== undefined ? { detail: m.detail } : {}) });
      s.see({ run, seq: 0, id: "", direction: "from_agent", kind: "", time: last.get(run)! });
      this.summaries.set(run, s);
    }
  }

  info(run: RunId): RunInfo | undefined {
    return this.summaries.get(run)?.info();
  }

  /**
   * Appends an event: numbered and summarised at once, so the runs and a
   * person's filter know it; sealed, written and indexed once the queue
   * reaches it. `done` says whether it was kept: not when its run is forgotten.
   */
  append(e: NewEvent) {
    const seq = e.seq ?? (this.seqOf.get(e.run) ?? 0) + 1;
    this.seqOf.set(e.run, seq);
    const event: ExchangeEvent = { ...e, seq, id: e.id ?? `${e.run}:${seq}` };
    if (this.forgotten.has(e.run)) return { event, done: Promise.resolve(false) };
    this.see(event);
    const done = this.exclusive(async () => {
      let kept: Kept = event;
      const content = this.sealer ? contentOf(event) : undefined;
      if (content !== undefined) {
        const sealed = await this.sealer!.seal(event.run, content);
        if (!sealed) {
          this.forgotten.add(event.run);
          if (!this.runs.has(event.run)) {
            this.order.delete(event.run);
            this.summaries.delete(event.run);
          }
          return false;
        }
        kept = { ...withoutContent(event), $s: sealed };
      }
      const line = Buffer.from(this.codec.encode(JSON.stringify(kept)) + "\n", "utf8");
      const { appendFile } = await import("node:fs/promises");
      await appendFile(this.file, line);
      this.place(event, this.size, line.length - 1);
      this.size += line.length;
      return true;
    });
    return { event, done };
  }

  /** Events by their numbers, read back from the file, one open for them all, their content opened. Only inside `exclusive`. */
  private async read(numbers: number[]): Promise<ExchangeEvent[]> {
    if (!numbers.length) return [];
    const { open } = await import("node:fs/promises");
    const fh = await open(this.file, "r");
    const out: (Kept & { seq: number; id: string })[] = [];
    try {
      for (const n of numbers) {
        const buf = Buffer.alloc(this.len[n]!);
        await fh.read(buf, 0, buf.length, this.at[n]!);
        out.push(this.complete(eventNow(JSON.parse(this.codec.decode(buf.toString("utf8"))) as ExchangeEvent), this.seqs[n]!) as Kept & { seq: number; id: string });
      }
    } finally {
      await fh.close();
    }
    const sealed = out.filter((e) => e.$s);
    if (!sealed.length) return out as ExchangeEvent[];
    if (!this.sealer) throw new Error(`${this.file} holds sealed events, and this exchange has no vault to open them`);
    const opened = await this.sealer.open(sealed.map((e) => ({ run: e.run, value: e.$s! })));
    sealed.forEach((e, i) => {
      delete e.$s;
      Object.assign(e, (opened[i] ?? {}) as object);
    });
    return out as ExchangeEvent[];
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

  /** Drops the runs last heard from before `before`, when the prune's turn comes: a run heard from since is kept. */
  prune(before: number) {
    return this.exclusive(() => this.without(() => expired(this.summaries, before)));
  }

  /** Forgets a run: its key destroyed (with a sealer), then its lines out of the file, and anything more it sends is not kept. */
  forget(run: RunId) {
    this.forgotten.add(run);
    return this.exclusive(async () => {
      await this.sealer?.forget(run);
      await this.without(() => new Set([run]));
      this.order.delete(run);
      this.summaries.delete(run);
    });
  }

  /**
   * Writes the file again without the runs `which` names (beside it, then
   * moved over it), and the index with it. Only inside `exclusive`, so no
   * write or read is under way meanwhile; nothing is indexed that isn't
   * written. Lines are copied as they are, so a sealed line stays sealed.
   */
  private async without(which: () => Set<RunId>): Promise<RunId[]> {
    const gone = which();
    if (![...gone].some((r) => this.runs.has(r))) return [];
    const { open, rename, rm } = await import("node:fs/promises");
    const count = this.at.length;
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
    this.len = kept.map((n) => this.len[n]!);
    this.seqs = kept.map((n) => this.seqs[n]!);
    this.runOf = kept.map((n) => this.runOf[n]!);
    this.at = at;
    this.size = pos;
    const remap = (list: number[]) => list.map((n) => moved.get(n)).filter((n): n is number => n !== undefined);
    const dropped: RunId[] = [];
    for (const [run, list] of this.runs) {
      const next = remap(list);
      if (next.length) this.runs.set(run, next);
      else {
        this.runs.delete(run);
        this.order.delete(run);
        this.summaries.delete(run);
        dropped.push(run);
      }
    }
    for (const [node, list] of this.byNode) {
      const next = remap(list);
      if (next.length) this.byNode.set(node, next);
      else this.byNode.delete(node);
    }
    return dropped;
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
      // At rest, with the vault's seal and forget: each run's content sealed with its own key (at-rest.ts).
      const sealing = key && ctx.fiber.inject.includes("vault.seal") && ctx.fiber.inject.includes("vault.forget");
      const sealer = sealing ? runSealer(ctx.get<VaultSeal>("vault.seal"), ctx.get<VaultForget>("vault.forget")) : undefined;
      const file = new FileLog(config.journal, key ? recordCodec(key.key, "exchange.jsonl", config.journal) : PLAIN, sealer);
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
        // Streamed once kept: an event of a forgotten run goes nowhere.
        if (!(await done)) return event;
        for (const w of [...watchers]) {
          if (!matches(w.filter, event)) continue;
          try {
            w.on(event);
          } catch (err) {
            ctx.runtime.report(ctx.fiber, err);
          }
        }
        return event;
      },
    }));

    // Forgetting a run, where the map declares actions: on a person's word, theirs only on a shared map.
    if (ctx.fiber.inject.includes("action.register")) {
      ctx.get<ActionRegister>("action.register").register({
        name: FORGET_RUN,
        title: "Forget an agent run for good",
        doc:
          "On a person's word only (authority of human, else exchange.authority). Everything the run's events said (prompts, tool input and output, replies, its title, task and checkout) goes from the exchange; where it is sealed, its key is destroyed, so no copy of the journal (a backup) opens it again. Anything more the run sends is not kept. On a run with the fact person, only that person may. The one thing here that can't be undone; the map's items and change sets are untouched.",
        input: { type: "object", properties: { run: { type: "string" } }, required: ["run"], additionalProperties: false },
        output: { type: "object", properties: { forgotten: { type: "string" } } },
        async run(input, call) {
          const run = (input as { run: string }).run;
          if (call.authority.of !== "human") {
            throw new Refused({ code: "exchange.authority", message: `Only a person forgets a run: an agent asks them, and runs ${FORGET_RUN} on their word (authority of "human").`, by: { plugin: "exchange" } });
          }
          const info = record.info(run);
          if (!info) throw new Refused({ code: "exchange.unknown", message: `${run} is not a run the exchange keeps.`, by: { plugin: "exchange" } });
          const owner = personOf(info);
          if (owner && call.caller.actor?.id !== `person:${owner}`) {
            throw new Refused({ code: "exchange.not_yours", message: "This run is another person's: only the person who began it can forget it.", by: { plugin: "exchange" } });
          }
          await record.forget(run);
          return { forgotten: run };
        },
      });
    }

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
