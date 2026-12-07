/**
 * Conditions on fields (spec/share.md, "Conditions"): a grant's and a
 * rule's `when`, read, checked and said in words. One module for the server
 * and the page, so a condition means the same in an action, a rule and the
 * Share panel; reads test the same conditions in SQL (`share_when`, in
 * index.ts), and `test/share.test.ts` holds the two alike.
 *
 * `{ "amount": { "<": 10000 }, "status": "draft", "maker": "$me" }`: every
 * key must hold. A key is a field of the item; on acting also `input.<name>`,
 * a field of the action's input; on acting and writing also `links.<type>`,
 * how many links of that type lead from the item, and `$check`, a condition a
 * plugin registered in code (`share.condition`). A value is a literal, `$me`
 * (an actor the person is or acts as) or `$my.<field>` (that field of the
 * person, a list taken as each of its values).
 */
import type { Id, Json } from "../../spec/common.ts";
import { OPS, type Grant, type Op, type When } from "../../spec/share.ts";

/** Where a condition is tested: reading (SQL, fields only), acting (an action's input and its target), writing (a rule). */
export type Where = "read" | "act" | "rule";

/** What a condition is tested against. */
export interface World {
  /** The item's fields; undefined when there is no item (an action with no target). */
  fields?: Record<string, Json> | undefined;
  /** Who the person is or acts as: their id, their groups and roles, the people they act for. */
  me: Id[];
  /** The fields of the people among `me`, for `$my.<field>`. */
  my: Record<string, Json>[];
  /** The action's input, for `input.<name>`. */
  input?: Json;
  /** How many links of a type lead from the item, for `links.<type>`. */
  links?: (type: string) => number | Promise<number>;
  /** A condition registered in code, by name, for `$check`. */
  check?: (name: string) => boolean | Promise<boolean>;
}

const FIELD = /^[A-Za-z_][\w-]*$/;
const isObj = (v: unknown): v is Record<string, Json> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The `$check` names of a condition: one name or a list. */
export const checksOf = (when: When | undefined): string[] => {
  const c = when?.$check;
  return typeof c === "string" ? [c] : Array.isArray(c) ? c.filter((x): x is string => typeof x === "string") : [];
};

/** What is wrong with a condition, in words, for `where`; undefined when it is right. */
export function whenWrong(when: unknown, where: Where): string | undefined {
  if (when === undefined) return undefined;
  if (!isObj(when)) return "when is an object of fields and what each must be, such as { \"amount\": { \"<\": 10000 } }.";
  for (const [k, v] of Object.entries(when)) {
    if (k === "$check") {
      if (where === "read") return "A condition written in code ($check) applies to acting and writing, never to seeing.";
      const names = typeof v === "string" ? [v] : Array.isArray(v) ? v : [];
      if (!names.length || names.some((n) => typeof n !== "string" || !/^[a-z][\w-]*\.[\w.-]+$/.test(n))) return "$check names a condition a plugin registered, such as books.within_limit, or a list of them.";
      continue;
    }
    const [head, rest] = k.includes(".") ? [k.slice(0, k.indexOf(".")), k.slice(k.indexOf(".") + 1)] : ["", k];
    if (head === "input") {
      if (where !== "act") return `${k}: input.<name> is the action's input, so only a grant of an action may test it.`;
    } else if (head === "links") {
      if (where === "read") return `${k}: counting links is for acting and writing; on seeing, a condition names fields only.`;
    } else if (head) return `${k}: a condition names a field of the item (such as amount), input.<name> or links.<type>.`;
    if (!FIELD.test(rest)) return `${k}: a field is a name of letters, digits and _.`;
    const ops = isObj(v) ? Object.entries(v) : [["=", v] as [string, Json]];
    if (!ops.length) return `${k}: say what it must be, such as { "<": 10000 }.`;
    for (const [op, want] of ops) {
      if (!OPS.includes(op as Op)) return `${k}: ${op} isn't a test here; one of ${OPS.join(" ")}.`;
      const ref = typeof want === "string" && want.startsWith("$") ? want : undefined;
      if (ref && ref !== "$me" && !/^\$my\.[A-Za-z_][\w-]*$/.test(ref)) return `${k}: ${ref} isn't known; a value may be $me or $my.<field>.`;
      if (op === "in" && !Array.isArray(want) && !ref) return `${k}: in takes a list, or $my.<field>.`;
      if (op !== "in" && isObj(want)) return `${k}: ${op} takes a value, not an object.`;
    }
  }
  return undefined;
}

/** The values a condition's value stands for: `$me`, `$my.<field>` (each of a list), a list, or itself. */
function values(want: Json, w: World): Json[] {
  if (typeof want === "string" && want === "$me") return w.me;
  if (typeof want === "string" && want.startsWith("$my.")) {
    const f = want.slice(4);
    return w.my.flatMap((m) => (m[f] === undefined || m[f] === null ? [] : Array.isArray(m[f]) ? (m[f] as Json[]) : [m[f]!]));
  }
  return Array.isArray(want) ? want : [want];
}

/** JSON alike: numbers by value, the rest by their text with keys in order. */
function same(a: Json, b: Json): boolean {
  if (typeof a === "number" && typeof b === "number") return a === b;
  const canon = (v: Json): string => (isObj(v) ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k]!)}`).join(",")}}` : Array.isArray(v) ? `[${v.map(canon).join(",")}]` : JSON.stringify(v));
  return canon(a) === canon(b);
}

function test1(got: Json | undefined, op: string, want: Json, w: World): boolean {
  if (got === undefined || got === null) return op === "!=";
  const vs = values(want, w);
  if (op === "=" || op === "in") return vs.some((v) => same(got, v));
  if (op === "!=") return !vs.some((v) => same(got, v));
  return vs.some((v) => {
    if (!((typeof got === "number" && typeof v === "number") || (typeof got === "string" && typeof v === "string"))) return false;
    return op === "<" ? got < v : op === "<=" ? got <= v : op === ">" ? got > v : got >= v;
  });
}

/** Whether every key of `when` holds. An empty or absent condition holds. */
export async function holds(when: When | undefined, w: World): Promise<boolean> {
  if (!when) return true;
  for (const [k, v] of Object.entries(when)) {
    if (k === "$check") {
      for (const name of checksOf(when)) if (!w.check || !(await w.check(name))) return false;
      continue;
    }
    let got: Json | undefined;
    if (k.startsWith("input.")) got = isObj(w.input) ? w.input[k.slice(6)] : undefined;
    else if (k.startsWith("links.")) got = w.links && w.fields ? await w.links(k.slice(6)) : undefined;
    else got = w.fields?.[k];
    const ops = isObj(v) ? Object.entries(v) : [["=", v] as [string, Json]];
    for (const [op, want] of ops) if (!test1(got, op, want, w)) return false;
  }
  return true;
}

/** A number as a person reads it: 10,000. */
const num = (v: Json) => (typeof v === "number" ? v.toLocaleString("en") : typeof v === "string" ? v : JSON.stringify(v));
const valueWords = (v: Json): string =>
  v === "$me" ? "you" : typeof v === "string" && v.startsWith("$my.") ? `your ${v.slice(4)}` : Array.isArray(v) ? v.map(num).join(", ") : num(v);

/**
 * A condition in words: "amount under 10,000 and status is draft". `names`
 * gives the words a plugin registered for each `$check`.
 */
export function sayWhen(when: When | undefined, names: Record<string, string> = {}): string {
  if (!when) return "";
  const parts: string[] = [];
  for (const [k, v] of Object.entries(when)) {
    if (k === "$check") {
      for (const n of checksOf(when)) parts.push(names[n] ?? `${n} holds`);
      continue;
    }
    const links = k.startsWith("links.") ? k.slice(6) : undefined;
    const field = links ? `${links} links` : k.startsWith("input.") ? `the ${k.slice(6)} given` : k;
    const ops = isObj(v) ? Object.entries(v) : [["=", v] as [string, Json]];
    for (const [op, want] of ops) {
      const val = valueWords(want);
      if (links && op === "<") parts.push(`fewer than ${val} ${links} links`);
      else if (links && op === ">=") parts.push(`at least ${val} ${links} links`);
      else
        parts.push(
          op === "="
            ? Array.isArray(want) ? `${field} is one of ${val}` : `${field} is ${val}`
            : op === "!="
            ? `${field} isn't ${val}`
            : op === "<"
            ? `${field} under ${val}`
            : op === "<="
            ? `${field} at most ${val}`
            : op === ">"
            ? `${field} over ${val}`
            : op === ">="
            ? `${field} at least ${val}`
            : `${field} is one of ${val}`,
        );
    }
  }
  return parts.length <= 1 ? (parts[0] ?? "") : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

const CAN: Record<string, string> = { see: "can see", add: "can add to", edit: "can edit", share: "can share" };

/**
 * What one grant gives, in words: "can see any invoice when amount under
 * 10,000", "may run books.approve on any invoice". `names` gives the words of
 * conditions plugins wrote in code; `itemName` the name of the item it is on,
 * where the reader may know it.
 */
export function sayGrant(g: Grant, names: Record<string, string> = {}, itemName?: string): string {
  const on = g.on as { item?: string; kind?: string } | undefined;
  const what = on?.kind ? `any ${on.kind}` : on?.item ? `${itemName ? `“${itemName}”` : "one item"} and what is in it` : "";
  const head = CAN[g.can] ? `${CAN[g.can]} ${what}` : `may run ${g.can.endsWith(".*") ? `every ${g.can.slice(0, -2)} action` : g.can}${what ? ` on ${what}` : ""}`;
  return g.when && Object.keys(g.when).length ? `${head} when ${sayWhen(g.when, names)}` : head;
}
