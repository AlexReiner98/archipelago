/**
 * The mcp plugin: the tools every harness gives an agent to reach the map,
 * added to the adapter's MCP server through `mcp.host`: `recall`,
 * `remember`, `forget` and `do`, the memory surface (memory.ts,
 * [spec/memory.md](../../spec/memory.md)). Generic: they know bases and
 * field kinds, never a type's name.
 *
 * It holds an index of the map (every item and link of a type defined now)
 * that `recall` searches, and reads each answer again as the caller. The
 * map's declared actions are recalled too (`action.list`), each with whether
 * the caller may run it (`action.may`), and `do` runs one as the caller:
 * four tools, whatever plugins the map has.
 *
 * The earlier tools (`hear`, `act`, `get`, `query`, `tell`, `run`) went in
 * #129. The nodes they left on a map (a tool's description, `tool_text`,
 * and a refusal's words) stay as they are, and are never recalled.
 */
import type { ActionHintsRead, ActionList, ActionMay, ActionRegister } from "../../spec/action.ts";
import type { Committed } from "../../spec/changeset.ts";
import type { Authority, Dispose, Id, Json } from "../../spec/common.ts";
import { META } from "../../spec/common.ts";
import type { GraphRead, GraphWatch, Item } from "../../spec/graph.ts";
import { LIMIT_MAX } from "../../spec/graph.ts";
import type { LinkInfo, TypeInfo, TypesRead } from "../../spec/types.ts";
import type { Context, Plugin } from "../../runtime/core.ts";
import type { Index, Row, Wire } from "../find/query.ts";
import type { McpHost, ToolRun } from "./host.ts";
import { HOST } from "./host.ts";
import { memoryActions, memoryTools } from "./memory.ts";

const NO_RUN = "No run is known here yet: the harness hasn't said whose call this is.";

export interface McpConfig {
  /** Names the earlier tools' description nodes said they were for: `tool_text`. Never recalled. */
  kind?: string;
}

const mcp: Plugin<McpConfig> = {
  id: "mcp",
  about: "The tools an agent uses to recall, remember and forget on the map, and to run its actions.",
  category: "agents",
  inject: [HOST, "graph.read", "graph.watch", "types.read", "action.register", "action.list", "action.may", "action.hints"],
  async apply(ctx: Context, config: McpConfig = {}) {
    const host = ctx.get<McpHost>(HOST);
    const graph = ctx.get<GraphRead>("graph.read");
    const live = ctx.get<GraphWatch>("graph.watch");
    const typesRead = ctx.get<TypesRead>("types.read");
    const KIND = config.kind ?? "tool_text";
    /**
     * The graph as a run reads it: through a context that names the run's actor
     * and run, so its reads are that actor's (`caller.as`, the database's
     * `app.actor`), never this plugin's. A call whose run isn't known reads as
     * this plugin, as before.
     */
    const reads = new Map<string, GraphRead>();
    /** A run as its calls are made: its actor and run, and the person it acts for when an app's call is theirs (`ToolRun.for`). */
    const metaOf = (run: ToolRun) => ({ [META.actor]: run.actor, [META.run]: run.run, ...(run.for ? { [META.for]: run.for } : {}) });
    const keyOf = (run: ToolRun) => (run.for ? `${run.run}\n${run.for.id}` : run.run);
    const readAs = (run: ToolRun | undefined): GraphRead => {
      if (!run) return graph;
      const key = keyOf(run);
      let r = reads.get(key);
      if (!r) {
        if (reads.size >= 256) reads.clear();
        r = ctx.intercept(metaOf(run)).get<GraphRead>("graph.read");
        reads.set(key, r);
      }
      return r;
    };
    /** Whether the run may run each action: `action.may` as the run's actor, the same way. */
    const may = ctx.get<ActionMay>("action.may");
    const mays = new Map<string, ActionMay>();
    const mayAs = (run: ToolRun | undefined): ActionMay => {
      if (!run) return may;
      const key = keyOf(run);
      let m = mays.get(key);
      if (!m) {
        if (mays.size >= 256) mays.clear();
        m = ctx.intercept(metaOf(run)).get<ActionMay>("action.may");
        mays.set(key, m);
      }
      return m;
    };
    const declared = ctx.get<ActionList>("action.list");
    const hints = ctx.get<ActionHintsRead>("action.hints");

    // ---- The map, held for recall: every item and link of a type defined now.
    const items = new Map<Id, Row>();
    const links = new Map<Id, Wire>();
    let byType = new Map<string, TypeInfo>();
    let linkTypes: LinkInfo[] = [];
    const current: Index = { items, links, type: (n) => byType.get(n) };
    const put = (id: Id, type: string, f: Record<string, Json>) => {
      if (typeof f.from === "string" && typeof f.to === "string") links.set(id, { id, type, fields: f, from: f.from, to: f.to });
      else items.set(id, { id, type, fields: f });
    };
    const known = (t: Json | undefined) => typeof t === "string" && (byType.has(t) || linkTypes.some((l) => l.name === t));
    const apply = (c: Committed) => {
      const touched = new Map<Id, Record<string, Json>>();
      // An item the index didn't hold (its type wasn't shown) that this set gives a shown type: read it whole, since
      // the set holds only what changed (a node moved to a record keeps its title).
      const unseen = new Set<Id>();
      for (const [op, id, field, value] of c.facts) {
        if (!touched.has(id)) {
          const had = items.get(id) ?? links.get(id);
          if (!had) unseen.add(id);
          touched.set(id, had ? { type: had.type, ...had.fields } : {});
        }
        const f = touched.get(id)!;
        if (op === "+") f[field] = value;
        else delete f[field];
      }
      const whole: Id[] = [];
      for (const [id, f] of touched) {
        items.delete(id);
        links.delete(id);
        if (!known(f.type)) continue;
        const { type, ...fields } = f;
        put(id, String(type), fields);
        if (unseen.has(id)) whole.push(id);
      }
      for (let i = 0; i < whole.length; i += LIMIT_MAX) {
        const part = whole.slice(i, i + LIMIT_MAX);
        void graph.get(part).then((got) => {
          for (const it of got) if (it && known(it.type) && (items.has(it.id) || links.has(it.id))) put(it.id, it.type, it.fields);
        });
      }
    };
    let stopLive: Dispose | undefined;
    // Whether this load is over: from when it starts to unload, and still once the plugin has loaded again (its
    // context is the same then). The types leave while it does, and a read begun before may end after.
    let undone = false;
    const leaving = () => undone || !ctx.fiber.accepting();
    const readAll = async () => {
      const cursor = await graph.now();
      if (leaving()) return;
      const all = typesRead.all();
      byType = new Map(all.types.map((t) => [t.name, t]));
      linkTypes = all.links;
      const names = [...byType.keys(), ...linkTypes.map((l) => l.name)];
      const fresh: Item[] = [];
      for (const name of names) {
        for (let p = await graph.of(name, { limit: LIMIT_MAX }); ; p = await graph.of(name, { limit: LIMIT_MAX, after: p.next })) {
          if (leaving()) return;
          fresh.push(...p.items);
          if (!p.next) break;
        }
      }
      items.clear();
      links.clear();
      for (const it of fresh) put(it.id, it.type, it.fields);
      await stopLive?.();
      if (leaving()) return;
      stopLive = live.watch({ types: names, after: cursor }, apply);
    };
    // One read at a time: two at once would each leave a watch, and the older could end last, with the types as they
    // were. Types that change during one are read once more after it, which also makes up for that one failing.
    let reading = false;
    let again = false;
    const follow = async () => {
      again = true;
      if (reading) return;
      reading = true;
      try {
        while (again && !leaving()) {
          again = false;
          try {
            await readAll();
          } catch (err) {
            if (!again) throw err;
          }
        }
      } finally {
        reading = false;
      }
    };
    ctx.effect(() => () => {
      undone = true;
      void stopLive?.();
    });
    typesRead.watch(() => void follow().catch((err) => ctx.runtime.report(ctx.fiber, err)));
    await follow();

    // ---- The memory surface (spec/memory.md): its descriptions are fixed, the same in every client.
    // An agent's own judgement, unless the adapter says a person drove the call (an app acting as them: `ToolRun.authority`).
    const asAgent = (run: ToolRun): Authority => run.authority ?? { of: "agent", basis: `asked for in run ${run.run}` };
    const register = ctx.get<ActionRegister>("action.register");
    const typeInfo = (n: string): TypeInfo | undefined => byType.get(n);
    for (const a of memoryActions({ graph, type: typeInfo })) register.register(a);
    // The harness's own nodes (an earlier tool's description, a refusal's words) are not memory.
    const internal = (r: Row) =>
      r.fields.kind === KIND || (typeof r.fields.when === "string" && r.fields.when.startsWith("Refused ("));
    for (const t of memoryTools({ index: current, graph, readAs, type: typeInfo, internal, authority: asAgent, actions: () => declared.list(), hints: (n) => hints.hints(n), mayAs, noRun: NO_RUN })) host.add(t);
  },
};

export default mcp;
