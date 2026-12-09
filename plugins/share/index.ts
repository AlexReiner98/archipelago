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
 * - Roles (edition 20): `share_can` also reads the grants of the roles the
 *   reader is in, and tests each grant's condition with `share_when`
 *   (`share_test` one field, `share_vals` what `$me` and `$my.<field>` stand
 *   for), as when.ts does in code.
 * - With `config.owners`, the graph's reads for anyone else run as the role
 *   `map_reader` (`graph.db` guard), which the policy applies to. Without
 *   owners (one person's own map) nothing is enforced: everyone sees all.
 * - A stage checks each change set before it is stored: what its actor may
 *   change, add to, link or share. A trigger keeps who made each item, for
 *   "makers may edit what they made".
 * - Unloading takes the policy, the trigger and the guard down.
 */
import type { ActionContext, ActionGuard, ActionRegister } from "../../spec/action.ts";
import { UNDO } from "../../spec/action.ts";
import type { Fact, HeaderFor } from "../../spec/changeset.ts";
import type { CallerFor, Id, Json } from "../../spec/common.ts";
import { Refused } from "../../spec/common.ts";
import type { GraphRead, GraphStage } from "../../spec/graph.ts";
import { LIMIT_MAX } from "../../spec/graph.ts";
import type { ConditionDef, ConditionOn, Grant, Level, ShareCan, ShareCondition, When } from "../../spec/share.ts";
import { KINDS, LEVELS, LINKS } from "../../spec/share.ts";
import type { LinkDef, TypesDefine } from "../../spec/types.ts";
import type { Context, Plugin } from "../../runtime/core.ts";
import { migrate, type Sql } from "../../runtime/store.ts";
import { applyFacts, GRAPH_DB, type GraphDb } from "../graph/index.ts";
import { newId } from "../items/index.ts";
import { holds, sayGrant, sayWhen } from "./when.ts";

export interface ShareConfig {
  /** The actors who see and change everything (`person:<email>`). Given, sight is enforced for everyone else; none, the map is open. */
  owners?: string[];
  /**
   * Agents that act for a person without a link on the map: the agents on
   * the server's own machine (a connected folder's runs) for the person at
   * it. `{ "claude-code": "person:owner" }`. They have that person's rights.
   */
  agents?: Record<string, string>;
}

/** A rule's kind of item (plugins/rule): kept, like roles, from all but owners and admins. */
const RULE = "rule";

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
  // acts_for's on: an agent lent rights on some items only has them on those and what is part of them. me gives each
  // way one acts, with its scope (null: everywhere); open, can and sees read it. Each is made again (a function's body
  // isn't a dependency), and the policy goes with them: it is made again on load.
  `CREATE TABLE {t:lent} (agent text PRIMARY KEY, person text NOT NULL);

   DROP POLICY IF EXISTS share_sees ON {items};
   DROP FUNCTION {t:sees}(text, text, text, text, text);
   DROP FUNCTION {t:can}(text, text, integer);
   DROP FUNCTION {t:open}(text);
   DROP FUNCTION {t:me}(text);

   CREATE FUNCTION {t:me}(who text) RETURNS TABLE (a text, cap integer, scope text[]) LANGUAGE sql STABLE SECURITY DEFINER AS $$
     WITH RECURSIVE me(a, cap, scope, depth) AS (
       SELECT $1, 4, NULL::text[], 0
       UNION
       SELECT l.dst,
         CASE WHEN l.type = 'acts_for' THEN LEAST(me.cap, {t:level}(COALESCE(l.fields->>'can', 'share'))) ELSE me.cap END,
         CASE WHEN l.type = 'acts_for' AND json_typeof(l.fields->'on') = 'array' THEN
           CASE WHEN me.scope IS NULL THEN ARRAY(SELECT json_array_elements_text(l.fields->'on'))
                ELSE ARRAY(SELECT x FROM unnest(me.scope) x WHERE x IN (SELECT json_array_elements_text(l.fields->'on'))) END
         ELSE me.scope END,
         me.depth + 1
       FROM (
         SELECT src, dst, type, fields FROM {items} WHERE type IN ('member_of', 'acts_for')
         UNION ALL
         SELECT agent, person, 'lent', NULL::json FROM {t:lent}
       ) l JOIN me ON l.src = me.a
       WHERE me.depth < 32 AND (l.type IN ('member_of', 'lent')
          OR (l.type = 'acts_for' AND (NULLIF(l.fields->>'until', '') IS NULL OR (l.fields->>'until')::timestamptz > now())))
     )
     SELECT DISTINCT a, cap, scope FROM me
   $$;

   CREATE FUNCTION {t:open}(who text) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$
     SELECT $1 IS NULL OR $1 = '' OR $1 LIKE 'plugin:%'
       OR EXISTS (SELECT 1 FROM {t:owners} o JOIN {t:me}($1) m ON m.a = o.actor WHERE m.cap >= 4 AND m.scope IS NULL)
   $$;

   CREATE FUNCTION {t:can}(who text, item text, need integer) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$
     WITH RECURSIVE up(x) AS (
       SELECT $2
       UNION
       SELECT l.dst FROM {items} l JOIN up ON l.src = up.x WHERE l.type = 'part_of'
     ),
     m AS (SELECT a, cap, (scope IS NULL OR EXISTS (SELECT 1 FROM up WHERE up.x = ANY(scope))) AS here FROM {t:me}($1))
     SELECT {t:open}($1)
       OR ($3 <= 1 AND EXISTS (SELECT 1 FROM m WHERE m.a = $2))
       -- A maker may edit what they made; a group's maker may share it too, and so add people to it.
       OR EXISTS (
         SELECT 1 FROM {t:makers} k JOIN m ON m.a = k.actor JOIN {items} i ON i.id = k.item
         WHERE m.here AND k.item = $2 AND LEAST(CASE WHEN i.type = 'group' THEN 4 ELSE 3 END, m.cap) >= $3
       )
       OR EXISTS (
         SELECT 1 FROM {items} s JOIN m ON s.dst = m.a
         WHERE m.here AND s.type = 'shared_with' AND s.src IN (SELECT x FROM up) AND LEAST({t:level}(s.fields->>'can'), m.cap) >= $3
       )
   $$;

   CREATE FUNCTION {t:sees}(who text, id text, type text, src text, dst text) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$
     SELECT CASE
       WHEN {t:open}($1) THEN true
       WHEN $4 IS NULL OR $5 IS NULL THEN {t:can}($1, $2, 1)
       WHEN $3 = 'shared_with' THEN EXISTS (SELECT 1 FROM {t:me}($1) m WHERE m.a = $5) OR {t:can}($1, $4, 4)
       WHEN $3 = 'member_of' THEN EXISTS (SELECT 1 FROM {t:me}($1) m WHERE m.a = $4) OR {t:can}($1, $5, 4)
       WHEN $3 = 'acts_for' THEN EXISTS (SELECT 1 FROM {t:me}($1) m WHERE m.a = $4 OR m.a = $5)
       ELSE {t:can}($1, $4, 1) AND {t:can}($1, $5, 1)
     END
   $$;`,
  // Roles (edition 20, #118): a role is an actor joined with member_of, as a group, whose grants {can, on, when} give a
  // level on one item and its parts, or on every item of a kind, when a condition on the item's fields holds. A
  // condition becomes SQL here: =, !=, <, <=, >, >=, in, $me and $my.<field>, on the item's own fields only.
  `DROP POLICY IF EXISTS share_sees ON {items};
   DROP FUNCTION {t:sees}(text, text, text, text, text);
   DROP FUNCTION {t:can}(text, text, integer);

   -- What a condition's value stands for: $me (each actor $2 is or acts as), $my.<field> (that field of each person
   -- among them, a list as each of its values), a list as its values, else itself.
   CREATE FUNCTION {t:vals}(want json, who text) RETURNS json[] LANGUAGE plpgsql STABLE SECURITY DEFINER AS $$
   DECLARE s text; v json; res json[] := '{}';
   BEGIN
     IF json_typeof(want) = 'string' THEN
       s := want #>> '{}';
       IF s = '$me' THEN
         SELECT COALESCE(array_agg(to_json(a)), '{}') INTO res FROM {t:me}(who);
         RETURN res;
       ELSIF s LIKE '$my.%' THEN
         FOR v IN SELECT i.fields -> substr(s, 5) FROM (SELECT DISTINCT a FROM {t:me}(who)) m JOIN {items} i ON i.id = m.a WHERE i.type = 'actor' LOOP
           IF v IS NULL OR json_typeof(v) = 'null' THEN CONTINUE; END IF;
           IF json_typeof(v) = 'array' THEN res := res || ARRAY(SELECT json_array_elements(v)); ELSE res := res || v; END IF;
         END LOOP;
         RETURN res;
       END IF;
     ELSIF json_typeof(want) = 'array' THEN
       RETURN ARRAY(SELECT json_array_elements(want));
     END IF;
     RETURN ARRAY[want];
   END $$;

   -- One test of a field: got, op, want.
   CREATE FUNCTION {t:test}(got json, op text, want json, who text) RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER AS $$
   DECLARE v json; g text; w text; ok boolean;
   BEGIN
     IF got IS NULL OR json_typeof(got) = 'null' THEN RETURN op = '!='; END IF;
     FOREACH v IN ARRAY {t:vals}(want, who) LOOP
       IF op IN ('=', 'in', '!=') THEN
         IF got::jsonb = v::jsonb THEN RETURN op <> '!='; END IF;
       ELSIF json_typeof(got) = 'number' AND json_typeof(v) = 'number' THEN
         ok := CASE op WHEN '<' THEN (got #>> '{}')::numeric < (v #>> '{}')::numeric WHEN '<=' THEN (got #>> '{}')::numeric <= (v #>> '{}')::numeric
                    WHEN '>' THEN (got #>> '{}')::numeric > (v #>> '{}')::numeric WHEN '>=' THEN (got #>> '{}')::numeric >= (v #>> '{}')::numeric ELSE false END;
         IF ok THEN RETURN true; END IF;
       ELSIF json_typeof(got) = 'string' AND json_typeof(v) = 'string' THEN
         g := got #>> '{}'; w := v #>> '{}';
         ok := CASE op WHEN '<' THEN g < w COLLATE "C" WHEN '<=' THEN g <= w COLLATE "C" WHEN '>' THEN g > w COLLATE "C" WHEN '>=' THEN g >= w COLLATE "C" ELSE false END;
         IF ok THEN RETURN true; END IF;
       END IF;
     END LOOP;
     RETURN op = '!=';
   END $$;

   -- Whether a condition holds of an item's fields, for a reader: every key. What only acting and writing may test
   -- ($check, input., links.) never holds here.
   CREATE FUNCTION {t:when}(cond json, fields json, who text) RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER AS $$
   DECLARE k text; v json; op text; want json;
   BEGIN
     IF cond IS NULL OR json_typeof(cond) = 'null' THEN RETURN true; END IF;
     IF json_typeof(cond) <> 'object' THEN RETURN false; END IF;
     FOR k, v IN SELECT * FROM json_each(cond) LOOP
       IF k LIKE '$%' OR position('.' in k) > 0 THEN RETURN false; END IF;
       IF json_typeof(v) = 'object' THEN
         FOR op, want IN SELECT * FROM json_each(v) LOOP
           IF NOT {t:test}(fields -> k, op, want, who) THEN RETURN false; END IF;
         END LOOP;
       ELSIF NOT {t:test}(fields -> k, '=', v, who) THEN RETURN false;
       END IF;
     END LOOP;
     RETURN true;
   END $$;

   CREATE FUNCTION {t:can}(who text, item text, need integer) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$
     WITH RECURSIVE up(x) AS (
       SELECT $2
       UNION
       SELECT l.dst FROM {items} l JOIN up ON l.src = up.x WHERE l.type = 'part_of'
     ),
     m AS (SELECT a, cap, (scope IS NULL OR EXISTS (SELECT 1 FROM up WHERE up.x = ANY(scope))) AS here FROM {t:me}($1))
     SELECT {t:open}($1)
       OR ($3 <= 1 AND EXISTS (SELECT 1 FROM m WHERE m.a = $2))
       -- A maker may edit what they made; a group's maker may share it too, and so add people to it.
       OR EXISTS (
         SELECT 1 FROM {t:makers} k JOIN m ON m.a = k.actor JOIN {items} i ON i.id = k.item
         WHERE m.here AND k.item = $2 AND LEAST(CASE WHEN i.type = 'group' THEN 4 ELSE 3 END, m.cap) >= $3
       )
       OR EXISTS (
         SELECT 1 FROM {items} s JOIN m ON s.dst = m.a
         WHERE m.here AND s.type = 'shared_with' AND s.src IN (SELECT x FROM up) AND LEAST({t:level}(s.fields->>'can'), m.cap) >= $3
       )
       -- A role's grants: a level on an item and its parts, or on every item of a kind, when its condition holds.
       OR EXISTS (
         SELECT 1 FROM m JOIN {items} r ON r.id = m.a AND r.type = 'role'
           CROSS JOIN LATERAL json_array_elements(CASE WHEN json_typeof(r.fields->'grants') = 'array' THEN r.fields->'grants' ELSE '[]'::json END) g
         WHERE m.here
           AND g->>'can' IN ('see', 'add', 'edit', 'share')
           AND LEAST({t:level}(g->>'can'), m.cap) >= $3
           AND ((g->'on'->>'item') IN (SELECT x FROM up)
                OR (g->'on'->>'kind') = (SELECT i.type FROM {items} i WHERE i.id = $2))
           AND {t:when}(g->'when', (SELECT i.fields FROM {items} i WHERE i.id = $2), $1)
       )
   $$;

   CREATE FUNCTION {t:sees}(who text, id text, type text, src text, dst text) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$
     SELECT CASE
       WHEN {t:open}($1) THEN true
       WHEN $4 IS NULL OR $5 IS NULL THEN {t:can}($1, $2, 1)
       WHEN $3 = 'shared_with' THEN EXISTS (SELECT 1 FROM {t:me}($1) m WHERE m.a = $5) OR {t:can}($1, $4, 4)
       WHEN $3 = 'member_of' THEN EXISTS (SELECT 1 FROM {t:me}($1) m WHERE m.a = $4) OR {t:can}($1, $5, 4)
       WHEN $3 = 'acts_for' THEN EXISTS (SELECT 1 FROM {t:me}($1) m WHERE m.a = $4 OR m.a = $5)
       ELSE {t:can}($1, $4, 1) AND {t:can}($1, $5, 1)
     END
   $$;`,
];

/** The graph's schema with this plugin's tables and functions in it, prefixed `share_`. */
function within(graph: Sql): Sql {
  return { ...graph, t: (name: string) => graph.t(`share_${name}`), close: async () => {} };
}

/** A name for an actor that has none yet, from its id: `person:pat@example.org` is Pat. */
const nameIn = (id: string) => {
  const bare = id.replace(/^[a-z]+:/, "").replace(/@.*$/, "");
  return bare ? bare[0]!.toUpperCase() + bare.slice(1) : id;
};

/**
 * A person's AI client on this map: `<client>:<person>`, the person's id
 * without `person:`, as the Claude Code adapter names a session a host in
 * front names a person for (`sessionActor`). The client part is a word of
 * a-z, 0-9, `.`, `_` and `-`, at most 60 long.
 */
export const CLIENT = /^[a-z0-9._-]{1,60}$/;
export const clientAgent = (client: string, person: string) => `${client}:${person.replace(/^person:/, "")}`;

const levelOf = (n: number): Level | null => (n >= 1 ? LEVELS[Math.min(n, 4) - 1]! : null);
const isTrusted = (who: string | undefined) => !who || who.startsWith("plugin:");

const share: Plugin<ShareConfig> = {
  id: "share",
  about: "Who may see and change what: share an item with people and groups.",
  category: "system",
  inject: [GRAPH_DB, "graph.stage", "graph.read", "action.register", "action.guard", "types.define"],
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
      await q.query(`DELETE FROM ${sql.t("lent")}`);
      for (const [agent, person] of Object.entries(config.agents ?? {})) {
        if (typeof agent === "string" && agent && typeof person === "string" && person) await q.query(`INSERT INTO ${sql.t("lent")} (agent, person) VALUES ($1, $2) ON CONFLICT (agent) DO UPDATE SET person = $2`, [agent, person]);
      }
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

    // ---- Grants on actions (edition 20): an action a role's grant names is held, run only by those granted it.
    type Held = { role: Id; title: string; grant: Grant; scope: Id[] | null };
    const grantRows = `CROSS JOIN LATERAL json_array_elements(CASE WHEN json_typeof(r.fields->'grants') = 'array' THEN r.fields->'grants' ELSE '[]'::json END) g`;
    /** Every grant of an action on the map, of every role. */
    const actionGrants = async (): Promise<Held[]> =>
      sql.query<Held>(
        `SELECT r.id AS role, COALESCE(r.fields->>'title', r.id) AS title, g AS grant, NULL AS scope FROM ${T.items} r ${grantRows}
         WHERE r.type = 'role' AND NOT (g->>'can' = ANY($1)) ORDER BY r.n LIMIT ${LIMIT_MAX}`,
        [LEVELS],
      );
    /** The grants of actions `who` has through their roles: not through a lending below edit. */
    const grantsOf = async (who: string): Promise<Held[]> =>
      sql.query<Held>(
        `SELECT r.id AS role, COALESCE(r.fields->>'title', r.id) AS title, g AS grant, m.scope FROM ${fn("me")}($1) m JOIN ${T.items} r ON r.id = m.a AND r.type = 'role' ${grantRows}
         WHERE m.cap >= 3 AND NOT (g->>'can' = ANY($2)) ORDER BY r.n LIMIT ${LIMIT_MAX}`,
        [who, LEVELS],
      );
    /** Whether a grant's `can` names the action: its name, or a prefix ending in `*`. */
    const names = (can: string, action: string) => can === action || (can.endsWith(".*") && action.startsWith(can.slice(0, -1)));
    /** Whether `item` is `whole` or part of it. */
    const inside = async (item: Id, whole: Id): Promise<boolean> => {
      const [r] = await sql.query<{ ok: boolean }>(
        `WITH RECURSIVE up(x, d) AS (SELECT $1::text, 0 UNION SELECT l.dst, up.d + 1 FROM ${T.items} l JOIN up ON l.src = up.x WHERE l.type = 'part_of' AND up.d < 64)
         SELECT EXISTS (SELECT 1 FROM up WHERE x = $2) AS ok`,
        [item, whole],
      );
      return !!r?.ok;
    };
    const typeOf = async (id: Id): Promise<string | undefined> => (await sql.query<{ type: string }>(`SELECT type FROM ${T.items} WHERE id = $1`, [id]))[0]?.type;
    /** The item an action's input names: its `id`, else its `item`. */
    const targetOf = (input: Json): Id | undefined => {
      const i = input as { id?: unknown; item?: unknown } | null;
      return i && typeof i === "object" ? (typeof i.id === "string" ? i.id : typeof i.item === "string" ? i.item : undefined) : undefined;
    };
    /** Whether a grant's `on`, and a lending's scope, reach the target. */
    const reaches = async (h: Held, target: Id | undefined): Promise<boolean> => {
      const on = h.grant.on as { item?: Id; kind?: string } | undefined;
      if (on?.item && !(target && (await inside(target, on.item)))) return false;
      if (on?.kind && !(target && (await typeOf(target)) === on.kind)) return false;
      if (h.scope) {
        if (!target) return false;
        for (const s of h.scope) if (await inside(target, s)) return true;
        return false;
      }
      return true;
    };

    // Kinds of condition written in code (share.condition): for acting and writing, never for seeing.
    const conditions = new Map<string, ConditionDef>();
    /** Who `who` is or acts as, and the fields of the people among them. */
    const meOf = async (who: string) => {
      const rows = await sql.query<{ id: string; type: string | null; fields: Record<string, Json> | null }>(
        `SELECT DISTINCT ON (m.a) m.a AS id, i.type, i.fields FROM ${fn("me")}($1) m LEFT JOIN ${T.items} i ON i.id = m.a LIMIT ${LIMIT_MAX}`,
        [who],
      );
      return { me: rows.map((r) => r.id), my: rows.filter((r) => r.type === "actor" && r.fields).map((r) => r.fields!) };
    };
    const conditionHolds = async (when: When, on: ConditionOn): Promise<boolean> => {
      const { me, my } = await meOf(on.who);
      let item: { id: Id; fields: Record<string, Json> } | undefined;
      if (typeof on.item === "string") {
        const [r] = await sql.query<{ fields: Record<string, Json> }>(`SELECT fields FROM ${T.items} WHERE id = $1`, [on.item]);
        item = r ? { id: on.item, fields: r.fields } : undefined;
      } else item = on.item;
      const count = async (type: string) =>
        Number((await sql.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${T.items} WHERE src = $1 AND type = $2`, [item!.id, type]))[0]?.n ?? 0);
      return holds(when, {
        fields: item?.fields,
        me,
        my,
        ...(on.input !== undefined ? { input: on.input } : {}),
        links: on.links ?? count,
        check: async (name) => {
          const def = conditions.get(name);
          if (!def) return false;
          return !!(await def.test({ who: on.who, me, my, ...(on.action ? { action: on.action } : {}), ...(on.input !== undefined ? { input: on.input } : {}), ...(item ? { item } : {}) }));
        },
      });
    };
    const titlesOf = () => Object.fromEntries([...conditions.values()].map((d) => [d.name, d.title]));
    ctx.provide<ShareCondition>("share.condition", (caller, from) => ({
      register(def) {
        if (!def.name.startsWith(`${caller.plugin}.`)) refuse("share.condition", `${caller.plugin} may only register conditions named ${caller.plugin}.…, not ${def.name}.`);
        if (conditions.has(def.name)) refuse("share.condition", `A condition ${def.name} is registered already.`);
        return from.effect(() => {
          conditions.set(def.name, def);
          return () => void conditions.delete(def.name);
        });
      },
      holds: conditionHolds,
      titles: titlesOf,
    }));

    /** The grant's place and condition, in words that name no item: "on any invoice, when amount under 10,000". */
    const grantWords = (g: Grant) => {
      const on = g.on as { item?: Id; kind?: string } | undefined;
      const parts = [on?.kind ? `on any ${on.kind}` : on?.item ? "on one item and its parts" : "", g.when ? `when ${sayWhen(g.when, titlesOf())}` : ""].filter(Boolean);
      return parts.join(", ");
    };

    /** Why a held action isn't the caller's, in words: the roles they are in, with what each needs; never a role, an item or a title they can't see. */
    const heldWords = (title: string, mine: Held[]) => {
      const yours = mine.map((h) => [h.title, grantWords(h.grant)].filter(Boolean).join(", "));
      return yours.length
        ? `“${title}” is for ${[...new Set(yours)].join("; or ")}.`
        : `“${title}” is for the roles that are given it, and you are in none of them. Ask an admin of this map.`;
    };

    // Before an action runs: one a grant names is held, run only by those a grant gives it, where it reaches and its
    // condition holds. Share's own actions check what their caller may share themselves. Owners and plugins run any.
    ctx.get<ActionGuard>("action.guard").guard(async (call) => {
      if (!armed || call.action.startsWith("share.")) return;
      const who = (call.caller as CallerFor).for?.id ?? call.caller.actor?.id ?? `plugin:${call.caller.plugin}`;
      if (await open(who)) return;
      const naming = (await actionGrants()).filter((h) => names(String(h.grant.can), call.action));
      if (!naming.length) return;
      const target = targetOf(call.input);
      const mine = (await grantsOf(who)).filter((h) => names(String(h.grant.can), call.action));
      for (const h of mine) {
        if (!(await reaches(h, target))) continue;
        if (h.grant.when && !(await conditionHolds(h.grant.when, { who, action: call.action, input: call.input, ...(target ? { item: target } : {}) }))) continue;
        return;
      }
      refuse("share.denied", heldWords(call.title, mine));
    }, async (call) => {
      // Before any input (action.may, edition 22): held from the caller unless a grant of theirs names it; where one
      // does only on some items or under a condition, where, in words.
      if (!armed || call.action.startsWith("share.")) return undefined;
      const who = (call.caller as CallerFor).for?.id ?? call.caller.actor?.id ?? `plugin:${call.caller.plugin}`;
      if (await open(who)) return undefined;
      if (!(await actionGrants()).some((h) => names(String(h.grant.can), call.action))) return undefined;
      const mine = (await grantsOf(who)).filter((h) => names(String(h.grant.can), call.action));
      if (!mine.length) return { may: false, why: heldWords(call.title, mine) };
      const wheres = mine.map((h) => [grantWords(h.grant), h.scope ? "on what you were lent" : ""].filter(Boolean).join(", "));
      if (wheres.some((w) => !w)) return { may: true };
      return { may: true, where: [...new Set(wheres)].join("; or ") };
    });

    // Each change set, checked before it is stored: what its actor may change, add to, link and share.
    ctx.get<GraphStage>("graph.stage").stage(async (change, next) => {
      // A set made for a person (box, edition 24) is checked against them: the actor acted on their rights.
      const who = (change.header as HeaderFor).for?.id ?? change.header.actor?.id;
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
      // An action granted to its actor writes as the action says (its target and condition were checked before it ran):
      // only roles and rules are kept from those not given them.
      const granted = await grantsOf(who!);
      const may = (prefix: string) => granted.some((h) => String(h.grant.can).startsWith(prefix));
      // Roles and rules say what others may do: only the map's owners, and those granted role.* or rule.*, change them.
      // Through their own actions, or an undo: an admin can't rewrite a role by hand around role.*'s checks.
      const through = (prefix: string) => may(prefix) && (change.header.action.startsWith(prefix) || change.header.action === UNDO);
      const kept = ids.filter((id) =>
        [before.get(id)?.type, after.get(id)?.type].some((t) => (t === KINDS.role && !through("role.")) || (t === RULE && !through("rule."))),
      );
      if (kept.length) {
        const t = await titles(kept);
        refuse("share.denied", `Not yours to change: ${kept.map((id) => name(t, id)).join(", ")} ${kept.length === 1 ? "is a role or a rule" : "are roles or rules"}, which only the map's owners and admins change.`);
      }
      const action = change.header.action;
      if (action && granted.some((h) => names(String(h.grant.can), action))) return next(change);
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
      if (!f || (f.type !== "actor" && f.type !== KINDS.group && f.type !== KINDS.role)) refuse("share.not_an_actor", `${id} is not a person, agent or group on this map.`);
      return f!;
    };
    const linkFacts = (id: Id, fields: Record<string, Json>): Fact[] => Object.entries(fields).map(([k, v]) => ["+", id, k, v] as Fact);
    const dropFacts = (id: Id, fields: Record<string, Json>): Fact[] => Object.entries(fields).map(([k, v]) => ["-", id, k, v] as Fact);
    /** The facts that put a person with no node of their own on the map: none, when they are on it. */
    const selfFacts = async (call: ActionContext, me: string, name?: string): Promise<Fact[]> =>
      (await exists(me)) ? [] : linkFacts(me, { type: "actor", title: name ?? nameIn(me), kind: call.caller.actor?.kind ?? "person", status: "active" });
    /**
     * A person still named only from their id (`nameIn`, as share first made them, before a host said what to call
     * them), and their AI clients' agents named from it: renamed with `name`. A name anyone gave stays.
     */
    const unIdFacts = async (me: string, name: string): Promise<Fact[]> => {
      const was = nameIn(me);
      if (was === name) return [];
      const self = await exists(me);
      if (!self || self.title !== was) return [];
      const facts: Fact[] = [["-", me, "title", was], ["+", me, "title", name]];
      const suffix = clientAgent("", me);
      const agents = await sql.query<{ id: string; title: string | null }>(
        `SELECT a.id, a.fields->>'title' AS title FROM ${T.items} a WHERE a.type = 'actor' AND a.fields->>'kind' = 'agent' AND right(a.id, $2) = $1
           AND EXISTS (SELECT 1 FROM ${T.makers} k WHERE k.item = a.id AND k.actor = $3) LIMIT ${LIMIT_MAX}`,
        [suffix, suffix.length, me],
      );
      for (const a of agents) {
        const client = a.id.slice(0, -suffix.length);
        if (CLIENT.test(client) && a.title === `${was}'s ${client}`) facts.push(["-", a.id, "title", a.title], ["+", a.id, "title", `${name}'s ${client}`]);
      }
      return facts;
    };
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
        if (gf.type !== KINDS.group && gf.type !== KINDS.role) refuse("share.not_a_group", `${input.group} is not a group or a role.`);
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
      doc: "Lends your rights to an agent: it sees and does what you may, no higher than can (default share), until until (an ISO date; none, until taken back with share.revoke), and on the items in on and what is part of them only (none: everywhere you may). Lent already, that lending becomes this one: what isn't given is taken off it.",
      input: {
        type: "object",
        properties: {
          agent: { type: "string" },
          can: { type: "string", enum: [...LEVELS] },
          until: { type: "string", description: "An ISO date" },
          on: { type: "array", items: { type: "string" }, description: `Items (at most ${LIMIT_MAX}): only these and their parts` },
        },
        required: ["agent"],
      },
      async run(input: { agent: Id; can?: string; until?: string; on?: Id[] }, call) {
        const me = call.caller.actor?.id;
        if (!me) refuse("share.no_one", "Only a person or an agent lends their rights: this call names no one.");
        await actorOrGroup(input.agent);
        const fields: Record<string, Json> = { type: LINKS.actsFor, from: input.agent, to: me! };
        if (input.can !== undefined) fields.can = levelIn(input.can);
        if (input.until !== undefined) {
          if (Number.isNaN(Date.parse(input.until))) refuse("share.until", "until is a date, such as 2026-12-31.");
          fields.until = input.until;
        }
        if (input.on !== undefined) {
          if (!Array.isArray(input.on) || !input.on.length || input.on.length > LIMIT_MAX || input.on.some((x) => typeof x !== "string")) {
            refuse("share.on", `on names the items it is for: one to ${LIMIT_MAX} ids.`);
          }
          const seen = await levels(me!, input.on);
          const out = input.on.filter((_x, i) => !seen[i]);
          if (out.length) refuse("share.on", `You can't lend rights on what you don't see: ${out.slice(0, 5).join(", ")}.`);
          fields.on = [...new Set(input.on)];
        }
        // Lent already: that lending becomes this one, so narrowing it narrows it (two would give the wider).
        const [had] = await sql.query<{ id: string; fields: Record<string, Json> }>(
          `SELECT id, fields FROM ${T.items} WHERE type = 'acts_for' AND src = $1 AND dst = $2 ORDER BY n LIMIT 1`,
          [input.agent, me],
        );
        if (had) {
          const facts: Fact[] = [];
          for (const k of ["can", "until", "on"]) {
            const was = had.fields[k];
            const now = fields[k];
            if (JSON.stringify(was) === JSON.stringify(now)) continue;
            if (was !== undefined) facts.push(["-", had.id, k, was]);
            if (now !== undefined) facts.push(["+", had.id, k, now]);
          }
          if (facts.length) call.write(facts);
          return { link: had.id };
        }
        const id = newId();
        // The person at a map without sign-in has no node of their own: it is made with the link, so the link holds.
        call.write([...(await selfFacts(call, me!)), ...linkFacts(id, fields)]);
        return { link: id };
      },
    });

    // A person's AI client, on its first call through a host that names them: its agent is made and lent their rights,
    // once. After that, what they set stands: narrowed, it stays narrowed; taken back, it acts for no one.
    register.register({
      name: "share.agent",
      title: "Give your AI client your rights",
      doc: "Makes your AI client's agent on this map (<client>:<you>) and lends it your rights, the first time it calls; once it is there, changes nothing, so a lending you narrowed or took back stays as you left it. Called for you by the adapter a host's session comes through, with `name`, what that host calls you, when it says: your node is made with it, and one still named from your id (a host's account id) is renamed with it, and your agents with it. Narrow it with share.act_for, take it back with share.revoke.",
      input: {
        type: "object",
        properties: {
          client: { type: "string", description: "The client's name, as its agent's id has it: a-z, 0-9, . _ -" },
          name: { type: "string", description: "What the host you came through calls you, for your node while it has no name but your id's: at most 120 long" },
        },
        required: ["client"],
      },
      async run(input: { client: string; name?: string }, call) {
        const me = call.caller.actor?.id;
        if (!me || !me.startsWith("person:")) refuse("share.no_one", "Only a person gives their AI client their rights.");
        if (typeof input.client !== "string" || !CLIENT.test(input.client)) refuse("share.client", "client is the client's name: a-z, 0-9, . _ -, at most 60 long.");
        const given = typeof input.name === "string" && input.name.trim() ? input.name.trim().replace(/\s+/g, " ").slice(0, 120) : undefined;
        const agent = clientAgent(input.client, me!);
        const f = await exists(agent);
        if (f) {
          // Made before: by you, it stands as you left it; by anyone else, it isn't yours to take over.
          const [mine] = await sql.query<{ ok: boolean }>(`SELECT EXISTS (SELECT 1 FROM ${T.makers} WHERE item = $1 AND actor = $2) AS ok`, [agent, me]);
          if (!mine?.ok) refuse("share.not_yours", `${agent} was put on this map by someone else, so it isn't given your rights. An owner of the map can remove it.`);
          const renamed = given ? await unIdFacts(me!, given) : [];
          if (renamed.length) call.write(renamed);
          return { agent, made: false };
        }
        const id = newId();
        const had = await exists(me!);
        const renamed = had && given ? await unIdFacts(me!, given) : [];
        const named = renamed.length ? given! : String(had?.title ?? given ?? nameIn(me!));
        call.write([
          ...renamed,
          ...(await selfFacts(call, me!, given)),
          ...linkFacts(agent, { type: "actor", title: `${named}'s ${input.client}`, kind: "agent", status: "active" }),
          ...linkFacts(id, { type: LINKS.actsFor, from: agent, to: me! }),
        ]);
        return { agent, link: id, made: true };
      },
    });

    // What the Agents view shows: the agents that act for the caller, and the AI clients of theirs that no longer do.
    register.register({
      name: "share.agents",
      title: "The agents that work for you",
      doc: "The agents you lend your rights to, each with what it may do (can, until, on) and whether that has ended; and your AI clients you took them back from. Only yours.",
      input: { type: "object", properties: {} },
      async run(_input: Json, call) {
        const who = whoCalls(call);
        const rows = await sql.query<{ id: string; title: string | null; seen: boolean; link: string | null; can: string | null; until: string | null; on: Json | null; yours: boolean }>(
          `SELECT a.id, a.fields->>'title' AS title, ${fn("can")}($1, a.id, 1) AS seen,
             l.id AS link, l.fields->>'can' AS can, NULLIF(l.fields->>'until', '') AS until, l.fields->'on' AS on,
             EXISTS (SELECT 1 FROM ${T.makers} k WHERE k.item = a.id AND k.actor = $1) AS yours
           FROM ${T.items} a LEFT JOIN ${T.items} l ON l.type = 'acts_for' AND l.src = a.id AND l.dst = $1
           WHERE a.type = 'actor' AND (l.id IS NOT NULL OR (a.fields->>'kind' = 'agent' AND right(a.id, length($2) + 1) = ':' || $2
             AND EXISTS (SELECT 1 FROM ${T.makers} k WHERE k.item = a.id AND k.actor = $1)))
           ORDER BY a.n, l.n LIMIT ${LIMIT_MAX}`,
          [who, who.replace(/^person:/, "")],
        );
        const now = Date.now();
        const suffix = `:${who.replace(/^person:/, "")}`;
        /** The client an agent of yours is: its id before `:<you>`. */
        const clientOf = (id: string) => (id.endsWith(suffix) && CLIENT.test(id.slice(0, -suffix.length)) ? id.slice(0, -suffix.length) : undefined);
        return {
          agents: rows.map((r) => ({
            id: r.id,
            // An agent you can't see is named by its id: the link names it to you already.
            name: r.seen || r.yours ? (r.title ?? r.id) : r.id,
            ...(clientOf(r.id) ? { client: clientOf(r.id) } : {}),
            ...(r.link
              ? {
                  link: r.link,
                  can: levelIn(r.can ?? "share"),
                  ...(r.until ? { until: r.until, ended: Date.parse(r.until) <= now } : {}),
                  ...(Array.isArray(r.on) ? { on: r.on.length, on_ids: r.on } : {}),
                }
              : {}),
          })),
        } as unknown as Json;
      },
    });

    // What the Roles view shows: the roles the caller sees, each grant in words, their members, who could join, and
    // whether the caller may change roles. A share action, so held from no one: each reads only what the caller sees.
    const graph = ctx.get<GraphRead>("graph.read");
    register.register({
      name: "share.roles",
      title: "The roles you can see",
      doc: "The roles you can see, each grant in words and its members; the people, agents, groups and roles you could add to one; and whether you may change roles (the map's owners and admins).",
      input: { type: "object", properties: {} },
      async run(_input: Json, call) {
        const who = whoCalls(call);
        const roles = (await graph.of(KINDS.role, { limit: LIMIT_MAX })).items;
        const members = await Promise.all(roles.map(async (r) => (await graph.links(r.id, { type: LINKS.memberOf, dir: "in" }, { limit: LIMIT_MAX })).items));
        const on = roles.flatMap((r) => (Array.isArray(r.fields.grants) ? (r.fields.grants as unknown as Grant[]) : []).flatMap((g) => ((g.on as { item?: Id })?.item ? [(g.on as { item: Id }).item] : [])));
        const seen = new Map<Id, string>();
        const ids = [...new Set([...members.flat().map((l) => l.from), ...on])];
        for (let i = 0; i < ids.length; i += LIMIT_MAX) for (const it of await graph.get(ids.slice(i, i + LIMIT_MAX))) if (it) seen.set(it.id, String(it.fields.title ?? it.id));
        const people: { id: Id; name: string; kind: string }[] = [];
        for (const kind of ["actor", KINDS.group, KINDS.role]) {
          for (const it of (await graph.of(kind, { limit: LIMIT_MAX })).items) {
            if (it.fields.status && it.fields.status !== "active") continue;
            people.push({ id: it.id, name: String(it.fields.title ?? it.id), kind: kind === "actor" ? String(it.fields.kind ?? "person") : kind });
          }
        }
        const may = !armed || (await open(who)) || (await grantsOf(who)).some((h) => String(h.grant.can).startsWith("role."));
        const cond = titlesOf();
        return {
          may,
          roles: roles.map((r, i) => ({
            id: r.id,
            name: String(r.fields.title ?? r.id),
            admin: r.fields.admin === true,
            grants: (Array.isArray(r.fields.grants) ? (r.fields.grants as unknown as Grant[]) : []).map((g) => {
              const item = (g.on as { item?: Id })?.item;
              return { ...g, words: sayGrant(g, cond, item ? seen.get(item) : undefined) };
            }),
            members: members[i]!.map((l) => ({ link: l.id, id: l.from, name: seen.get(l.from) ?? l.from, you: l.from === who })),
          })),
          people: people.slice(0, LIMIT_MAX),
          conditions: cond,
        } as unknown as Json;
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
              `SELECT id, fields->>'title' AS title, type, fields->>'kind' AS kind FROM ${T.items} WHERE type IN ('actor', 'group', 'role') AND COALESCE(fields->>'status', 'active') = 'active' ORDER BY n LIMIT ${LIMIT_MAX}`,
            )
          : [];
        // A group: its members; an agent: whom it works for. Each as the caller may know: all with share, else their own.
        const [it] = await sql.query<{ type: string; kind: string | null }>(`SELECT type, fields->>'kind' AS kind FROM ${T.items} WHERE id = $1`, [input.item]);
        const kind = it?.type === KINDS.group || it?.type === KINDS.role ? it.type : it?.type === "actor" ? (it.kind ?? "person") : undefined;
        const members =
          kind === KINDS.group || kind === KINDS.role
            ? await sql.query<{ link: string; id: string }>(
                `SELECT l.id AS link, l.src AS id FROM ${T.items} l WHERE l.type = 'member_of' AND l.dst = $1
                   AND ($2 OR l.src IN (SELECT a FROM ${fn("me")}($3))) ORDER BY l.n LIMIT ${LIMIT_MAX}`,
                [input.item, all, who],
              )
            : [];
        const lent =
          kind === "agent"
            ? await sql.query<{ link: string; to: string; can: string | null; until: string | null; on: Json | null }>(
                `SELECT l.id AS link, l.dst AS to, l.fields->>'can' AS can, NULLIF(l.fields->>'until', '') AS until, l.fields->'on' AS on
                 FROM ${T.items} l WHERE l.type = 'acts_for' AND l.src = $1
                   AND ($2 OR l.dst IN (SELECT a FROM ${fn("me")}($3)) OR l.src IN (SELECT a FROM ${fn("me")}($3))) ORDER BY l.n LIMIT ${LIMIT_MAX}`,
                [input.item, all, who],
              )
            : [];
        // The roles whose grants reach it, and whose condition holds of it: with share on it, every one; else yours.
        // On an open map too, as its shares are: kept for when it is shared.
        const roles = await sql.query<{ role: string; name: string; grant: Grant; yours: boolean }>(
              `WITH RECURSIVE up(x, d) AS (SELECT $1::text, 0 UNION SELECT l.dst, up.d + 1 FROM ${T.items} l JOIN up ON l.src = up.x WHERE l.type = 'part_of' AND up.d < 64)
               SELECT r.id AS role, COALESCE(r.fields->>'title', r.id) AS name, g AS grant, EXISTS (SELECT 1 FROM ${fn("me")}($3) m WHERE m.a = r.id) AS yours
               FROM ${T.items} r ${grantRows}
               WHERE r.type = 'role' AND g->>'can' = ANY($4)
                 AND ((g->'on'->>'item') IN (SELECT x FROM up) OR (g->'on'->>'kind') = (SELECT i.type FROM ${T.items} i WHERE i.id = $1))
                 AND ${fn("when")}(g->'when', (SELECT i.fields FROM ${T.items} i WHERE i.id = $1), $3)
                 AND ($2 OR EXISTS (SELECT 1 FROM ${fn("me")}($3) m WHERE m.a = r.id))
               ORDER BY r.n LIMIT ${LIMIT_MAX}`,
              [input.item, all, who, LEVELS],
            );
        const t = await titles([...new Set([...rows.flatMap((r) => [r.dst, r.src]), ...members.map((x) => x.id), ...lent.map((x) => x.to), ...roles.flatMap((r) => ((r.grant.on as { item?: Id })?.item ? [(r.grant.on as { item: Id }).item] : []))])]);
        const condTitles = titlesOf();
        return {
          roles: roles.map((r) => {
            const on = (r.grant.on as { item?: Id })?.item;
            return {
              role: r.role,
              name: r.name,
              can: levelIn(r.grant.can),
              words: sayGrant(r.grant, condTitles, on ? t.get(on) : undefined),
              ...(on && on !== input.item ? { through: on, through_name: t.get(on) ?? on } : {}),
              yours: r.yours,
            };
          }),
          ...(kind ? { kind } : {}),
          ...(kind === KINDS.group || kind === KINDS.role ? { members: members.map((x) => ({ link: x.link, id: x.id, name: t.get(x.id) ?? x.id, mine: x.id === who })) } : {}),
          ...(kind === "agent"
            ? {
                lent: lent.map((x) => ({
                  link: x.link,
                  to: x.to,
                  name: t.get(x.to) ?? x.to,
                  can: levelOf(x.can ? LEVELS.indexOf(x.can as Level) + 1 : 4),
                  ...(x.until ? { until: x.until } : {}),
                  ...(Array.isArray(x.on) ? { on: x.on.length } : {}),
                  mine: x.to === who,
                })),
              }
            : {}),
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
          ...(all ? { choices: people.map((p) => ({ id: p.id, name: p.title ?? p.id, kind: p.type === "actor" ? (p.kind ?? "person") : p.type })) } : {}),
        } as unknown as Json;
      },
    });
  },
};

export default share;
