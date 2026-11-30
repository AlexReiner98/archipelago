/**
 * items.batch, the parts that need no plugin: what a step looks like, the
 * names a batch gives its new items, and the map as it is part way through
 * one. The edits themselves are the single actions' own (index.ts).
 */
import type { JsonSchema } from "../../spec/action.ts";
import type { Fact } from "../../spec/changeset.ts";
import type { Id, Json } from "../../spec/common.ts";
import { Refused } from "../../spec/common.ts";
import type { GraphRead, Item } from "../../spec/graph.ts";
import type { FieldDef } from "../../spec/types.ts";

/** The most steps one batch takes. */
export const BATCH_MAX = 100;

/** An item an earlier step of the batch makes, by the name that step gave it. An object, so it is never taken for an id, which is always a string. */
export type Ref = { new: string };
export type Fields = Record<string, Json>;

/** One step: the single action it does, with that action's input. Exactly one key. */
export interface Step {
  create?: { as?: string; type: string; title: string; fields?: Fields; part_of?: Id | Ref };
  set?: { id: Id | Ref; fields: Fields };
  link?: { type: string; from: Id | Ref; to: Id | Ref; fields?: Fields };
  unlink?: { id: Id };
}
export const KINDS = ["create", "set", "link", "unlink"] as const;
export type Kind = (typeof KINDS)[number];

const id = (description: string): JsonSchema => ({
  type: ["string", "object"],
  description: `${description} Its id, or { "new": "<name>" } for one an earlier step makes.`,
  properties: { new: { type: "string" } },
  required: ["new"],
  additionalProperties: false,
});
const step = (properties: JsonSchema, required: string[]): JsonSchema => ({ type: "object", properties, required, additionalProperties: false });
const fields: JsonSchema = { type: "object", description: 'As in the single action. An id field also takes { "new": "<name>" }.' };

export const INPUT: JsonSchema = {
  type: "object",
  properties: {
    steps: {
      type: "array",
      minItems: 1,
      maxItems: BATCH_MAX,
      description: 'In order, each one of create, set, link or unlink: [{ "create": { "as": "plan", "type": "work", "title": "Plan" } }, { "link": { "type": "part_of", "from": { "new": "plan" }, "to": "i_…" } }].',
      items: step(
        {
          create: step({ as: { type: "string", description: "A name later steps use for this item, as { \"new\": \"<name>\" }." }, type: { type: "string" }, title: { type: "string" }, fields, part_of: id("An item it is part of.") }, ["type", "title"]),
          set: step({ id: id("The item or link to change."), fields }, ["id", "fields"]),
          link: step({ type: { type: "string" }, from: id("The item it goes from."), to: id("The item it goes to."), fields }, ["type", "from", "to"]),
          unlink: step({ id: { type: "string", description: "The link's id." } }, ["id"]),
        },
        [],
      ),
    },
  },
  required: ["steps"],
  additionalProperties: false,
};

export const OUTPUT: JsonSchema = {
  type: "object",
  properties: {
    steps: {
      type: "array",
      description: "One for each step, in order.",
      items: step(
        {
          do: { type: "string", enum: [...KINDS] },
          id: { type: "string", description: "The id of the item or link the step made, changed or took away." },
          as: { type: "string", description: "The name the step gave its item." },
        },
        ["do", "id"],
      ),
    },
  },
  required: ["steps"],
  additionalProperties: false,
};

const refuse = (code: string, message: string): never => {
  throw new Refused({ code: `items.${code}`, message, by: { plugin: "items" } });
};

/** A step's one kind; none or several is refused. */
export function kindOf(s: Step): Kind {
  const kinds = KINDS.filter((k) => s[k] !== undefined);
  if (kinds.length !== 1) refuse("batch_step", `A step does exactly one of ${KINDS.join(", ")}, not ${kinds.join(" and ") || "none"}: make each its own step.`);
  return kinds[0]!;
}

const isRef = (v: Json | undefined): v is Ref => !!v && typeof v === "object" && !Array.isArray(v) && typeof v.new === "string" && Object.keys(v).length === 1;

/** The names a batch's creates give, and the ids they stand for once made. */
export class Names {
  /** Name → the index of the step that gives it. */
  private readonly at = new Map<string, number>();
  private readonly made = new Map<string, Id>();

  /** Takes step `i`'s name before any step runs, so a name used too early is told from one nobody gives. */
  take(name: string, i: number): void {
    if (!name.trim()) refuse("batch_name", "A name can't be empty: give one, or leave `as` out.");
    const first = this.at.get(name);
    if (first !== undefined) refuse("batch_name_twice", `Step ${first + 1} already gives the name ${JSON.stringify(name)}: give this item another.`);
    this.at.set(name, i);
  }

  /** The item step `i` named exists from here on. */
  set(name: string, made: Id): void {
    this.made.set(name, made);
  }

  /** The names later steps can use now, with their ids. */
  ready(): [string, Id][] {
    return [...this.made];
  }

  /** The id that goes where step `i` gave `v`. */
  id(v: Id | Ref, i: number): Id {
    if (typeof v === "string") return v;
    const found = this.made.get(v.new);
    if (found) return found;
    const at = this.at.get(v.new);
    const name = JSON.stringify(v.new);
    if (at === undefined) return refuse("batch_name_unknown", `No step gives the name ${name}. ${this.said()}`);
    if (at === i) return refuse("batch_name_early", `${name} is the item this step itself makes: use it in a later step.`);
    return refuse("batch_name_early", `${name} is made by step ${at + 1}, after this one: move that step before this one.`);
  }

  /** `fields` with each name in an id field made its id; any other field's value is left as it is. */
  fields(given: Fields, defs: Record<string, FieldDef> | undefined, i: number): Fields {
    return Object.fromEntries(Object.entries(given).map(([k, v]) => [k, defs && Object.hasOwn(defs, k) && defs[k]!.kind === "id" && isRef(v) ? this.id(v, i) : v]));
  }

  said(): string {
    const names = this.ready().map(([n]) => JSON.stringify(n));
    return names.length ? `Names given by then: ${names.join(", ")}.` : "No earlier step gives a name: name an item with `as` in its create.";
  }
}

/** The map as it is part way through a batch: what the graph holds, with the batch's facts so far on top. */
export class Draft {
  readonly facts: Fact[] = [];
  private readonly read: GraphRead["get"];
  /** Each item read or changed, its type among its fields; null where there is none. */
  private readonly now = new Map<Id, Fields | null>();

  constructor(read: GraphRead["get"]) {
    this.read = read;
  }

  /** As `graph.read`'s get, the batch's own changes in. */
  readonly get = async (ids: Id[]): Promise<(Item | null)[]> => {
    const want = ids.filter((x) => !this.now.has(x));
    if (want.length) (await this.read(want)).forEach((item, k) => this.now.set(want[k]!, item && { ...item.fields, type: item.type }));
    return ids.map((x) => {
      const now = this.now.get(x);
      if (!now) return null;
      const { type, ...fields } = now;
      return { id: x, type: String(type), fields };
    });
  };

  /** Adds a step's facts. Every item they touch was made by them or read through `get`. */
  add(facts: readonly Fact[]): void {
    for (const [op, at, field, value] of facts) {
      const fields = { ...this.now.get(at) };
      if (op === "+") fields[field] = value;
      else delete fields[field];
      this.now.set(at, Object.keys(fields).length ? fields : null);
    }
    this.facts.push(...facts);
  }
}
