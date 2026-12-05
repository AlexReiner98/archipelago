/**
 * What stands on what, between the Plugins view's cards: pure, so it is
 * tested without a page. A card stands on the plugins it uses (it injects
 * what they provide, docs' `uses`) and on the plugins whose slots it fills
 * (a part stands on the plugin that declared its slot). Turning a plugin off stops every
 * card that stands on it, and the ones that stand on those.
 */
import type { EntryDoc, PluginDoc } from "../docs/read.ts";
import { needed, ROOTS, standsOn } from "../docs/cards.ts";

export { needed, ROOTS, standsOn };

const isOff = (d: PluginDoc) => !!d.entries?.length && d.entries.every((e) => e.off);

/** The running cards that stop when `id` is turned off: every one that stands on it, however far down. */
export function stops(id: string, all: PluginDoc[]): string[] {
  const on = new Map(all.map((d) => [d.id, standsOn(d, all)]));
  const out = new Set<string>();
  let edge = [id];
  while (edge.length) {
    const next: string[] = [];
    for (const d of all) {
      if (d.id === id || out.has(d.id) || isOff(d)) continue;
      if (on.get(d.id)!.some((x) => edge.includes(x))) out.add(d.id), next.push(d.id);
    }
    edge = next;
  }
  return [...out].sort();
}

/** What `switch.set` takes to turn a card on or off: its entries, by the runtime each is in. */
export function plan(entries: EntryDoc[], on: boolean): { page: string[]; server: string[]; on: boolean } {
  const ids = (side: string) => entries.filter((e) => e.side === side).map((e) => e.id);
  return { page: ids("page"), server: ids("server"), on };
}

/** A type no plugin defines now, as `schema.untyped` gives it: the plugin that last defined it, and how many items hold it. */
export interface Untyped {
  type: string;
  plugin?: string;
  base?: string;
  /** When it was last seen defined. */
  seen?: string;
  items: number;
  more?: boolean;
}

/** What a card leaves on the graph without its type, now that it is off: the untyped kinds its plugins defined last. */
export function leftBy(doc: PluginDoc, untyped: readonly Untyped[]): Untyped[] {
  const ids = new Set([doc.id, ...(doc.parts ?? []), ...(doc.entries ?? []).map((e) => e.id)]);
  return untyped.filter((u) => u.plugin !== undefined && ids.has(u.plugin));
}

/** How many items a card's kinds hold, from the counts on its card; `more` when one was past its page. */
export function holds(doc: PluginDoc): { items: number; more: boolean; kinds: string[] } {
  const kinds = (doc.types ?? []).filter((t) => t.count);
  return { items: kinds.reduce((s, t) => s + (t.count ?? 0), 0), more: kinds.some((t) => t.more), kinds: kinds.map((t) => t.name) };
}

/**
 * The untyped kinds no card answers for: the plugin that last defined them is
 * not loaded at all (deleted, or never added here), or none was ever seen
 * defining them. No card's switch can bring them back, so the Plugins view
 * shows them in a list of their own.
 */
export function orphans(untyped: readonly Untyped[], all: readonly PluginDoc[]): Untyped[] {
  return untyped.filter((u) => !all.some((d) => leftBy(d, [u]).length));
}

/**
 * The orphans in two lists, since they mean different things. `gone`: the
 * plugin that last defined the kind is not loaded. `never`: no plugin was
 * seen defining it here. A loaded plugin may keep such items as its own
 * records without defining a type for them (the words plugin's `node`, the
 * loaded plugin's `loaded`), or they may be older than the schema's memory
 * of who defined what. Nothing on the map tells those two apart.
 */
export function splitOrphans(untyped: readonly Untyped[], all: readonly PluginDoc[]): { gone: Untyped[]; never: Untyped[] } {
  const o = orphans(untyped, all);
  return { gone: o.filter((u) => u.plugin !== undefined), never: o.filter((u) => u.plugin === undefined) };
}
