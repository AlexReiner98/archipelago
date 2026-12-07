/**
 * graph: bounded reads, live watch, the write chain. See graph.md.
 */
import type { ChangeSetId, Committed, Fact, Header, Proposed } from "./changeset.ts";
import type { Actor, Capability, Cursor, Dispose, Id, Json, Page, PageRequest, PluginId, Time } from "./common.ts";
import type { Digest } from "./vault.ts";

/** No read returns more than this many items, whatever it asks for. */
export const LIMIT_MAX = 500;

/** An item: an id, its type, and its other fields. */
export interface Item {
  id: Id;
  type: string;
  fields: Record<string, Json>;
}

/** A link: an item whose `from` and `to` fields are set. */
export interface Link extends Item {
  from: Id;
  to: Id;
}

export type Direction = "out" | "in" | "both";

/** `graph.read`. Every read is bounded: by ids given, or by a page. */
export interface GraphRead {
  /** At most LIMIT_MAX ids. A missing id gives `null` in its place. */
  get(ids: Id[]): Promise<(Item | null)[]>;
  /** Items of one type, in a stable order. */
  of(type: string, page?: PageRequest): Promise<Page<Item>>;
  /** Links at an item, optionally of one link type. */
  links(id: Id, opts: { type?: string; dir: Direction }, page?: PageRequest): Promise<Page<Link>>;
  /** Change sets committed after a cursor, in order. No cursor: from the oldest kept. */
  since(page?: PageRequest): Promise<Page<Committed>>;
  /** Where the graph is now: `since({ after: now() })` returns only what comes next. */
  now(): Promise<Cursor>;
}

/**
 * `graph.all`, edition 12: every item, a page at a time, in the order each
 * was first made. What a checkpoint of the log reads (the history plugin):
 * the whole map at one seq, for a map whose log doesn't reach back to its
 * first change.
 */
export interface GraphAll {
  /** At most LIMIT_MAX items a page, in a stable order. */
  all(page?: PageRequest): Promise<Page<Item>>;
}

/** A refused `graph.scoped` read's code: a type the calling plugin wasn't granted. */
export const TYPE_NOT_GRANTED = "graph.type_not_granted";

/**
 * `graph.scoped`, edition 13: bounded reads of the types granted to the
 * calling plugin, and no others. Its provider holds the grants, and a plugin
 * with none is refused. Exact types only: a base's grant isn't its flavours',
 * and a link's type is granted like any other. A refused read throws
 * `Refused` with the code TYPE_NOT_GRANTED and returns nothing. Every read,
 * refused or not, leaves one record (`graph.reads`).
 */
export interface GraphScoped {
  /**
   * At most LIMIT_MAX ids. A missing id gives `null` in its place. When any
   * item's type isn't granted, the whole read is refused, and the refusal
   * names neither the item nor its type.
   */
  get(ids: Id[]): Promise<(Item | null)[]>;
  /** Items of one granted type, in a stable order. */
  of(type: string, page?: PageRequest): Promise<Page<Item>>;
  /** Links of one granted link type at an item. The type is required. */
  links(id: Id, opts: { type: string; dir: Direction }, page?: PageRequest): Promise<Page<Link>>;
}

/** One read made through `graph.scoped`, refused or not. Never an item's id or contents. */
export interface ReadRecord {
  /** The record's own id. */
  id: string;
  time: Time;
  /** The plugin that read, and the actor and run where its context has them. */
  plugin: PluginId;
  actor?: Actor;
  run?: string;
  /** The read that was called: `get`, `of` or `links`. Open: a reader shows one it doesn't know as it is. */
  method: string;
  /** For `of` and `links`, the type asked for. For `get`, the types of the items returned: none when it was refused. */
  types: string[];
  /** How many items or links came back. */
  count: number;
  /** False when the read was refused. */
  ok: boolean;
}

/** Which records. Every key narrows; none means all. */
export interface ReadFilter {
  plugin?: PluginId;
  run?: string;
}

/**
 * `graph.reads`, edition 13: the record of reads made through
 * `graph.scoped`. Its provider keeps the newest, up to a limit of its own.
 * Reading the record leaves none.
 */
export interface GraphReads {
  /**
   * Newest first, at most LIMIT_MAX a page. A cursor goes on to older
   * records whatever was recorded since, and gives an empty last page once
   * no older one is kept.
   */
  list(filter?: ReadFilter, page?: PageRequest): Promise<Page<ReadRecord>>;
  /** Calls `on` with each matching record as it is made. */
  watch(filter: ReadFilter, on: (read: ReadRecord) => void): Dispose;
}

/** What a watcher wants to hear about. Every key narrows; none means all. */
export interface WatchFilter {
  ids?: Id[];
  types?: string[];
  fields?: string[];
  /** Resume after this cursor rather than from now. */
  after?: Cursor;
}

/** `graph.watch`. */
export interface GraphWatch {
  /**
   * Calls `on` with each committed change set that touches the filter, in
   * commit order, after it is applied. With `after`, first catches up from
   * there. Returns the disposer that stops it.
   */
  watch(filter: WatchFilter, on: (change: Committed, cursor: Cursor) => void): Dispose;
}

/**
 * One stage of the write chain. It sees the proposed set and calls `next`
 * to pass it on. A check refuses by throwing `Refused` before calling
 * `next` (the schema plugin). A record acts after `next` returns, so it only
 * sees what was applied (the history plugin). No stage changes the facts: a
 * stage that wants a different change refuses and says what would pass.
 */
export type Stage = (change: Proposed, next: (change: Proposed) => Promise<Committed>) => Promise<Committed>;

/**
 * `graph.stage`. Stages chain in config-tree order of their plugins
 * (`byPosition` in common.ts): the first is outermost, the store is last.
 */
export interface GraphStage {
  /** Adds a stage, as the calling plugin's. */
  stage(run: Stage): Dispose;
}

/** `graph.commit`: the chain's entry. Only the action plugin should be given it. */
export interface GraphCommit {
  /**
   * Sends a change set down the chain to the store. The action plugin fills
   * the header from contexts, not from what callers say: `actor` and `run`
   * from the invoking context, `plugin` from the context that registered the
   * outermost action.
   */
  commit(change: Proposed): Promise<Committed>;
}

/** One kept change set's values to forget: by fact index, and its header's free text. */
export interface ForgetInSet {
  set: ChangeSetId;
  /** Each fact by its index in the set, with the digest the journal holds for it. */
  facts?: [index: number, digest: Digest][];
  reason?: Digest;
  basis?: Digest;
}

/**
 * `graph.forget`, edition 15. The graph keeps its last committed sets
 * whole, in plaintext, for `since` and `watch`; a forget replaces the
 * values named there with the journal's digest of each, so a forgotten
 * value is not kept by the graph either. Given only to the provider of
 * `history.forget` (vault.md). The items themselves need no call: the
 * forget's change set has retracted their content.
 */
export interface GraphForget {
  forget(changes: ForgetInSet[]): Promise<void>;
}

/**
 * `graph.sight` (18): who the caller's reads are for, where sight is
 * enforced (spec/share.md). A plugin that gives what it keeps of the map
 * (a journal, a log) gives it through this, as the graph gives `since`.
 */
export interface GraphSight {
  /** Whether the caller sees less than the whole map: false where nothing is enforced, or for an owner. */
  restricted(): boolean;
  /** Of these ids (at most LIMIT_MAX), those whose item the caller sees now. */
  visible(ids: Id[]): Promise<Id[]>;
}

/** The links through which a reader saw an item: a whole it was part of, or someone it was shared with. */
const REACH = new Set(["part_of", "shared_with"]);

/** The ids whose sight `factsSeen` needs: those the facts touch, and the ends of the links they take away. */
export function idsToSee(facts: readonly Fact[]): Id[] {
  const ids = new Set<Id>();
  for (const [op, id, field, value] of facts) {
    ids.add(id);
    if (op === "-" && (field === "from" || field === "to") && typeof value === "string") ids.add(value);
  }
  return [...ids];
}

/**
 * The facts of one set a reader may have (edition 18): those on items it
 * sees now (`visible`), and on what it saw just before the set took it
 * away. A removed item was seen when the set also removes its `part_of` a
 * whole the reader sees, or its `shared_with` someone the reader sees; a
 * removed link, when the reader is given both its ends. `visible` must
 * answer for every id of `idsToSee(facts)`. A pure function.
 */
export function factsSeen(facts: readonly Fact[], visible: ReadonlySet<Id>): Fact[] {
  const gone = new Map<Id, Record<string, Json>>();
  for (const [op, id, field, value] of facts) {
    if (op !== "-" || visible.has(id)) continue;
    let f = gone.get(id);
    if (!f) gone.set(id, (f = {}));
    f[field] = value;
  }
  const saw = new Set<Id>();
  for (const f of gone.values()) {
    if (REACH.has(f.type as string) && typeof f.from === "string" && typeof f.to === "string" && visible.has(f.to)) saw.add(f.from);
  }
  const given = (id: Id) => visible.has(id) || saw.has(id);
  for (const [id, f] of gone) if (typeof f.from === "string" && typeof f.to === "string" && given(f.from) && given(f.to)) saw.add(id);
  return facts.filter((f) => given(f[1]));
}

/**
 * A set's header as a reader given only some of its facts has it (edition
 * 18): its reason and its basis say why, in words that may name what the
 * reader doesn't see, so they are left out. Who, when, by which plugin and
 * action stay. A pure function.
 */
export function headerSeen<H extends Header>(header: H): H {
  const { basis: _, ...authority } = header.authority;
  return { ...header, reason: "", authority };
}

/** The context keys this file defines, and what each one is. */
export interface Capabilities {
  "graph.read": GraphRead;
  "graph.watch": GraphWatch;
  "graph.stage": GraphStage;
  "graph.commit": GraphCommit;
  "graph.all": GraphAll;
  "graph.scoped": GraphScoped;
  "graph.reads": GraphReads;
  "graph.forget": GraphForget;
  "graph.sight": GraphSight;
}

export const capabilities: Capability[] = [
  { key: "graph.read", since: 1, doc: "Bounded reads of items, links and committed change sets." },
  { key: "graph.watch", since: 1, doc: "Each committed change set touching a filter, in order, resumable from a cursor." },
  { key: "graph.stage", since: 1, doc: "Adds a check or record stage to the write chain." },
  { key: "graph.commit", since: 1, doc: "Sends a change set (changeset format, edition 1) down the write chain; all or nothing." },
  { key: "graph.all", since: 12, doc: "Every item, a bounded page at a time, in the order each was first made: what a checkpoint of the log reads." },
  { key: "graph.scoped", since: 13, doc: "Bounded reads of the types granted to the calling plugin; any other is refused, and each read is recorded." },
  { key: "graph.reads", since: 13, doc: "The record of reads made through graph.scoped, newest first in bounded pages, and live: never an item's id or contents." },
  { key: "graph.forget", since: 15, doc: "Replaces forgotten values in the change sets the graph keeps for since and watch with their digests." },
  { key: "graph.sight", since: 18, doc: "Whether the caller's reads are restricted, and which of some ids it sees: for a plugin giving what it keeps of the map." },
];
