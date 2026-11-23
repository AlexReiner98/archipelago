/**
 * The builder's reads of the map and the exchange, each bounded: pages of
 * LIMIT_MAX with a cursor, or ids given. Nothing here writes.
 */
import type { RunInfo } from "../../spec/agent.ts";
import type { Id } from "../../spec/common.ts";
import type { ExchangeEvent, ExchangeRead } from "../../spec/exchange.ts";
import type { GraphRead, Item } from "../../spec/graph.ts";
import { LIMIT_MAX } from "../../spec/graph.ts";
import { STARTER } from "./model.ts";

/** Every page of a bounded read, up to `most` pages. */
export async function pages<T>(read: (after?: string) => Promise<{ items: T[]; next?: string }>, most = 40): Promise<T[]> {
  const out: T[] = [];
  let p = await read();
  for (let i = 1; ; i++) {
    out.push(...p.items);
    if (!p.next || i >= most) return out;
    p = await read(p.next);
  }
}

export const str = (v: unknown) => (typeof v === "string" ? v : "");

export class Store {
  private graph: GraphRead;
  private exchange: ExchangeRead;
  constructor(graph: GraphRead, exchange: ExchangeRead) {
    this.graph = graph;
    this.exchange = exchange;
  }

  /** Every profile, the closed ones too. */
  profiles(): Promise<Item[]> {
    return pages((after) => this.graph.of("profile", { limit: LIMIT_MAX, ...(after ? { after } : {}) }));
  }

  /** The profile a new map starts with, if this map has it. */
  async starter(all?: Item[]): Promise<Item | undefined> {
    return (all ?? (await this.profiles())).find((p) => p.fields.starter === STARTER);
  }

  /** The ids at the other end of an item's links of one type. */
  async linked(id: Id, type: string, dir: "in" | "out"): Promise<Id[]> {
    const links = await pages((after) => this.graph.links(id, { type, dir }, { limit: LIMIT_MAX, ...(after ? { after } : {}) }));
    return links.map((l) => (dir === "in" ? l.from : l.to));
  }

  /** Items by id, LIMIT_MAX at a time; missing ones left out. */
  async get(ids: Id[]): Promise<Item[]> {
    const out: Item[] = [];
    for (let i = 0; i < ids.length; i += LIMIT_MAX) for (const it of await this.graph.get(ids.slice(i, i + LIMIT_MAX))) if (it) out.push(it);
    return out;
  }

  /** The profiles part of the starter: the person's own, and their versions. */
  async own(all?: Item[]): Promise<{ starter?: Item; own: Item[] }> {
    const ps = all ?? (await this.profiles());
    const starter = await this.starter(ps);
    if (!starter) return { own: [] };
    const parts = new Set(await this.linked(starter.id, "part_of", "in"));
    return { starter, own: ps.filter((p) => parts.has(p.id) && p.fields.status !== "off") };
  }

  /** The node items a profile holds by link. */
  async nodesIn(profile: Id): Promise<Item[]> {
    return (await this.get(await this.linked(profile, "in_profile", "in"))).filter((i) => i.type === "node");
  }

  /** The benches, newest first. */
  async benches(): Promise<Item[]> {
    const all = await pages((after) => this.graph.of("bench", { limit: LIMIT_MAX, ...(after ? { after } : {}) }), 4);
    return all.sort((a, b) => (a.id < b.id ? 1 : -1));
  }

  /** Whether the map has had a run. */
  async anyRun(): Promise<boolean> {
    return (await this.exchange.runs({ limit: 1 })).items.length > 0;
  }

  /** A run's info, from the newest runs. */
  async run(run: string): Promise<RunInfo | undefined> {
    let p = await this.exchange.runs({ limit: LIMIT_MAX });
    for (let i = 0; i < 20; i++) {
      const found = p.items.find((r) => r.run === run);
      if (found || !p.next) return found;
      p = await this.exchange.runs({ limit: LIMIT_MAX, after: p.next });
    }
    return undefined;
  }

  /** A run's events in order. */
  events(run: string): Promise<ExchangeEvent[]> {
    return pages((after) => this.exchange.events(run, { limit: LIMIT_MAX, ...(after ? { after } : {}) }), 200);
  }

  /** The runs a node was said in, newest first, from its latest LIMIT_MAX events. */
  async saidIn(node: string): Promise<Set<string>> {
    const p = await this.exchange.said(node, { limit: LIMIT_MAX });
    return new Set(p.items.filter((e) => e.kind === "say").map((e) => e.run));
  }
}
