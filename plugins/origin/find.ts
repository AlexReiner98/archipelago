/** What finds an item's origin in the journal and in a run's events. Pure. */
import type { Committed } from "../../spec/changeset.ts";
import type { Id, Json } from "../../spec/common.ts";
import type { ExchangeEvent } from "../../spec/exchange.ts";

/** The most change sets read to find what made an item. */
export const JOURNAL_MAX = 1000;
/** The most of a run's events read to find a call. */
export const EVENTS_MAX = 10_000;

/** A change set, as `history.list` gives it. */
export type JournalEntry = Committed;

/**
 * The set that first made an item, from all the sets that touch it, newest
 * first. A new type isn't a making, and neither is an undo that put the item
 * back: when that is all there is, what made it isn't in the journal.
 */
export function firstMade(item: Id, newestFirst: readonly JournalEntry[]): JournalEntry | undefined {
  let made: JournalEntry | undefined;
  for (const e of newestFirst) {
    const of = (op: "+" | "-") => e.facts.some((f) => f[0] === op && f[1] === item && f[2] === "type");
    if (of("+") && !of("-")) made = e;
  }
  return made?.header.undoes ? undefined : made;
}

const isObject = (v: unknown): v is Record<string, Json> => !!v && typeof v === "object" && !Array.isArray(v);

/**
 * The item and the change a call's result names, as an adapter keeps it: text,
 * or blocks of text. What the map said after the result, past a blank line,
 * is not read.
 */
export function resultIn(output: Json | undefined): { id: Id; change: string } | undefined {
  if (Array.isArray(output)) {
    for (const block of output) {
      const found = isObject(block) ? resultIn(block.text) : undefined;
      if (found) return found;
    }
    return undefined;
  }
  if (isObject(output)) return Array.isArray(output.content) ? resultIn(output.content) : undefined;
  if (typeof output !== "string") return undefined;
  let result: unknown;
  try {
    result = JSON.parse(output.split("\n\n")[0]!);
  } catch {
    return undefined;
  }
  if (!isObject(result)) return undefined;
  // Through the act tool, the action's output is inside.
  const id = isObject(result.output) ? result.output.id : result.id;
  return typeof id === "string" && typeof result.change === "string" ? { id, change: result.change } : undefined;
}

/**
 * Whether an event is the call that made the item in this change: a
 * `remember`, or on an older map a `tell` (or `act` with `mcp.tell`). It
 * worked, and its result names both. A change's id is only a map's own, so
 * neither id is enough alone.
 */
export function isTell(e: ExchangeEvent, item: Id, change: string): boolean {
  if (e.kind !== "act" || e.act?.kind !== "tool" || e.act.ok === false) return false;
  // A harness names the tool its own way: `tool:mcp__archipelago__remember`.
  const tool = /^tool:(?:.*__)?(remember|tell|act)$/.exec(e.place ?? "")?.[1];
  if (!tool || (tool === "act" && !(isObject(e.act.input) && e.act.input.action === "mcp.tell"))) return false;
  const named = resultIn(e.act.output);
  return named?.id === item && named.change === change;
}
