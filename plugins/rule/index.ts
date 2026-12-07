/**
 * The rule plugin (spec/share.md, "Rules", edition 20; issue #118): a rule
 * is an item on the map that refuses a change, with its own words. "An
 * invoice over 10,000 needs two approvals."
 *
 * A rule is a record of the flavour `rule`: `applies` (an action, a prefix
 * ending in `*`, or `*` for every change), `on` (one item and its parts, or
 * a kind), `when` (a condition, spec/share.ts `When`) and `says` (its
 * words). A stage on the write chain tests every current rule on every
 * change set: on each item the set touches, as the set would leave it, with
 * its links counted as they would be. One that holds refuses the set with
 * its words. Rules bind everyone, the map's owners too; they never stop a
 * change to rules, so a wrong one can always be stopped.
 *
 * Only the map's owners, and those a grant gives `rule.*` (the admin role),
 * make and change rules (share's check). Each change is one change set,
 * undone like any.
 *
 * Injects graph.read, graph.stage, action.register, types.define,
 * share.condition (conditions are tested as acting tests them).
 */
import type { ActionContext, ActionRegister } from "../../spec/action.ts";
import type { Fact } from "../../spec/changeset.ts";
import type { Id, Json } from "../../spec/common.ts";
import { Refused } from "../../spec/common.ts";
import type { GraphRead, GraphStage, Item, Link } from "../../spec/graph.ts";
import { LIMIT_MAX } from "../../spec/graph.ts";
import { LINKS, type ShareCondition, type When } from "../../spec/share.ts";
import type { FlavourDef, TypesDefine } from "../../spec/types.ts";
import type { Context, Plugin } from "../../runtime/core.ts";
import { applyFacts } from "../graph/index.ts";
import { newId } from "../items/index.ts";
import { sayWhen, whenWrong } from "../share/when.ts";

export const RULE: FlavourDef = {
  name: "rule",
  base: "record",
  doc: "Refuses a change, with its own words.",
  fields: {
    applies: { kind: "text", doc: "The action it applies to, a prefix ending in *, or * for every change." },
    on: { kind: "json", doc: "What it is about: { item: <id> } and its parts, or { kind: <type> }; absent, every item a change touches." },
    when: { kind: "json", doc: "The condition that refuses: { \"amount\": { \">=\": 10000 }, \"links.approved_by\": { \"<\": 2 } }." },
    says: { kind: "text", doc: "Its words, given with the refusal." },
  },
};

const by = { plugin: "rule" };
const refuse = (code: string, message: string): never => {
  throw new Refused({ code, message, by });
};

/** An action's name, a prefix ending in `.*`, or `*`. */
const APPLIES = /^(\*|[a-z][\w-]*(\.[\w-]+)*(\.\*)?)$/;

/** Whether a rule's `applies` covers the action. */
export const covers = (applies: string, action: string) =>
  applies === "*" || applies === action || (applies.endsWith(".*") && action.startsWith(applies.slice(0, -1)));

/** What is wrong with a rule's parts, in words; undefined when they are right. */
export function ruleWrong(r: { applies?: unknown; on?: unknown; when?: unknown; says?: unknown }): string | undefined {
  if (typeof r.says !== "string" || !r.says.trim()) return "A rule says, in words, why it refuses: says.";
  if (typeof r.applies !== "string" || !APPLIES.test(r.applies) || (r.applies !== "*" && !r.applies.includes("."))) return "applies is an action (books.pay), a prefix (books.*), or * for every change.";
  if (r.on !== undefined) {
    const o = r.on as { item?: unknown; kind?: unknown };
    if (typeof r.on !== "object" || r.on === null || Object.keys(r.on).length !== 1 || !((typeof o.item === "string" && o.item) || (typeof o.kind === "string" && o.kind))) {
      return "on is one item, { item: <id> }, or a kind of item, { kind: <type> }.";
    }
  }
  if (r.when === undefined) return "A rule says when it refuses: when, a condition on fields.";
  return whenWrong(r.when, "rule");
}

const rule: Plugin = {
  id: "rule",
  about: "Rules: changes the map refuses, in your own words.",
  category: "system",
  inject: ["graph.read", "graph.stage", "action.register", "types.define", "share.condition"],
  apply(ctx: Context) {
    ctx.get<TypesDefine>("types.define").flavour(RULE);
    const graph = ctx.get<GraphRead>("graph.read");
    const condition = ctx.get<ShareCondition>("share.condition");
    /** Read as the plugin itself, whoever's change it is: a rule binds what its writer can't see too. */
    const own = <R>(fn: () => Promise<R>): Promise<R> => ctx.enter(fn);

    /** Every current rule, a bounded page at a time. */
    const rules = async (): Promise<Item[]> => {
      const out: Item[] = [];
      let after: string | undefined;
      do {
        const page = await own(() => graph.of(RULE.name, { limit: LIMIT_MAX, ...(after ? { after } : {}) }));
        out.push(...page.items.filter((r) => r.fields.status !== "superseded"));
        after = page.next;
      } while (after && out.length < 10 * LIMIT_MAX);
      return out;
    };

    ctx.get<GraphStage>("graph.stage").stage(async (change, next) => {
      const all = (await rules()).filter((r) => typeof r.fields.applies === "string" && covers(r.fields.applies, change.header.action));
      if (!all.length) return next(change);
      const ids = [...new Set(change.facts.map((f) => f[1]))];
      const before = new Map<Id, Record<string, Json>>();
      /** An item's fields as the graph keeps them, its type and ends among them. */
      const fieldsOf = (it: Item) => ({ ...it.fields, type: it.type, ...("from" in it ? { from: (it as Link).from, to: (it as Link).to } : {}) });
      const read = async (want: Id[]) => {
        for (let i = 0; i < want.length; i += LIMIT_MAX) for (const it of await own(() => graph.get(want.slice(i, i + LIMIT_MAX)))) if (it) before.set(it.id, fieldsOf(it));
      };
      await read(ids);
      let after: Map<Id, Record<string, Json> | null>;
      try {
        after = applyFacts(before, change.facts);
      } catch {
        return next(change); // The graph refuses it, in its own words.
      }
      // A change to rules is never stopped by a rule: a wrong one can always be stopped, or undone.
      if (ids.every((id) => [before.get(id)?.type, after.get(id)?.type].includes(RULE.name))) return next(change);
      const who = change.header.actor?.id ?? "";
      /** Links of a type from an item, as the change would leave them: those on the map, give or take the change's. */
      const links = (item: Id) => async (type: string) => {
        const moved = ids.filter((id) => {
          const b = before.get(id);
          const a = after.get(id);
          return (b && b.from === item && b.type === type) || (a && a.from === item && a.type === type);
        });
        const page = await own(() => graph.links(item, { type, dir: "out" }, { limit: LIMIT_MAX }));
        const kept = page.items.filter((l) => !moved.includes(l.id)).length;
        return kept + moved.filter((id) => after.get(id)?.from === item && after.get(id)?.type === type).length;
      };
      const inside = async (item: Id, whole: Id): Promise<boolean> => {
        let at = [item];
        const seen = new Set<Id>();
        for (let d = 0; d < 64 && at.length; d++) {
          if (at.includes(whole)) return true;
          at.forEach((x) => seen.add(x));
          const up: Id[] = [];
          for (const x of at) for (const l of (await own(() => graph.links(x, { type: LINKS.partOf, dir: "out" }, { limit: LIMIT_MAX }))).items) if (!seen.has(l.to)) up.push(l.to);
          at = up;
        }
        return false;
      };
      // What a rule is tested on: each item the change touches, and the item each link it makes or takes away leads from.
      const ends = ids.flatMap((id) => [before.get(id)?.from, after.get(id)?.from]).filter((x): x is Id => typeof x === "string" && !ids.includes(x));
      const more = [...new Set(ends)];
      await read(more);
      for (const id of more) if (before.has(id)) after.set(id, before.get(id)!);
      const tested = [...ids, ...more];
      for (const r of all) {
        const on = r.fields.on as { item?: Id; kind?: string } | undefined;
        for (const id of tested) {
          const fields = after.get(id);
          if (!fields || fields.from !== undefined) continue; // gone, or a link: rules are about items
          if (on?.kind && fields.type !== on.kind) continue;
          if (on?.item && !(await inside(id, on.item))) continue;
          const hit = await condition.holds(r.fields.when as When, { who, action: change.header.action, item: { id, fields }, links: links(id) });
          if (hit) refuse("rule.refused", String(r.fields.says));
        }
      }
      return next(change);
    });

    // ---- Actions: each one change set, undone like any.
    const register = ctx.get<ActionRegister>("action.register");
    const ruleOf = async (id: unknown): Promise<Item> => {
      const [r] = typeof id === "string" ? await graph.get([id]) : [null];
      if (!r || r.type !== RULE.name) refuse("rule.unknown", `${String(id)} is not a rule you can see.`);
      return r!;
    };
    const set = (call: ActionContext, r: Item, k: string, v: Json | undefined) => {
      const was = r.fields[k];
      if (JSON.stringify(was) === JSON.stringify(v)) return;
      call.write([...(was !== undefined ? ([["-", r.id, k, was]] as Fact[]) : []), ...(v !== undefined ? ([["+", r.id, k, v]] as Fact[]) : [])]);
    };
    const PARTS = {
      says: { type: "string", description: "Its words, given with the refusal: An invoice over 10,000 needs two approvals." },
      applies: { type: "string", description: "The action it applies to (books.pay), a prefix (books.*), or * for every change" },
      on: { type: "object", description: "{ item: <id> } and its parts, or { kind: <type> }" },
      when: { type: "object", description: "The condition that refuses" },
    };

    register.register({
      name: "rule.make",
      title: "Make a rule",
      doc: "Makes a rule: a change it applies to, on an item where its condition holds, is refused with its words. It binds everyone, the map's owners too.",
      input: { type: "object", properties: { title: { type: "string" }, ...PARTS }, required: ["says", "applies", "when"] },
      async run(input: { title?: string; says: string; applies: string; on?: Json; when: Json }, call) {
        const wrong = ruleWrong(input);
        if (wrong) refuse("rule.wrong", wrong);
        if (input.on && typeof (input.on as { item?: unknown }).item === "string" && !(await graph.get([(input.on as { item: Id }).item]))[0]) {
          refuse("rule.wrong", `${(input.on as { item: Id }).item} is not an item you can see.`);
        }
        const id = newId();
        call.write([
          ["+", id, "type", RULE.name],
          ["+", id, "title", (input.title ?? "").trim() || input.says.trim()],
          ["+", id, "status", "current"],
          ["+", id, "says", input.says.trim()],
          ["+", id, "applies", input.applies],
          ...(input.on !== undefined ? ([["+", id, "on", input.on]] as Fact[]) : []),
          ["+", id, "when", input.when],
        ]);
        return { rule: id };
      },
    });

    register.register({
      name: "rule.set",
      title: "Change a rule",
      doc: "Changes a rule's words, what it applies to, what it is on, or its condition. on: null takes on away.",
      input: { type: "object", properties: { rule: { type: "string" }, title: { type: "string" }, ...PARTS, on: { type: ["object", "null"] } }, required: ["rule"] },
      async run(input: { rule: Id; title?: string; says?: string; applies?: string; on?: Json; when?: Json }, call) {
        const r = await ruleOf(input.rule);
        const next = {
          says: input.says ?? r.fields.says,
          applies: input.applies ?? r.fields.applies,
          on: input.on === null ? undefined : (input.on ?? r.fields.on),
          when: input.when ?? r.fields.when,
        };
        const wrong = ruleWrong(next);
        if (wrong) refuse("rule.wrong", wrong);
        if (input.title !== undefined && input.title.trim()) set(call, r, "title", input.title.trim());
        set(call, r, "says", String(next.says).trim());
        set(call, r, "applies", next.applies as Json);
        set(call, r, "on", next.on as Json | undefined);
        set(call, r, "when", next.when as Json);
        return { rule: r.id };
      },
    });

    register.register({
      name: "rule.list",
      title: "The rules you can see",
      doc: "The rules you can see, the ones in force first, each in words: what it applies to and when it refuses.",
      input: { type: "object", properties: {} },
      async run() {
        const all = (await graph.of(RULE.name, { limit: LIMIT_MAX })).items;
        const names = condition.titles();
        const words = (r: Item) => {
          const on = r.fields.on as { item?: Id; kind?: string } | undefined;
          const applies = String(r.fields.applies ?? "*");
          const what = applies === "*" ? "Any change" : applies.endsWith(".*") ? `Every ${applies.slice(0, -2)} action` : applies;
          const where = on?.kind ? ` on any ${on.kind}` : on?.item ? " on one item and what is in it" : "";
          const when = sayWhen(r.fields.when as When, names);
          return `${what}${where}${when ? `, when ${when}` : ", always"}`;
        };
        const rows = all.map((r) => ({
          id: r.id,
          says: String(r.fields.says ?? r.fields.title ?? r.id),
          applies: String(r.fields.applies ?? "*"),
          ...(r.fields.on !== undefined ? { on: r.fields.on } : {}),
          when: (r.fields.when ?? {}) as Json,
          words: words(r),
          stopped: r.fields.status === "superseded",
        }));
        return { rules: [...rows.filter((r) => !r.stopped), ...rows.filter((r) => r.stopped)], conditions: names } as unknown as Json;
      },
    });

    register.register({
      name: "rule.stop",
      title: "Stop a rule",
      doc: "Stops a rule: it refuses nothing from then on. Undo it to have it again.",
      input: { type: "object", properties: { rule: { type: "string" } }, required: ["rule"] },
      async run(input: { rule: Id }, call) {
        const r = await ruleOf(input.rule);
        set(call, r, "status", "superseded");
        return { rule: r.id };
      },
    });

    register.register({
      name: "rule.start",
      title: "Start a rule again",
      doc: "Starts a stopped rule: it refuses again from then on.",
      input: { type: "object", properties: { rule: { type: "string" } }, required: ["rule"] },
      async run(input: { rule: Id }, call) {
        const r = await ruleOf(input.rule);
        set(call, r, "status", "current");
        return { rule: r.id };
      },
    });
  },
};

export default rule;
