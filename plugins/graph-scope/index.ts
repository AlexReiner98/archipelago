/**
 * The graph-scope plugin: reads of granted types only, and the record of
 * them. Provides graph.scoped and graph.reads (spec/graph.md, proposed
 * edition 13), and `graph-scope.state`, its own key: what is granted, and
 * how much of the record is kept.
 *
 * - Grants are config, by plugin id: `{ grants: { "<plugin>": ["<type>"] } }`.
 *   None by default, and a plugin with none is refused. A grant of the wrong
 *   shape stops this plugin from loading, rather than meaning something else.
 * - Who reads is the calling context's, taken as the read begins.
 * - What comes back is checked too, so a graph that returned another type
 *   than the one asked for would be refused, not passed on.
 * - Each read is recorded before it is answered (log.ts). A read that was
 *   allowed and failed is recorded as allowed, with nothing returned.
 *
 * It never goes to the page: every page call comes from the bridge, so
 * a grant to it would be one to every plugin there (serve.ts).
 *
 * Injects graph.read. Writes nothing to the map.
 */
import { Refused, type Caller, type PluginId, type Time } from "../../spec/common.ts";
import { LIMIT_MAX, TYPE_NOT_GRANTED, type GraphRead, type GraphReads, type GraphScoped, type Item } from "../../spec/graph.ts";
import type { Context, Plugin } from "../../runtime/core.ts";
import { ReadLog } from "./log.ts";

export interface GraphScopeConfig {
  /** The types each plugin may read through graph.scoped, by plugin id. Default none. */
  grants?: Record<PluginId, string[]>;
  /** How many records to keep, the newest. Default 10000. */
  keep?: number;
}

/** This plugin's own key. */
export const STATE = "graph-scope.state";

/** `graph-scope.state`: what is granted, and how much of the record is kept. */
export interface ScopeState {
  state(): Promise<{ grants: { plugin: PluginId; types: string[] }[]; keep: number; kept: number; since: Time }>;
}

export const KEEP = 10_000;
/** The longest type kept in a record or said in a refusal: a caller may ask for anything. */
export const TYPE_MAX = 200;

/** The grants a config gives. Throws when one isn't a list of types. */
export function grantsOf(grants: unknown): Map<PluginId, ReadonlySet<string>> {
  if (grants === undefined) return new Map();
  if (grants === null || typeof grants !== "object" || Array.isArray(grants)) throw new Error("graph-scope: grants is an object, { \"<plugin id>\": [\"<type>\"] }");
  return new Map(
    Object.entries(grants).map(([plugin, types]) => {
      if (!Array.isArray(types) || types.some((t) => typeof t !== "string" || !t)) throw new Error(`graph-scope: grants for ${plugin} is a list of types, ["<type>"]`);
      return [plugin, new Set<string>(types)];
    }),
  );
}

const NONE: ReadonlySet<string> = new Set();
const short = (type: string) => (type.length > TYPE_MAX ? `${type.slice(0, TYPE_MAX)}…` : type);
const refused = (message: string) => new Refused({ code: TYPE_NOT_GRANTED, message, by: { plugin: "graph-scope" } });

const graphScope: Plugin<GraphScopeConfig> = {
  id: "graph-scope",
  about: "Lets a plugin read only the types granted to it, and records each of those reads.",
  category: "data",
  inject: ["graph.read"],
  apply(ctx: Context, config: GraphScopeConfig = {}) {
    const graph = ctx.get<GraphRead>("graph.read");
    const grants = grantsOf(config.grants);
    const keep = config.keep ?? KEEP;
    if (!Number.isInteger(keep) || keep < 1) throw new Error("graph-scope: keep is a whole number of records, at least 1");
    const log = new ReadLog(keep, (err) => ctx.runtime.report(ctx.fiber, err));

    /** Makes one read and leaves its one record. `asked` is the type asked for, when the read takes one. */
    const recorded = async <T>(caller: Caller, method: string, asked: string[], read: (granted: ReadonlySet<string>, plugin: PluginId) => Promise<{ value: T; types: string[]; count: number }>): Promise<T> => {
      // The caller is read live: what it is now is who began this read.
      const { plugin, actor, run } = caller;
      const who = { plugin, ...(actor ? { actor: { id: actor.id, kind: actor.kind } } : {}), ...(run !== undefined ? { run } : {}) };
      let out: { value: T; types: string[]; count: number };
      try {
        out = await read(grants.get(plugin) ?? NONE, plugin);
      } catch (err) {
        log.add({ ...who, method, types: asked, count: 0, ok: !(err instanceof Refused) });
        throw err;
      }
      log.add({ ...who, method, types: out.types, count: out.count, ok: true });
      return out.value;
    };

    /** A read of one type: checked before it is made, and what it returns checked too. */
    const ofType = <T extends Item>(caller: Caller, method: string, type: unknown, read: (type: string) => Promise<{ items: T[]; next?: string }>) => {
      // graph.read takes a missing link type as every type, so only a string that is granted goes on.
      const asked = typeof type === "string" ? [short(type)] : [];
      return recorded(caller, method, asked, async (granted, plugin) => {
        if (typeof type !== "string" || !granted.has(type)) {
          const what = asked[0] ? `the type ${asked[0]}` : "a read that names no type";
          throw refused(`${plugin} isn't granted ${what}. Types are granted by name in graph-scope's config: grants, under ${plugin}.`);
        }
        const value = await read(type);
        if (value.items.some((i) => i.type !== type)) throw refused(`The graph returned other types than ${asked[0]}, so nothing was passed on to ${plugin}.`);
        return { value, types: asked, count: value.items.length };
      });
    };

    ctx.provide<GraphScoped>("graph.scoped", (caller) => ({
      get: (ids) =>
        recorded(caller, "get", [], async (granted, plugin) => {
          if (!granted.size) throw refused(`${plugin} isn't granted any type. Types are granted by name in graph-scope's config: grants, under ${plugin}.`);
          const value = await graph.get(ids.slice(0, LIMIT_MAX));
          const found = value.filter((i) => i !== null);
          // Neither the item nor its type is named: that it is there is all a refusal tells.
          if (found.some((i) => !granted.has(i.type))) throw refused(`One of these items has a type ${plugin} isn't granted, so none is returned. Ask for items of the types granted to it.`);
          return { value, types: [...new Set(found.map((i) => short(i.type)))].sort(), count: found.length };
        }),
      of: (type, page) => ofType(caller, "of", type, (t) => graph.of(t, page)),
      links: (id, opts, page) => {
        // Read once: what is checked is what is asked for.
        const { type, dir } = opts ?? {};
        return ofType(caller, "links", type, (t) => graph.links(id, { type: t, dir }, page));
      },
    }));

    ctx.provide<GraphReads>("graph.reads", (_caller, from) => ({
      list: async (filter, page) => log.list(filter, page),
      watch: (filter, on) => from.effect(() => log.watch(filter, on)),
    }));

    ctx.provide<ScopeState>(STATE, () => ({
      state: async () => ({
        grants: [...grants].map(([plugin, types]) => ({ plugin, types: [...types].sort() })).sort((a, b) => a.plugin.localeCompare(b.plugin)),
        keep: log.keep,
        kept: log.size,
        since: log.since,
      }),
    }));
  },
};

export default graphScope;
