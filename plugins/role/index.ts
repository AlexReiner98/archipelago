/**
 * The role plugin (spec/share.md, "Roles", edition 20; issue #118): roles
 * are items on the map that grant their members what they may see and do,
 * under conditions. A role is an actor of the flavour `role`; people,
 * agents, groups and other roles join it with `member_of`, as a group. Its
 * `grants` field holds `{can, on, when}`s (spec/share.ts `Grant`).
 *
 * This plugin makes and changes roles, each change one change set, undone
 * like any. The share plugin enforces what they grant: seeing, in the
 * database's `share_can`; acting, before an action runs. Only the map's
 * owners, and those a grant gives `role.*` (the admin role), change roles.
 *
 * Injects graph.read, action.register, types.define, share.can (it works
 * with share, so share comes first).
 */
import type { ActionContext, ActionInvoke, ActionList, ActionRegister } from "../../spec/action.ts";
import { UNDO } from "../../spec/action.ts";
import type { Fact } from "../../spec/changeset.ts";
import type { Id, Json } from "../../spec/common.ts";
import { Refused } from "../../spec/common.ts";
import type { GraphRead } from "../../spec/graph.ts";
import { LIMIT_MAX } from "../../spec/graph.ts";
import { ADMIN_ROLE, KINDS, LEVELS, LINKS, type Grant, type Level } from "../../spec/share.ts";
import type { FlavourDef, TypesDefine } from "../../spec/types.ts";
import type { Context, Plugin } from "../../runtime/core.ts";
import { newId } from "../items/index.ts";
import { whenWrong } from "../share/when.ts";

export const ROLE: FlavourDef = {
  name: KINDS.role,
  base: "actor",
  doc: "Grants its members what they may see and do, under conditions.",
  fields: {
    grants: { kind: "json", doc: "What it grants: a list of { can, on, when }." },
    admin: { kind: "boolean", doc: "The admin role, made with the map." },
  },
};

const by = { plugin: "role" };
const refuse = (code: string, message: string): never => {
  throw new Refused({ code, message, by });
};

/** An action's name, or a prefix of names ending in `*`: `books.approve`, `sync.*`, `switch.set`. */
const ACTION = /^[a-z][\w-]*(\.[\w-]+)*(\.\*)?$/;

/** A grant checked: what is wrong with it in words, or the grant as it is kept. */
export function grantOf(g: unknown): Grant | string {
  if (typeof g !== "object" || g === null || Array.isArray(g)) return "A grant is { can, on, when }.";
  const { can, on, when } = g as { can?: unknown; on?: unknown; when?: unknown };
  const level = LEVELS.includes(can as Level);
  if (typeof can !== "string" || (!level && (!ACTION.test(can) || !can.includes(".")))) {
    return `can is a level (${LEVELS.join(", ")}) or an action's name, or a prefix ending in .* (books.approve, sync.*).`;
  }
  let place: Grant["on"];
  if (on !== undefined) {
    const o = on as { item?: unknown; kind?: unknown };
    if (typeof on !== "object" || on === null || Object.keys(on).length !== 1) return "on is one item, { item: <id> }, or a kind of item, { kind: <type> }.";
    if (typeof o.item === "string" && o.item) place = { item: o.item };
    else if (typeof o.kind === "string" && o.kind) place = { kind: o.kind };
    else return "on is one item, { item: <id> }, or a kind of item, { kind: <type> }.";
  }
  if (level && !place) return `A grant to ${can} says on what: one item and its parts, { item: <id> }, or a kind, { kind: <type> }.`;
  const wrong = whenWrong(when, level ? "read" : "act");
  if (wrong) return wrong;
  return { can, ...(place ? { on: place } : {}), ...(when !== undefined ? { when: when as Grant["when"] } : {}) };
}

export interface RoleConfig {
  /** Make the admin role when the map has none: on a map that names its owners (app/tree.ts). */
  admin?: boolean;
}

/** The admin role's id: one per map, made with it. */
export const ADMIN = ADMIN_ROLE;

/**
 * What admins may do (#118): share whatever they see, make and change roles
 * and rules, sync the map, and turn plugins on and off; and see the roles,
 * rules, people and groups they work with. Owners in config stay the way in
 * that no one can lock out: they see everything, admins don't.
 */
export const ADMIN_GRANTS: Grant[] = [
  { can: "share.*" },
  { can: "role.*" },
  { can: "rule.*" },
  { can: "sync.*" },
  { can: "switch.set" },
  { can: "see", on: { kind: KINDS.role } },
  { can: "see", on: { kind: "rule" } },
  { can: "see", on: { kind: "actor" } },
  { can: "see", on: { kind: KINDS.group } },
];

const role: Plugin<RoleConfig> = {
  id: "role",
  about: "Roles: what their members may see and do, under conditions.",
  category: "system",
  inject: ["graph.read", "action.register", "action.invoke", "action.list", "types.define", "share.can"],
  apply(ctx: Context, config: RoleConfig = {}) {
    ctx.get<TypesDefine>("types.define").flavour(ROLE);
    const graph = ctx.get<GraphRead>("graph.read");
    const register = ctx.get<ActionRegister>("action.register");

    /** The role as the caller sees it, or refused as if it weren't there. */
    const roleOf = async (id: unknown) => {
      const [r] = typeof id === "string" ? await graph.get([id]) : [null];
      if (!r || r.type !== KINDS.role) refuse("role.unknown", `${String(id)} is not a role you can see.`);
      return r!;
    };
    const grantsOf = (fields: Record<string, Json>): Grant[] => (Array.isArray(fields.grants) ? (fields.grants as unknown as Grant[]) : []);
    const setGrants = (call: ActionContext, id: Id, was: Json | undefined, now: Grant[]) =>
      call.write([...(was !== undefined ? ([["-", id, "grants", was]] as Fact[]) : []), ["+", id, "grants", now as unknown as Json]]);
    const checked = async (g: unknown): Promise<Grant> => {
      const out = grantOf(g);
      if (typeof out === "string") refuse("role.grant", out);
      const grant = out as Grant;
      if (grant.on && "item" in grant.on) {
        const [it] = await graph.get([grant.on.item]);
        if (!it) refuse("role.grant", `${grant.on.item} is not an item you can see.`);
      }
      return grant;
    };
    const actorOf = async (id: unknown) => {
      const [a] = typeof id === "string" ? await graph.get([id]) : [null];
      if (!a || (a.type !== "actor" && a.type !== KINDS.group && a.type !== KINDS.role)) refuse("role.not_an_actor", `${String(id)} is not a person, agent, group or role you can see.`);
      return a!;
    };

    register.register({
      name: "role.make",
      title: "Make a role",
      doc: "Makes a role: a set of grants its members have. Give it grants with role.grant, and members with role.join.",
      input: {
        type: "object",
        properties: {
          title: { type: "string" },
          grants: { type: "array", items: { type: "object" }, description: "Its grants, each { can, on, when }" },
          id: { type: "string", description: "Only the map's own admin role has one given" },
        },
        required: ["title"],
      },
      async run(input: { title: string; grants?: unknown[]; id?: string }, call) {
        const title = typeof input.title === "string" ? input.title.trim() : "";
        if (!title) refuse("role.title", "A role needs a name.");
        const grants: Grant[] = [];
        for (const g of (input.grants ?? []).slice(0, LIMIT_MAX)) grants.push(await checked(g));
        // The admin role is made by this plugin alone, with the map.
        const admin = input.id === ADMIN && call.caller.plugin === "role" && !call.caller.actor;
        if (input.id !== undefined && !admin) refuse("role.admin", "Only the map makes its admin role.");
        const id = admin ? ADMIN : newId();
        call.write([
          ["+", id, "type", KINDS.role],
          ["+", id, "title", title],
          ["+", id, "status", "active"],
          ["+", id, "grants", grants as unknown as Json],
          ...(admin ? ([["+", id, "admin", true]] as Fact[]) : []),
        ]);
        return { role: id };
      },
    });

    register.register({
      name: "role.grant",
      title: "Give a role a grant",
      doc: "Adds a grant to a role: can (a level, or an action's name or prefix), on (one item and its parts, or a kind of item), when (a condition on fields: { \"amount\": { \"<\": 10000 } }).",
      input: {
        type: "object",
        properties: {
          role: { type: "string" },
          can: { type: "string", description: "see, add, edit, share, or an action such as books.approve or sync.*" },
          on: { type: "object", description: "{ item: <id> } or { kind: <type> }" },
          when: { type: "object", description: "A condition on fields, every key of which must hold" },
        },
        required: ["role", "can"],
      },
      async run(input: { role: Id; can: string; on?: Json; when?: Json }, call) {
        const r = await roleOf(input.role);
        const grant = await checked({ can: input.can, ...(input.on !== undefined ? { on: input.on } : {}), ...(input.when !== undefined ? { when: input.when } : {}) });
        const had = grantsOf(r.fields);
        if (had.some((g) => JSON.stringify(g) === JSON.stringify(grant))) return { role: r.id, grant: had.findIndex((g) => JSON.stringify(g) === JSON.stringify(grant)) };
        if (had.length >= LIMIT_MAX) refuse("role.grant", `A role holds at most ${LIMIT_MAX} grants.`);
        setGrants(call, r.id, r.fields.grants, [...had, grant]);
        return { role: r.id, grant: had.length };
      },
    });

    register.register({
      name: "role.ungrant",
      title: "Take a grant from a role",
      doc: "Takes a role's grant away, by its place in the list (from 0).",
      input: { type: "object", properties: { role: { type: "string" }, grant: { type: "integer" } }, required: ["role", "grant"] },
      async run(input: { role: Id; grant: number }, call) {
        const r = await roleOf(input.role);
        const had = grantsOf(r.fields);
        if (!Number.isInteger(input.grant) || input.grant < 0 || input.grant >= had.length) refuse("role.grant", `This role has ${had.length === 1 ? "one grant" : `${had.length} grants`}: grant is a place from 0.`);
        if (r.fields.admin === true) refuse("role.admin", "The admin role's grants stay as they are: give another role what more you want admins to have.");
        setGrants(call, r.id, r.fields.grants, had.filter((_g, i) => i !== input.grant));
        return { role: r.id };
      },
    });

    register.register({
      name: "role.join",
      title: "Add someone to a role",
      doc: "Adds a person, agent, group or role to a role: they have what it grants.",
      input: { type: "object", properties: { actor: { type: "string" }, role: { type: "string" } }, required: ["actor", "role"] },
      async run(input: { actor: Id; role: Id }, call) {
        const r = await roleOf(input.role);
        const a = await actorOf(input.actor);
        if (a.id === r.id) refuse("role.join", "A role can't be in itself.");
        const had = (await graph.links(a.id, { type: LINKS.memberOf, dir: "out" }, { limit: LIMIT_MAX })).items.find((l) => l.to === r.id);
        if (had) return { link: had.id };
        const id = newId();
        call.write([
          ["+", id, "type", LINKS.memberOf],
          ["+", id, "from", a.id],
          ["+", id, "to", r.id],
        ]);
        return { link: id };
      },
    });

    register.register({
      name: "role.leave",
      title: "Take someone out of a role",
      doc: "Takes a person, agent, group or role out of a role: what it granted them is gone from then on.",
      input: { type: "object", properties: { actor: { type: "string" }, role: { type: "string" } }, required: ["actor", "role"] },
      async run(input: { actor: Id; role: Id }, call) {
        const r = await roleOf(input.role);
        const links = (await graph.links(r.id, { type: LINKS.memberOf, dir: "in" }, { limit: LIMIT_MAX })).items.filter((l) => l.from === input.actor);
        if (!links.length) refuse("role.not_in", `${String(input.actor)} is not in ${String(r.fields.title ?? r.id)}.`);
        for (const l of links) call.write([["-", l.id, "type", LINKS.memberOf], ["-", l.id, "from", l.from], ["-", l.id, "to", l.to], ...Object.entries(l.fields).filter(([k]) => !["type", "from", "to"].includes(k)).map(([k, v]) => ["-", l.id, k, v] as Fact)]);
        return { role: r.id };
      },
    });

    // The admin role, made with the map once its history is there to keep it (history.undo registered), and made
    // again if it is ever gone: the map's owners stay the way in, and this is how they hand the work on.
    if (config.admin) {
      const list = ctx.get<ActionList>("action.list");
      const invoke = ctx.get<ActionInvoke>("action.invoke");
      let making = false;
      const make = async () => {
        if (making || !list.list().some((a) => a.name === UNDO) || !list.list().some((a) => a.name === "role.make")) return;
        making = true;
        try {
          const [had] = await ctx.enter(() => graph.get([ADMIN]));
          if (had) return;
          const out = await ctx.enter(() =>
            invoke.invoke({ action: "role.make", input: { title: "Admins", id: ADMIN, grants: ADMIN_GRANTS as unknown as Json }, authority: { of: "agent", basis: "made with the map" }, reason: "The admin role, made with the map" }),
          );
          if (!out.ok) ctx.runtime.report(ctx.fiber, new Error(`role: the admin role wasn't made: ${out.refused.message}`));
        } catch (err) {
          ctx.runtime.report(ctx.fiber, err);
        } finally {
          making = false;
        }
      };
      ctx.effect(() => list.watch(() => void make()));
      void make();
    }
  },
};

export default role;
