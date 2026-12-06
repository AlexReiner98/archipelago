/**
 * A map in memory, to test a plugin on: the basic plugins of a map, the
 * ones a test adds, and the plugin itself. Nothing is written to disk and
 * nothing listens on a port. Node only.
 *
 *   const map = await testMap([server, view]);
 *   const out = await map.person.act("plants.water", { name: "Fern" });
 *   await map.person.undo(out.change);
 *   assert.deepEqual(await map.unload(), []);
 */
import type { ActionInvoke, ActionList, Outcome } from "../spec/action.ts";
import { UNDO } from "../spec/action.ts";
import type { Actor, Json } from "../spec/common.ts";
import { Refused } from "../spec/common.ts";
import type { GraphRead, GraphStage } from "../spec/graph.ts";
import type { FillDef, SlotFill } from "../spec/slot.ts";
import { fillKey } from "../spec/slot.ts";
import type { TypesRead } from "../spec/types.ts";
import { Runtime, type Plugin } from "../runtime/core.ts";
import { Loader, type Entry } from "../runtime/loader.ts";
import action from "../plugins/action/index.ts";
import actor from "../plugins/actor/index.ts";
import graph from "../plugins/graph/index.ts";
import history from "../plugins/history/index.ts";
import items from "../plugins/items/index.ts";
import links from "../plugins/links/index.ts";
import question from "../plugins/question/index.ts";
import record from "../plugins/record/index.ts";
import schema from "../plugins/schema/index.ts";
import types from "../plugins/types/index.ts";
import work from "../plugins/work/index.ts";
import { SHARED_KEYS, type BoxCheck } from "./remote.ts";

/**
 * `box.check` on a map in memory, for a plugin written to run at a
 * distance (`testMap(plugins, { shared: true })`): before a change set
 * touching an item of one of its types is saved, the check answers, and
 * its words refuse it, as the bridge does on a team's map.
 */
const boxCheck: Plugin = {
  id: "test-box-check",
  inject: ["graph.stage", "graph.read"],
  apply(ctx) {
    const stage = ctx.get<GraphStage>("graph.stage");
    const graph = ctx.get<GraphRead>("graph.read");
    ctx.provide("box.check", (caller, from): BoxCheck => ({
      check: (name, types, fn) => {
        const off = from.effect(() =>
          stage.stage(async (change, next) => {
            if (change.header.undoes === undefined) {
              const touched = new Set(change.facts.filter((f) => f[2] === "type").map((f) => String(f[3])));
              const ids = [...new Set(change.facts.map((f) => f[1]))].slice(0, 100);
              for (const item of await graph.get(ids)) if (item) touched.add(item.type);
              if (types.some((t) => touched.has(t))) {
                const said = await fn(change);
                if (said !== true) throw new Refused({ code: "bridge.refused", message: `${caller.plugin}'s check ${name}: ${String(said)}`, by: { plugin: caller.plugin, node: name } });
              }
            }
            return next(change);
          }),
        );
        return async () => void (await off());
      },
    }));
  },
};

/** The plugins every test map has. */
const BASE: Plugin[] = [graph, action, types, work, question, record, actor, links, items, schema, history];

/** Who acts in a test: a person, or an agent in a run. */
export interface Acting {
  act<O extends Json = any>(action: string, input: Json): Promise<Outcome<O>>;
  undo(change: string | undefined): Promise<Outcome>;
}

export interface TestMap {
  person: Acting;
  agent: Acting;
  /** Anyone else; with `run`, as that run. */
  as(actor: Actor, run?: string): Acting;
  /** The map, read. */
  graph: GraphRead;
  /** What is registered now, by everyone: actions, types, kinds of link, page fills and capabilities, each `kind name`, sorted. */
  registered(): string[];
  /** The page fills now. They are kept, not drawn. */
  fills(): FillDef[];
  /** What a plugin threw, outside a call that answers with it. A test checks it is empty. */
  errors: unknown[];
  /**
   * Unloads the tested plugins, leaving the rest, and returns what they
   * left registered: none, when all they added went. What they saved on
   * the map stays, for undo to take back. A timer or a listener added
   * without `ctx.effect` can't be seen here.
   */
  unload(): Promise<string[]>;
  /** Unloads everything. */
  close(): Promise<void>;
}

/**
 * Starts a map with `plugins` on it, server and page sides alike. `extra`
 * loads before them: a stand-in for something else they inject, say.
 * `shared` tests plugins written to run at a distance: it refuses one that
 * injects a key outside `SHARED_KEYS` (sdk/remote.ts), and gives
 * `box.check`. Throws when one of them doesn't load, saying why.
 */
export async function testMap(plugins: Plugin[], { extra = [], shared = false }: { extra?: Plugin[]; shared?: boolean } = {}): Promise<TestMap> {
  // At a distance a plugin is given SHARED_KEYS and nothing else: a key outside them would leave it waiting on a team's map.
  if (shared) {
    const outside = plugins.flatMap((p) => (p.inject ?? []).filter((k) => !SHARED_KEYS.includes(k)).map((k) => `${p.id} injects ${k}`));
    if (outside.length) throw new Error(`not loaded at a distance: ${outside.join("; ")}; a team's map gives a plugin there only ${SHARED_KEYS.join(", ")}`);
    extra = [boxCheck, ...extra];
  }
  const errors: unknown[] = [];
  const runtime = new Runtime();
  runtime.onError = (_fiber, error) => void errors.push(error);

  const fills: { plugin: string; def: FillDef }[] = [];
  const slots: Plugin = {
    id: "test-slots",
    apply(ctx) {
      ctx.provide<SlotFill>("slot.fill", (caller, from) => ({
        fill: (def) =>
          from.effect(() => {
            const one = { plugin: caller.plugin, def: def as FillDef };
            fills.push(one);
            return () => void fills.splice(fills.indexOf(one), 1);
          }),
      }));
    },
  };
  const probe: Plugin = { id: "test-probe", inject: ["action.invoke", "action.list", "graph.read", "types.read"], apply() {} };

  // Entries by number: a plugin's server and page sides share an id.
  const before = [...BASE, slots, probe, ...extra];
  const all = [...before, ...plugins];
  const tree = (list: Plugin[]): Entry[] => list.map((p, i) => ({ id: `${i}-${p.id}`, plugin: String(i) }));
  const url = "mem:/plugins/";
  const loader = new Loader(runtime, { base: url, import: async (at) => ({ default: all[Number(at.slice(url.length))] }) });

  const ctx = () => loader.fiber(tree(all)[before.indexOf(probe)]!.id)!.ctx;
  const registered = () => {
    const { types: kinds, links: linked } = ctx().get<TypesRead>("types.read").all();
    return [
      ...ctx().get<ActionList>("action.list").list().map((a) => `action ${a.name}`),
      ...kinds.map((t) => `type ${t.name}`),
      ...linked.map((l) => `link ${l.name}`),
      ...fills.map((f) => `fill ${f.def.slot} ${fillKey({ plugin: f.plugin, name: f.def.name })}`),
      ...runtime.keys().map((k) => `capability ${k}`),
    ].sort();
  };
  const as = (who: Actor, run?: string): Acting => {
    const invoke = ctx().intercept({ actor: who, ...(run ? { run } : {}) }).get<ActionInvoke>("action.invoke");
    const act: Acting["act"] = (name, input) =>
      invoke.invoke({ action: name, input, authority: { of: who.kind === "person" ? "human" : "agent", basis: "a test" }, reason: "a test" });
    return {
      act,
      undo: async (change) => {
        if (!change) throw new Error("nothing to undo: the call made no change");
        return act(UNDO, { change });
      },
    };
  };

  try {
    await loader.apply(tree(before));
    await runtime.settle();
    const was = registered();
    await loader.apply(tree(all));
    await runtime.settle();
    const off = loader.status().slice(before.length).filter((s) => s.state !== "active");
    if (off.length) {
      const why = off.map((s) => `${s.id.replace(/^\d+-/, "")} is ${s.state}${s.missing?.length ? ` for ${s.missing.join(", ")} (give a stand-in in extra)` : ""}${s.error ? `: ${s.error}` : ""}`);
      throw new Error(`not loaded: ${why.join("; ")}`);
    }
    return {
      person: as({ id: "person:pat", kind: "person" }),
      agent: as({ id: "agent:test", kind: "agent" }, "run-test"),
      as,
      graph: ctx().get<GraphRead>("graph.read"),
      registered,
      fills: () => fills.map((f) => f.def),
      errors,
      unload: async () => {
        await loader.apply(tree(before));
        await runtime.settle();
        return registered().filter((r) => !was.includes(r));
      },
      close: async () => {
        await loader.apply([]);
        await runtime.settle();
      },
    };
  } catch (error) {
    await loader.apply([]);
    throw error;
  }
}
