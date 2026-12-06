/**
 * The share plugin: who may see and change what (spec/share.md, edition 18,
 * proposed; issue #99). You see what's shared with you and everything
 * inside it, and the database enforces it.
 *
 * - Sharing is links on the map: `shared_with {can}`, `member_of` and
 *   `acts_for {can, until}`, written by its actions (share.grant,
 *   share.revoke, share.join, share.act_for, share.group), so each is one
 *   change set, undone like any.
 * - Its functions, tables and policy live beside the graph's tables, in
 *   the graph's schema (`graph.db`, given to this plugin alone):
 *   `share_can(who, item, need)` walks `part_of` up from the item, and
 *   `member_of` / `acts_for` out from who, in one query. A policy on the
 *   items table lets a reader see a row only when `share_sees` says so.
 * - With `config.owners`, the graph's reads for anyone else run as the role
 *   `map_reader` (`graph.db` guard), which the policy applies to. Without
 *   owners (one person's own map) nothing is enforced: everyone sees all.
 * - A stage checks each change set before it is stored: what its actor may
 *   change, add to, link or share. A trigger keeps who made each item, for
 *   "makers may edit what they made".
 * - Unloading takes the policy, the trigger and the guard down.
 */
import type { ActionContext, ActionRegister } from "../../spec/action.ts";
import type { Fact } from "../../spec/changeset.ts";
import type { Id, Json } from "../../spec/common.ts";
import { Refused } from "../../spec/common.ts";
import type { GraphStage } from "../../spec/graph.ts";
import { LIMIT_MAX } from "../../spec/graph.ts";
import type { Level, ShareCan } from "../../spec/share.ts";
import { LEVELS, LINKS } from "../../spec/share.ts";
import type { LinkDef, TypesDefine } from "../../spec/types.ts";
import type { Context, Plugin } from "../../runtime/core.ts";
import { migrate, type Sql } from "../../runtime/store.ts";
import { applyFacts, GRAPH_DB, type GraphDb } from "../graph/index.ts";
import { newId } from "../items/index.ts";

export interface ShareConfig {
  /** The actors who see and change everything (`person:<email>`). Given, sight is enforced for everyone else; none, the map is open. */
  owners?: string[];
}

/** The role a restricted read runs as: the policies apply to it. */
export const READER = "map_reader";

const by = { plugin: "share" };
const refuse = (code: string, message: string): never => {
  throw new Refused({ code, message, by });
};

/** The access links: written only through share's actions, checked as sharing. */
const ACCESS = new Set<string>([LINKS.sharedWith, LINKS.memberOf, LINKS.actsFor]);

export const LINK_DEFS: LinkDef[] = [
  {
    name: LINKS.sharedWith,
    doc: "Shared with someone: they may do this with it and everything part of it.",
    to: ["actor"],
    fields: { can: { kind: "choice", values: [...LEVELS], doc: "see, add (new parts), edit, or share." } },
  },
  { name: LINKS.memberOf, doc: "In a group: what is shared with the group is shared with them.", from: ["actor"], to: ["actor"] },
  {
    name: LINKS.actsFor,
    doc: "An agent working for a person: it has their rights, narrowed by can and until.",
    from: ["actor"],
    to: ["actor"],
    fields: {
      can: { kind: "choice", values: [...LEVELS], doc: "At most this level of the person's rights." },
      until: { kind: "date", doc: "When it ends." },
    },
  },
];

/**
 * The SQL, a step at a time, in the graph's schema with the prefix `share_`
 * (`{t:…}`); `{items}` is the graph's items table. Only ever added to.
 */
export const MIGRATIONS = [
  `CREATE TABLE {t:owners} (actor text PRIMARY KEY);
   CREATE TABLE {t:makers} (item text PRIMARY KEY, actor text NOT NULL);

   CREATE FUNCTION {t:level}(c text) RETURNS integer LANGUAGE sql IMMUTABLE AS
   $$ SELECT COALESCE(array_position(ARRAY['see','add','edit','share'], c), 1) $$;

   -- Who acts as $1: themselves, the people they act for (capped by can, until it ends), and every group of those, nested.
   CREATE FUNCTION {t:me}(who text) RETURNS TABLE (a text, cap integer) LANGUAGE sql STABLE SECURITY DEFINER AS $$
     WITH RECURSIVE me(a, cap) AS (
       SELECT $1, 4
       UNION
       SELECT l.dst, CASE WHEN l.type = 'acts_for' THEN LEAST(me.cap, {t:level}(COALESCE(l.fields->>'can', 'share'))) ELSE me.cap END
       FROM {items} l JOIN me ON l.src = me.a
       WHERE l.type = 'member_of'
          OR (l.type = 'acts_for' AND (NULLIF(l.fields->>'until', '') IS NULL OR (l.fields->>'until')::timestamptz > now()))
     )
     SELECT a, max(cap) FROM me GROUP BY a
   $$;

   -- Sees and may do everything: no one named (the store's own work), a plugin itself, an owner, or one acting fully for an owner.
   CREATE FUNCTION {t:open}(who text) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$
     SELECT $1 IS NULL OR $1 = '' OR $1 LIKE 'plugin:%'
       OR EXISTS (SELECT 1 FROM {t:owners} o JOIN {t:me}($1) m ON m.a = o.actor WHERE m.cap >= 4)
   $$;

   -- Whether $1 may do level $3 (1 see, 2 add, 3 edit, 4 share) with item $2.
   CREATE FUNCTION {t:can}(who text, item text, need integer) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$
     SELECT {t:open}($1)
       OR ($3 <= 1 AND EXISTS (SELECT 1 FROM {t:me}($1) m WHERE m.a = $2))
       OR EXISTS (SELECT 1 FROM {t:makers} k JOIN {t:me}($1) m ON m.a = k.actor WHERE k.item = $2 AND LEAST(3, m.cap) >= $3)
       OR EXISTS (
         WITH RECURSIVE up(x) AS (
           SELECT $2
           UNION
           SELECT l.dst FROM {items} l JOIN up ON l.src = up.x WHERE l.type = 'part_of'
         )
         SELECT 1 FROM {items} s JOIN {t:me}($1) m ON s.dst = m.a
         WHERE s.type = 'shared_with' AND s.src IN (SELECT x FROM up) AND LEAST({t:level}(s.fields->>'can'), m.cap) >= $3
       )
   $$;

   -- Whether $1 sees the row (id $2, type $3, link ends $4 → $5).
   CREATE FUNCTION {t:sees}(who text, id text, type text, src text, dst text) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$
     SELECT CASE
       WHEN {t:open}($1) THEN true
       WHEN $4 IS NULL OR $5 IS NULL THEN {t:can}($1, $2, 1)
       WHEN $3 = 'shared_with' THEN EXISTS (SELECT 1 FROM {t:me}($1) m WHERE m.a = $5) OR {t:can}($1, $4, 4)
       WHEN $3 = 'member_of' THEN EXISTS (SELECT 1 FROM {t:me}($1) m WHERE m.a = $4) OR {t:can}($1, $5, 4)
       WHEN $3 = 'acts_for' THEN EXISTS (SELECT 1 FROM {t:me}($1) m WHERE m.a = $4 OR m.a = $5)
       ELSE {t:can}($1, $4, 1) AND {t:can}($1, $5, 1)
     END
   $$;

   -- Who made each item: the set's actor, as the graph's transaction tells it (app.actor).
   CREATE FUNCTION {t:made}() RETURNS trigger LANGUAGE plpgsql AS $$
   BEGIN
     IF COALESCE(current_setting('app.actor', true), '') <> '' THEN
       INSERT INTO {t:makers} (item, actor) VALUES (NEW.id, current_setting('app.actor', true)) ON CONFLICT (item) DO NOTHING;
     END IF;
     RETURN NEW;
   END $$;`,
];

/** The graph's schema with this plugin's tables and functions in it, prefixed `share_`. */
function within(graph: Sql): Sql {
  return { ...graph, t: (name: string) => graph.t(`share_${name}`), close: async () => {} };
}

const levelOf = (n: number): Level | null => (n >= 1 ? LEVELS[Math.min(n, 4) - 1]! : null);
const isTrusted = (who: string | undefined) => !who || who.startsWith("plugin:");

const share: Plugin<ShareConfig> = {
  id: "share",
  about: "Who may see and change what: share an item with people and groups.",
  category: "system",
  inject: [GRAPH_DB, "graph.stage", "graph.read", "action.register", "types.define"],
  async apply(ctx: Context, config: ShareConfig = {}) {
    const g = ctx.get<GraphDb>(GRAPH_DB);
    const sql = within(g.sql);
    const T = { items: g.sql.t("items"), owners: sql.t("owners"), makers: sql.t("makers") };
    const fn = (name: string) => sql.t(name);
    await migrate(sql, MIGRATIONS.map((m) => m.replaceAll("{items}", T.items)));

    const define = ctx.get<TypesDefine>("types.define");
    for (const l of LINK_DEFS) define.link(l);
    define.flavour({ name: "group", base: "actor", fields: {}, doc: "People and agents together: what is shared with it is shared with each." });

    const owners = (config.owners ?? []).filter((o) => typeof o === "string" && o);
    const armed = owners.length > 0;
    await sql.tx(async (q) => {
      await q.query(`DELETE FROM ${T.owners}`);
      for (const o of owners) await q.query(`INSERT INTO ${T.owners} (actor) VALUES ($1) ON CONFLICT DO NOTHING`, [o]);
    });

    // Who made each item, from now on.
    await sql.exec(`DROP TRIGGER IF EXISTS share_made ON ${T.items}; CREATE TRIGGER share_made AFTER INSERT ON ${T.items} FOR EACH ROW EXECUTE FUNCTION ${fn("made")}()`);
    ctx.effect(() => () => void sql.exec(`DROP TRIGGER IF EXISTS share_made ON ${T.items}`).catch(() => {}));

    // The policy, and the guard that makes the graph read as the caller: only on a map that names its owners.
    if (armed) {
      await sql.exec(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${READER}') THEN CREATE ROLE ${READER} NOLOGIN; END IF; END $$`);
      await sql.exec(
        `GRANT USAGE ON SCHEMA ${g.sql.schema} TO ${READER};
         GRANT SELECT ON ${T.items} TO ${READER};
         GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA ${g.sql.schema} TO ${READER};
         ALTER TABLE ${T.items} ENABLE ROW LEVEL SECURITY;
         DROP POLICY IF EXISTS share_sees ON ${T.items};
         CREATE POLICY share_sees ON ${T.items} FOR SELECT TO ${READER} USING (${fn("sees")}(current_setting('app.actor', true), id, type, src, dst));`,
      );
      ctx.effect(() => () =>
        void sql.exec(`DROP POLICY IF EXISTS share_sees ON ${T.items}; ALTER TABLE ${T.items} DISABLE ROW LEVEL SECURITY;`).catch(() => {}),
      );
      const owner = new Set(owners);
      g.guard(READER, (actor) => isTrusted(actor) || owner.has(actor));
    }

    /** Whether `who` may do `need` with each item, in one query. */
    const can = async (who: string, items: Id[], need: number): Promise<boolean[]> => {
      if (!items.length) return [];
      const rows = await sql.query<{ ok: boolean }>(`SELECT ${fn("can")}($1, x, $2) AS ok FROM unnest($3::text[]) WITH ORDINALITY AS t(x, i) ORDER BY i`, [who, need, items]);
      return rows.map((r) => r.ok);
    };
    const open = async (who: string | undefined): Promise<boolean> => {
      if (!armed || isTrusted(who)) return true;
      const [r] = await sql.query<{ ok: boolean }>(`SELECT ${fn("open")}($1) AS ok`, [who]);
      return !!r?.ok;
    };
    /** The highest level `who` has on each item: 0 where they can't see it. */
    const levels = async (who: string, items: Id[]): Promise<number[]> => {
      if (!items.length) return [];
      // An open map: everyone has everything, so everyone may share.
      if (!armed) return items.map(() => 4);
      const rows = await sql.query<{ n: number }>(
        `SELECT CASE WHEN ${fn("can")}($1, x, 4) THEN 4 WHEN ${fn("can")}($1, x, 3) THEN 3 WHEN ${fn("can")}($1, x, 2) THEN 2 WHEN ${fn("can")}($1, x, 1) THEN 1 ELSE 0 END AS n
         FROM unnest($2::text[]) WITH ORDINALITY AS t(x, i) ORDER BY i`,
        [who, items],
      );
      return rows.map((r) => r.n);
    };
    const titles = async (ids: Id[]): Promise<Map<Id, string>> => {
      const rows = await sql.query<{ id: string; title: string | null }>(`SELECT id, fields->>'title' AS title FROM ${T.items} WHERE id = ANY($1)`, [ids]);
      return new Map(rows.map((r) => [r.id, r.title ?? r.id]));
    };
    const name = (t: Map<Id, string>, id: Id) => `“${t.get(id) ?? id}”`;

    // Each change set, checked before it is stored: what its actor may change, add to, link and share.
    ctx.get<GraphStage>("graph.stage").stage(async (change, next) => {
      const who = change.header.actor?.id;
      if (!armed || (await open(who))) return next(change);
      const ids = [...new Set(change.facts.map((f) => f[1]))];
      const rows = await sql.query<{ id: string; fields: Record<string, Json> }>(`SELECT id, fields FROM ${T.items} WHERE id = ANY($1)`, [ids]);
      const before = new Map(rows.map((r) => [r.id, r.fields]));
      let after: Map<Id, Record<string, Json> | null>;
      try {
        after = applyFacts(before, change.facts);
      } catch {
        return next(change); // The graph refuses it, in its own words.
      }
      const made = new Set(ids.filter((id) => !before.has(id)));
      const ends = (f: Record<string, Json> | null | undefined) =>
        f && typeof f.from === "string" && typeof f.to === "string" ? { type: String(f.type), from: f.from, to: f.to } : undefined;
      /** Each check: the item, the level needed, and what it is for, in words. */
      const checks: { item: Id; need: number; what: string }[] = [];
      const linkChecks = (l: { type: string; from: Id; to: Id }) => {
        if (l.type === LINKS.sharedWith) checks.push({ item: l.from, need: 4, what: "sharing it" });
        else if (l.type === LINKS.memberOf) checks.push({ item: l.to, need: 4, what: "adding someone to it" });
        else if (l.type === LINKS.actsFor) {
          if (l.to !== who) refuse("share.denied", "An agent can only be given your own rights: acts_for must lead to you.");
        } else if (l.type === LINKS.partOf) {
          if (!made.has(l.to)) checks.push({ item: l.to, need: 2, what: "adding a part to it" });
          if (!made.has(l.from)) checks.push({ item: l.from, need: 3, what: "making it part of something" });
        } else {
          for (const end of [l.from, l.to]) if (!made.has(end)) checks.push({ item: end, need: 1, what: "linking to it" });
        }
      };
      for (const id of ids) {
        const b = before.get(id);
        const a = after.get(id);
        const was = ends(b);
        const now = ends(a);
        if (b) {
          if (was && ACCESS.has(was.type)) {
            // Taking away a link that names you, or that you lent, is yours; else it is sharing.
            const own = (was.type === LINKS.memberOf && was.from === who) || (was.type === LINKS.actsFor && (was.from === who || was.to === who));
            if (!own) linkChecks(was);
          } else if (was) checks.push({ item: was.from, need: 3, what: "changing its links" });
          else checks.push({ item: id, need: 3, what: "changing it" });
        }
        if (now && (!b || JSON.stringify(now) !== JSON.stringify(was) || ACCESS.has(now.type))) linkChecks(now);
      }
      const has = await levels(who!, checks.map((c) => c.item));
      const failed = checks.map((c, i) => ({ ...c, has: has[i]! })).filter((c) => c.has < c.need);
      if (failed.length) {
        const t = await titles(failed.map((f) => f.item));
        const lines = failed.map((f) =>
          f.has ? `${name(t, f.item)}: ${f.what} needs ${LEVELS[f.need - 1]}, and you may only ${levelOf(f.has)} it.` : `${f.item}: it isn't shared with you.`,
        );
        refuse("share.denied", `Not yours to change: ${[...new Set(lines)].join(" ")}`);
      }
      return next(change);
    });

    ctx.provide<ShareCan>("share.can", (caller) => ({
      async can(ids) {
        const want = ids.slice(0, LIMIT_MAX);
        if (!armed || isTrusted(caller.as)) return want.map(() => "share" as Level);
        return (await levels(caller.as, want)).map(levelOf);
      },
    }));

    // ---- Actions: each a change set, undone like any.
    const register = ctx.get<ActionRegister>("action.register");
    const whoCalls = (call: ActionContext): string => call.caller.actor?.id ?? `plugin:${call.caller.plugin}`;
    const exists = async (id: Id): Promise<Record<string, Json> | undefined> => {
      const [r] = await sql.query<{ fields: Record<string, Json> }>(`SELECT fields FROM ${T.items} WHERE id = $1`, [id]);
      return r?.fields;
    };
    const visible = async (call: ActionContext, id: Id): Promise<Record<string, Json>> => {
      const f = await exists(id);
      if (!f || !(await can(whoCalls(call), [id], 1))[0]) refuse("share.unknown", `${id} is not an item you can see.`);
      return f!;
    };
    const actorOrGroup = async (id: Id) => {
      const f = await exists(id);
      if (!f || (f.type !== "actor" && f.type !== "group")) refuse("share.not_an_actor", `${id} is not a person, agent or group on this map.`);
      return f!;
    };
    const linkFacts = (id: Id, fields: Record<string, Json>): Fact[] => Object.entries(fields).map(([k, v]) => ["+", id, k, v] as Fact);
    const dropFacts = (id: Id, fields: Record<string, Json>): Fact[] => Object.entries(fields).map(([k, v]) => ["-", id, k, v] as Fact);
    const levelIn = (v: unknown): Level => (LEVELS.includes(v as Level) ? (v as Level) : refuse("share.level", `can is one of ${LEVELS.join(", ")}.`));

    register.register({
      name: "share.grant",
      title: "Share an item with someone",
      doc: "Shares the item, and everything part of it, with a person, agent or group, at a level: see, add (new parts), edit, or share. Shared with them already: their level changes to this one. Needs share on the item.",
      input: {
        type: "object",
        properties: { item: { type: "string" }, to: { type: "string", description: "A person, agent or group: person:<email>, or a group's id" }, can: { type: "string", enum: [...LEVELS] } },
        required: ["item", "to", "can"],
      },
      async run(input: { item: Id; to: Id; can: string }, call) {
        const level = levelIn(input.can);
        await visible(call, input.item);
        await actorOrGroup(input.to);
        const [had] = await sql.query<{ id: string; fields: Record<string, Json> }>(
          `SELECT id, fields FROM ${T.items} WHERE type = 'shared_with' AND src = $1 AND dst = $2 LIMIT 1`,
          [input.item, input.to],
        );
        if (had) {
          if (had.fields.can === level) return { link: had.id, can: level };
          call.write([...(had.fields.can !== undefined ? ([["-", had.id, "can", had.fields.can]] as Fact[]) : []), ["+", had.id, "can", level]]);
          return { link: had.id, can: level };
        }
        const id = newId();
        call.write(linkFacts(id, { type: LINKS.sharedWith, from: input.item, to: input.to, can: level }));
        return { link: id, can: level };
      },
    });

    register.register({
      name: "share.revoke",
      title: "Take a share away",
      doc: "Takes away a shared_with, member_of or acts_for link, by its id: what it gave is gone from then on. Needs share on its item (or group); a link that names you, or one you lent, you may take away yourself.",
      input: { type: "object", properties: { link: { type: "string" } }, required: ["link"] },
      async run(input: { link: Id }, call) {
        const f = await exists(input.link);
        if (!f || !ACCESS.has(String(f.type))) refuse("share.not_a_share", `${input.link} is not a share, a membership or an agent's lending.`);
        call.write(dropFacts(input.link, f!));
        return { link: input.link };
      },
    });

    register.register({
      name: "share.group",
      title: "Make a group",
      doc: "Makes a group of people and agents. Share things with the group, and add people to it with share.join.",
      input: { type: "object", properties: { title: { type: "string" } }, required: ["title"] },
      async run(input: { title: string }, call) {
        const title = typeof input.title === "string" ? input.title.trim() : "";
        if (!title) refuse("share.title", "A group needs a name.");
        const id = newId();
        call.write(linkFacts(id, { type: "group", title, status: "active" }));
        return { group: id };
      },
    });

    register.register({
      name: "share.join",
      title: "Add someone to a group",
      doc: "Adds a person, agent or group to a group: what is shared with the group is shared with them. Needs share on the group.",
      input: { type: "object", properties: { actor: { type: "string" }, group: { type: "string" } }, required: ["actor", "group"] },
      async run(input: { actor: Id; group: Id }, call) {
        const gf = await actorOrGroup(input.group);
        if (gf.type !== "group") refuse("share.not_a_group", `${input.group} is not a group.`);
        await actorOrGroup(input.actor);
        const [had] = await sql.query<{ id: string }>(`SELECT id FROM ${T.items} WHERE type = 'member_of' AND src = $1 AND dst = $2 LIMIT 1`, [input.actor, input.group]);
        if (had) return { link: had.id };
        const id = newId();
        call.write(linkFacts(id, { type: LINKS.memberOf, from: input.actor, to: input.group }));
        return { link: id };
      },
    });

    register.register({
      name: "share.act_for",
      title: "Let an agent work with your rights",
      doc: "Lends your rights to an agent: it sees and does what you may, no higher than can (default share), until until (an ISO date; none, until taken back with share.revoke).",
      input: {
        type: "object",
        properties: { agent: { type: "string" }, can: { type: "string", enum: [...LEVELS] }, until: { type: "string", description: "An ISO date" } },
        required: ["agent"],
      },
      async run(input: { agent: Id; can?: string; until?: string }, call) {
        const me = call.caller.actor?.id;
        if (!me) refuse("share.no_one", "Only a person or an agent lends their rights: this call names no one.");
        await actorOrGroup(input.agent);
        const fields: Record<string, Json> = { type: LINKS.actsFor, from: input.agent, to: me! };
        if (input.can !== undefined) fields.can = levelIn(input.can);
        if (input.until !== undefined) {
          if (Number.isNaN(Date.parse(input.until))) refuse("share.until", "until is a date, such as 2026-12-31.");
          fields.until = input.until;
        }
        const id = newId();
        call.write(linkFacts(id, fields));
        return { link: id };
      },
    });

    register.register({
      name: "share.who",
      title: "Who an item is shared with",
      doc: "The people, agents and groups an item is shared with, and at what level, directly or through what it is part of; with share on it, everyone, else only the shares that name you. With what you may do, and, with share, who it could be shared with.",
      input: { type: "object", properties: { item: { type: "string" } }, required: ["item"] },
      async run(input: { item: Id }, call) {
        const who = whoCalls(call);
        await visible(call, input.item);
        const [mine] = await levels(who, [input.item]);
        const all = mine! >= 4;
        const rows = await sql.query<{ link: string; src: string; dst: string; can: string | null; depth: number }>(
          `WITH RECURSIVE up(x, depth) AS (
             SELECT $1::text, 0
             UNION
             SELECT l.dst, up.depth + 1 FROM ${T.items} l JOIN up ON l.src = up.x WHERE l.type = 'part_of' AND up.depth < 64
           )
           SELECT s.id AS link, s.src, s.dst, s.fields->>'can' AS can, min(up.depth) AS depth
           FROM ${T.items} s JOIN up ON s.src = up.x
           WHERE s.type = 'shared_with'
             AND ($2 OR s.dst IN (SELECT a FROM ${fn("me")}($3)))
           GROUP BY s.id, s.src, s.dst, s.fields->>'can'
           ORDER BY min(up.depth), s.id
           LIMIT ${LIMIT_MAX}`,
          [input.item, all, who],
        );
        const people = all
          ? await sql.query<{ id: string; title: string | null; type: string; kind: string | null }>(
              `SELECT id, fields->>'title' AS title, type, fields->>'kind' AS kind FROM ${T.items} WHERE type IN ('actor', 'group') AND COALESCE(fields->>'status', 'active') = 'active' ORDER BY n LIMIT ${LIMIT_MAX}`,
            )
          : [];
        const t = await titles([...new Set(rows.flatMap((r) => [r.dst, r.src]))]);
        return {
          item: input.item,
          you: levelOf(mine!),
          owner: armed ? await open(who) : true,
          enforced: armed,
          shared: rows.map((r) => ({
            link: r.link,
            to: r.dst,
            name: t.get(r.dst) ?? r.dst,
            can: levelIn(r.can ?? "see"),
            ...(r.src !== input.item ? { through: r.src, through_name: t.get(r.src) ?? r.src } : {}),
          })),
          ...(all ? { choices: people.map((p) => ({ id: p.id, name: p.title ?? p.id, kind: p.type === "group" ? "group" : (p.kind ?? "person") })) } : {}),
        } as unknown as Json;
      },
    });
  },
};

export default share;
