/**
 * The action plugin: the one way anyone changes anything. Provides
 * action.register, action.list, action.invoke, action.attest (edition
 * 11: a change on a test's word), action.refusals (edition 13: the
 * record of every refused call), action.guard (edition 20: checks a
 * call passes before it runs) and action.may (edition 22: whether the
 * caller may run an action, from what the guards say), action.hints
 * (edition 22: the hints each action was declared with) (spec/action.md),
 * and is the only plugin
 * given graph.commit. An input that doesn't fit its action's schema is
 * refused with how to fix it (input.ts, edition 11).
 *
 * Who is calling is read from the calling context: the actor and run that
 * interception set, else the calling plugin itself. Everything an action
 * writes, with the actions it calls, is one change set, committed when the
 * outermost action returns, or nothing at all.
 */
import type { ActionAttest, ActionContext, ActionDef, ActionGuard, ActionInfo, ActionInvoke, ActionHintsRead, ActionList, ActionMay, ActionRefusals, ActionRegister, GuardCall, HintedActionDef, May, MayCall, Outcome } from "../../spec/action.ts";
import { LIMIT_MAX } from "../../spec/graph.ts";
import type { Fact } from "../../spec/changeset.ts";
import type { Actor, Authority, Caller, CallerFor, Dispose, Json, Refusal } from "../../spec/common.ts";
import { Refused } from "../../spec/common.ts";
import { UNDO } from "../../spec/action.ts";
import { check, message } from "./input.ts";
import { RefusalLog } from "./refusals.ts";
import type { GraphCommit, GraphRead, GraphSight } from "../../spec/graph.ts";
import type { Called, Context, Plugin } from "../../runtime/core.ts";

interface Registered {
  def: ActionDef<any, any>;
  plugin: string;
}

function refusalOf(err: unknown, action: string): Refusal {
  if (err instanceof Refused) return err.refusal;
  const r = (err as { refusal?: Refusal })?.refusal;
  if (r?.code) return r;
  return { code: "action.failed", message: `${action} failed: ${(err as Error)?.message ?? String(err)}`, by: { plugin: "action" } };
}

export interface ActionConfig {
  /** How many refusals `action.refusals` keeps, the newest. Default 1000. */
  keep?: number;
}

const action: Plugin<ActionConfig> = {
  id: "action",
  about: "Makes every change to the map, so each one can be undone.",
  category: "system",
  inject: ["graph.commit", "graph.read", "graph.sight"],
  apply(ctx: Context, config: ActionConfig = {}) {
    const keep = config.keep ?? 1000;
    if (!Number.isInteger(keep) || keep < 1) throw new Error("action: keep is a whole number of refusals, at least 1");
    const refusals = new RefusalLog(keep, (err) => ctx.runtime.report(ctx.fiber, err));
    /** Every refused call is recorded (edition 13), then answered. */
    const record = <O extends Json>(caller: Caller, call: { action: string; authority: Authority; reason: string }, out: Outcome<O>): Outcome<O> => {
      if (!out.ok) {
        refusals.add({
          action: String(call.action),
          plugin: caller.plugin,
          ...(caller.actor ? { actor: caller.actor } : {}),
          ...((caller as CallerFor).for ? { for: (caller as CallerFor).for } : {}),
          ...(caller.run ? { run: caller.run } : {}),
          authority: call.authority,
          reason: String(call.reason ?? ""),
          refused: out.refused,
        });
      }
      return out;
    };
    const commit = ctx.get<GraphCommit>("graph.commit");
    const graph = ctx.get<GraphRead>("graph.read");
    const actions = new Map<string, Registered>();
    /** Checks every outermost call passes before its action runs (edition 20). */
    const guards = new Set<(call: GuardCall) => void | Promise<void>>();
    /** What each guard says of an action before its input is given (edition 22), for action.may. */
    const mays = new Set<(call: MayCall) => May | undefined | Promise<May | undefined>>();
    const watchers = new Set<() => void>();
    const changed = () => {
      for (const on of [...watchers]) {
        try {
          on();
        } catch (err) {
          ctx.runtime.report(ctx.fiber, err);
        }
      }
    };

    ctx.provide<ActionRegister>("action.register", (caller, from) => ({
      register(def): Dispose {
        if (!def.name.startsWith(`${caller.plugin}.`)) {
          throw new Refused({ code: "action.name_outside", message: `${caller.plugin} may only register actions named ${caller.plugin}.…, not ${def.name}.`, by: { plugin: "action" } });
        }
        if (actions.has(def.name)) {
          throw new Refused({ code: "action.name_taken", message: `An action ${def.name} is already registered.`, by: { plugin: "action" } });
        }
        return from.effect(() => {
          actions.set(def.name, { def, plugin: caller.plugin });
          changed();
          return () => {
            actions.delete(def.name);
            changed();
          };
        });
      },
    }));

    ctx.provide<ActionList>("action.list", (_caller, from) => ({
      list: (): ActionInfo[] =>
        [...actions.values()].map(({ def, plugin }) => ({
          name: def.name,
          title: def.title,
          input: def.input,
          plugin,
          ...(def.doc ? { doc: def.doc } : {}),
          ...(def.output ? { output: def.output } : {}),
        })),
      watch(on): Dispose {
        return from.effect(() => {
          watchers.add(on);
          return () => watchers.delete(on);
        });
      },
    }));

    /** Runs an action as `caller`, its change set made by `by` (the caller's actor, else the plugin itself). */
    const invoke = async <O extends Json = Json>(caller: Caller, call: { action: string; input: Json; authority: Authority; reason: string }, by?: Actor): Promise<Outcome<O>> => {
        const outer = actions.get(call.action);
        if (!outer) {
          return { ok: false, refused: { code: "action.unknown", message: `No action ${call.action} is registered now.`, by: { plugin: "action" } } };
        }
        const facts: Fact[] = [];
        /** The set the reserved undo action undid in this call, for the header's `undoes`. */
        let undoes: string | undefined;
        let depth = 0;
        const run = async (name: string, input: Json): Promise<Json> => {
          const r = actions.get(name);
          if (!r) throw new Refused({ code: "action.unknown", message: `No action ${name} is registered now.`, by: { plugin: "action" } });
          // An input that doesn't fit the declared schema: what to fix, and the input fixed (edition 11).
          const wrong = check(r.def.input, input);
          if (wrong) throw new Refused({ code: "action.input", message: message(name, wrong), by: { plugin: "action" }, detail: wrong as unknown as Json });
          // The outermost action only: what it calls is its own doing.
          if (!depth) for (const g of [...guards]) await g({ action: name, title: r.def.title, input, caller });
          depth++;
          const actx: ActionContext = {
            caller,
            authority: call.authority,
            reason: call.reason,
            write: (f) => void facts.push(...f),
            written: () => facts,
            call: (n, i) => run(n, i) as Promise<any>,
          };
          const out = await r.def.run(input, actx);
          if (name === UNDO && undoes === undefined) undoes = String((input as { change?: Json }).change);
          return out;
        };
        try {
          const output = (await run(call.action, call.input)) as O;
          if (!facts.length) return { ok: true, output };
          const actor: Actor = by ?? caller.actor ?? { id: `plugin:${caller.plugin}`, kind: "agent" };
          const committed = await commit.commit({
            header: {
              actor,
              ...(!by && (caller as CallerFor).for ? { for: (caller as CallerFor).for } : {}),
              authority: call.authority,
              plugin: { id: outer.plugin },
              action: call.action,
              reason: call.reason,
              time: new Date().toISOString(),
              ...(undoes !== undefined ? { undoes } : {}),
              ...(caller.run ? { run: caller.run } : {}),
            },
            facts,
          });
          return { ok: true, output, change: committed.id, committed };
        } catch (err) {
          return { ok: false, refused: refusalOf(err, call.action) };
        }
    };

    ctx.provide<ActionGuard>("action.guard", (_caller, from) => ({
      guard(check, may): Dispose {
        return from.effect(() => {
          guards.add(check);
          if (may) mays.add(may);
          return () => {
            guards.delete(check);
            if (may) mays.delete(may);
          };
        });
      },
    }));

    // The hints each action was declared with (edition 22), only as booleans.
    ctx.provide<ActionHintsRead>("action.hints", () => ({
      hints: (names) =>
        names.slice(0, LIMIT_MAX).map((name) => {
          const r = actions.get(name);
          if (!r) return null;
          const d = r.def as HintedActionDef<any, any>;
          return {
            ...(typeof d.readOnly === "boolean" ? { readOnly: d.readOnly } : {}),
            ...(typeof d.destructive === "boolean" ? { destructive: d.destructive } : {}),
          };
        }),
    }));

    // Whether the caller may run each action, before its input is given: no if a guard says no, else yes, narrowed by
    // each where. A guard that can't say (it throws) is taken as no, in its own words.
    ctx.provide<ActionMay>("action.may", (caller: Caller) => ({
      async may(names) {
        const out: (May | null)[] = [];
        for (const name of names.slice(0, LIMIT_MAX)) {
          const r = actions.get(name);
          if (!r) {
            out.push(null);
            continue;
          }
          const where: string[] = [];
          let no: May | undefined;
          for (const m of [...mays]) {
            let said: May | undefined;
            try {
              said = await m({ action: name, title: r.def.title, caller });
            } catch (err) {
              said = { may: false, why: refusalOf(err, name).message };
            }
            if (!said) continue;
            if (!said.may) {
              no = said;
              break;
            }
            if (said.where) where.push(said.where);
          }
          out.push(no ?? (where.length ? { may: true, where: where.join("; and ") } : { may: true }));
        }
        return out;
      },
    }));

    ctx.provide<ActionInvoke>("action.invoke", (caller: Caller) => ({
      invoke: async <O extends Json = Json>(call: { action: string; input: Json; authority: ActionContext["authority"]; reason: string }) => record(caller, call, await invoke<O>(caller, call)),
    }));

    // A refusal holds what was asked, and its message may name and describe items: a reader who doesn't see the whole
    // map (plugins/share) is given only their own, as they asked them.
    const sight = ctx.get<GraphSight>("graph.sight");
    const whose = (caller: Called) => (sight.restricted() ? caller.as : undefined);
    ctx.provide<ActionRefusals>("action.refusals", (caller, from) => ({
      list: async (filter, page) => refusals.list(filter, page, whose(caller)),
      watch: (filter, on) => {
        const who = whose(caller);
        return from.effect(() => refusals.watch(filter, on, who));
      },
    }));

    // A change on a test's word: the test is the actor, its version the basis (edition 11).
    const attest = async <O extends Json = Json>(caller: Caller, call: { action: string; input: Json; attest: { test: string; version: string }; reason: string }): Promise<Outcome<O>> => {
      const { test, version } = call.attest ?? ({} as { test: string; version: string });
      const bad = (message: string): Outcome<O> => ({ ok: false, refused: { code: "action.attest", message, by: { plugin: "action" } } });
      if (typeof test !== "string" || !test || /\s/.test(test)) return bad("An attestation names its test by id.");
      if (typeof version !== "string" || !version || /\s/.test(version)) return bad(`Test ${test}'s attestation needs the version of its inputs, one word.`);
      if (!(await graph.get([test]))[0]) return bad(`Test ${test} isn't on the graph.`);
      const by: Actor = { id: `test:${test}`, kind: "agent" };
      return invoke<O>(caller, { action: call.action, input: call.input, authority: { of: "agent", basis: `test ${test} at ${version}` }, reason: call.reason }, by);
    };
    ctx.provide<ActionAttest>("action.attest", (caller: Caller) => ({
      async invoke<O extends Json = Json>(call: { action: string; input: Json; attest: { test: string; version: string }; reason: string }): Promise<Outcome<O>> {
        const authority: Authority = { of: "agent", basis: `test ${call.attest?.test} at ${call.attest?.version}` };
        return record(caller, { action: call.action, authority, reason: call.reason }, await attest<O>(caller, call));
      },
    }));
  },
};

export default action;
