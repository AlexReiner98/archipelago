/**
 * What the views say about how a plugin reads the map, and about its
 * records. Pure, so it is tested without a page.
 */
import type { ReadRecord } from "../../spec/graph.ts";
import type { PluginDoc } from "../docs/read.ts";

/** The keys that show a plugin every type, unlimited and unrecorded (spec/graph.md). */
export const WIDE = ["graph.read", "graph.watch", "graph.all", "graph.stage"];
const SCOPED = "graph.scoped";

/** Whether a plugin asks for scoped reads. */
export const scoped = (doc: PluginDoc) => doc.inject.some((k) => k.key === SCOPED);

/** How a plugin reads the map, from the keys it injects, in plain words. */
export function accessOf(doc: PluginDoc): string[] {
  if (doc.effectsUnread && !doc.inject.length) return ["It failed to load, so how it reads the map can't be read."];
  const wide = WIDE.filter((w) => doc.inject.some((k) => k.key === w));
  const out: string[] = [];
  if (wide.length) out.push(`It can read every type through ${wide.join(", ")}. Those reads aren't limited or recorded.`);
  if (scoped(doc)) {
    out.push("Its graph.scoped reads are limited to the types granted to it, and recorded.");
    if (wide.length) out.push("That doesn't limit what it reads the other way.");
  }
  if (!wide.length) {
    if (!out.length) out.push("It doesn't ask for a direct way to read the map.");
    out.push("It may still see other types through actions, the exchange or other plugins' capabilities.");
  }
  if (doc.effectsUnread) out.push("Part of it failed to load, so there may be more.");
  return out;
}

/** The ids of the plugins a card holds: a record names a plugin, not a card. */
export const idsOf = (doc: PluginDoc): string[] => doc.ids ?? [doc.id];

/** What a read gave, in words. */
export const outcome = (r: ReadRecord) => (r.ok ? `${r.count} returned` : "refused");

/** The types a read was of: none for a `get` that was refused or found nothing. */
export const typesOf = (r: ReadRecord) => (r.types.length ? r.types.join(", ") : "no types recorded");

/** A run's reads in one line: how many of the ones read, and how many were refused; undefined for none. `more`: there are older ones. */
export function summary(reads: ReadRecord[], more = false): string | undefined {
  if (!reads.length) return undefined;
  const no = reads.filter((r) => !r.ok).length;
  return `${reads.length}${more ? "+" : ""} scoped read${reads.length === 1 && !more ? "" : "s"}${no ? `, ${no}${more ? "+" : ""} refused` : ""}`;
}

/** Several plugins' reads as one list, the newest first. */
export const newest = (lists: ReadRecord[][], limit: number): ReadRecord[] => lists.flat().sort((a, b) => b.time.localeCompare(a.time)).slice(0, limit);
