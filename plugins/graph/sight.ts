/**
 * Change sets as one reader may have them, where sight is enforced
 * (plugins/share): only the facts on items the reader sees, so a page that
 * follows the map through `since`, `watch` or the journal never hears of an
 * item it can't read.
 *
 * An item that is gone can't be read any more, so whether the reader saw it
 * is told from the set itself (spec/graph.ts `factsSeen`). A set left with
 * no facts is left out whole.
 */
import type { Id, Page } from "../../spec/common.ts";
import type { Committed } from "../../spec/changeset.ts";
import { factsSeen, headerSeen, idsToSee, LIMIT_MAX, type Item } from "../../spec/graph.ts";

/** The items of these ids as the reader sees them: null for one it can't. A sighted `graph.read.get`. */
export type Seen = (ids: Id[]) => Promise<readonly (Item | null)[]>;

/** One set, given only the facts on what the reader sees (`visible`) or saw just before it went (spec `factsSeen`); given in part, without its reason (spec `headerSeen`). */
export function only(c: Committed, visible: ReadonlySet<Id>): Committed {
  const facts = factsSeen(c.facts, visible);
  return facts.length === c.facts.length ? c : { ...c, header: headerSeen(c.header), facts };
}

/** The ids of these that the reader sees, read a bounded page at a time. */
export async function visibleOf(ids: readonly Id[], seen: Seen): Promise<Set<Id>> {
  const want = [...new Set(ids)];
  const visible = new Set<Id>();
  for (let i = 0; i < want.length; i += LIMIT_MAX) {
    const part = want.slice(i, i + LIMIT_MAX);
    const got = await seen(part);
    got.forEach((it, j) => it && visible.add(part[j]!));
  }
  return visible;
}

/** These sets as the reader may have them: each with only what it sees, and those left empty dropped. */
export async function sighted(sets: readonly Committed[], seen: Seen): Promise<Committed[]> {
  const visible = await visibleOf(sets.flatMap((c) => idsToSee(c.facts)), seen);
  return sets.map((c) => only(c, visible)).filter((c) => c.facts.length > 0);
}

/** A page of sets as the reader may have them: the cursor still moves past the sets left out. */
export async function sightedPage(page: Page<Committed>, seen: Seen): Promise<Page<Committed>> {
  return { ...page, items: await sighted(page.items, seen) };
}
