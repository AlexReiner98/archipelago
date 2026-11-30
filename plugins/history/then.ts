/**
 * What the Then view says, pure (view.ts draws it): the points the quick
 * picks stand for, a value in a few words, a diff's count by kind, and a
 * change set as its steps.
 */
import type { Fact } from "../../spec/changeset.ts";
import type { Id, Json } from "../../spec/common.ts";
import type { Difference } from "./journal.ts";

/** The quick picks for `from`: an hour ago, the start of today (local), a week ago. */
export type Quick = "hour" | "today" | "week";

/** The ISO instant a quick pick stands for, at `now` (ms). */
export function pickAt(pick: Quick, now: number): string {
  if (pick === "hour") return new Date(now - 3_600_000).toISOString();
  if (pick === "week") return new Date(now - 7 * 86_400_000).toISOString();
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.toISOString();
}

/** A value in at most `n` characters; ∅ for none. */
export function shown(v: Json | undefined, n = 60): string {
  if (v === undefined || v === null) return "∅";
  const s = typeof v === "string" ? v : JSON.stringify(v);
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

/** How many items of a page were made, changed and gone. */
export function counts(items: readonly Pick<Difference, "change">[]): { made: number; changed: number; gone: number } {
  const out = { made: 0, changed: 0, gone: 0 };
  for (const x of items) out[x.change]++;
  return out;
}

/** The mark a difference is drawn with. */
export const MARK: Record<Difference["change"], string> = { made: "+", changed: "~", gone: "−" };

/** One thing a change set did, to one item or link. */
export interface Step {
  /** An item made, changed or taken away; a link made or taken away. A link's fields changed are a `set` too. */
  kind: "made" | "set" | "gone" | "linked" | "unlinked";
  id: Id;
  /** Its type and title, when this step gave them or took them away. */
  type?: string;
  title?: string;
  /** For `linked` and `unlinked`: the link's ends. */
  from?: Id;
  to?: Id;
  /** Each field it changed; not `type`, or a link's ends where it made or cut the link. */
  fields: { field: string; before?: Json; after?: Json }[];
}

/** The marks a step is drawn with. */
export const STEP_MARK: Record<Step["kind"], string> = { made: "+", set: "~", gone: "−", linked: "+", unlinked: "−" };

/**
 * A change set as its steps, in the order they were made, read from its
 * facts alone, so any set reads this way: a batch (`items.batch`), one
 * edit, an undo. A step ends where the facts turn to another item, or take
 * back a value the step itself gave. So two edits of one item in a row
 * read as one step unless the second changes what the first gave, and an
 * item made as part of another reads as two, the item then its link.
 */
export function steps(facts: readonly Fact[]): Step[] {
  const parts: { id: Id; had: Map<string, Json>; has: Map<string, Json> }[] = [];
  for (const [op, id, field, value] of facts) {
    let p = parts.at(-1);
    if (!p || p.id !== id || (op === "-" && p.has.has(field))) parts.push((p = { id, had: new Map(), has: new Map() }));
    (op === "+" ? p.has : p.had).set(field, value);
  }
  const out: Step[] = [];
  for (const { id, had, has } of parts) {
    const made = has.has("type") && !had.has("type");
    const gone = had.has("type") && !has.has("type");
    const whole = made ? has : gone ? had : undefined;
    const text = (field: string) => {
      const v = has.get(field) ?? had.get(field);
      return typeof v === "string" ? { [field]: v } : {};
    };
    const link = whole !== undefined && typeof whole.get("from") === "string" && typeof whole.get("to") === "string";
    const fields: Step["fields"] = [];
    for (const field of new Set([...had.keys(), ...has.keys()])) {
      const before = had.get(field), after = has.get(field);
      if ((whole && (field === "type" || (link && (field === "from" || field === "to")))) || JSON.stringify(before) === JSON.stringify(after)) continue;
      fields.push({ field, ...(before !== undefined ? { before } : {}), ...(after !== undefined ? { after } : {}) });
    }
    if (!whole && !fields.length) continue;
    out.push({
      kind: made ? (link ? "linked" : "made") : gone ? (link ? "unlinked" : "gone") : "set",
      id,
      ...(whole ? text("type") : {}),
      ...text("title"),
      ...(link ? { ...text("from"), ...text("to") } : {}),
      fields,
    });
  }
  return out;
}

/** What the items of some steps are called, where the steps say: their last title. */
export function called(all: readonly Step[]): Map<Id, string> {
  const out = new Map<Id, string>();
  for (const s of all) if (s.title !== undefined) out.set(s.id, s.title);
  return out;
}

/** The ids some steps name, their links' ends included. */
export const named = (all: readonly Step[]): Id[] => [...new Set(all.flatMap((s) => [s.id, ...(s.from ? [s.from] : []), ...(s.to ? [s.to] : [])]))];
