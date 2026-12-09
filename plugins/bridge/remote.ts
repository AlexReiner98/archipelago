/**
 * Plugins at a distance: code running outside the map (a locked box, a
 * script) that connects through the bridge and adds what a plugin adds,
 * under its own name, for as long as its stream is open. See README.md.
 *
 * Each one is a child plugin of the bridge whose id is the name it
 * connected with, and which injects only `types.define`, `action.register`,
 * `graph.stage` and `graph.read`: never `loader.*`, nor anything else.
 * Everything it adds is that child's effect, so it all goes when the
 * stream closes, the remote says so, or the bridge unloads.
 *
 * - A flavour or a kind of link, named `<id>.<name>`.
 * - An action, named `<id>.<name>` (the action plugin holds it to that).
 *   Its run asks the remote down the stream and waits for the answer: an
 *   output and facts to write, or a refusal.
 * - A check: before a change set touching items of the types it names is
 *   saved, the map asks the remote and waits at most `wait` ms. Anything
 *   but a yes is refused (`bridge.refused`, `bridge.no_answer`), and the
 *   action plugin records the refusal (`action.refusals`). An undo is never
 *   asked: anything applied can be undone.
 */
import { randomUUID } from "node:crypto";
import type { ActionContext, ActionRegister } from "../../spec/action.ts";
import { hinted } from "../../spec/action.ts";
import type { Fact, Proposed } from "../../spec/changeset.ts";
import type { Actor, Dispose, Json } from "../../spec/common.ts";
import { Refused } from "../../spec/common.ts";
import { LIMIT_MAX, type GraphRead, type GraphStage } from "../../spec/graph.ts";
import { capabilities } from "../../spec/index.ts";
import type { FlavourDef, LinkDef, TypesDefine } from "../../spec/types.ts";
import type { Context, Fiber, Plugin } from "../../runtime/core.ts";

/** What a plugin at a distance may inject: nothing more, and never `loader.*`. */
export const REMOTE_INJECT = ["types.define", "action.register", "graph.stage", "graph.read"] as const;

/** A remote plugin's id: lowercase letters, digits and -, 2 to 40 long. */
const REMOTE_ID = /^[a-z][a-z0-9-]{1,39}$/;
/** The names the spec owns, and the bridge's own: never a remote's id. */
const RESERVED = new Set([...capabilities.map((c) => c.key.split(".")[0]!), "bridge"]);

export interface RemoteConfig {
  /** Milliseconds the map waits for a remote's answer before refusing. Default 3000, at most 30000. */
  wait?: number;
}

/** What the map asks a remote, down its stream. */
type Asked =
  | { kind: "action"; name: string; input: Json; actor: Json; for?: Json; authority: Json; reason: string }
  | { kind: "check"; name: string; change: Proposed };
export type Ask = Asked & { ask: number };

/** What a remote answers to an ask (`POST /answer`). */
export interface Answer {
  /** A check's yes. */
  ok?: boolean;
  /** No, and why, in a line. */
  refuse?: string;
  /** An action's output. */
  value?: Json;
  /** An action's facts, written into its change set. */
  facts?: Fact[];
}

interface Remote {
  id: string;
  fiber: Fiber;
  ctx: Promise<Context>;
  asks: Map<number, (a: Answer | undefined) => void>;
  /** Whom each open action ask is for (box, edition 24): a call the remote makes naming it is for them too. */
  fors: Map<number, Actor>;
  added: Map<number, Dispose>;
  n: number;
}

const isFact = (f: unknown): f is Fact =>
  Array.isArray(f) && f.length === 4 && (f[0] === "+" || f[0] === "-") && typeof f[1] === "string" && typeof f[2] === "string";

/**
 * Whom a call is made for: the one its actor acts for, else its actor, a person or an agent (a person's AI client,
 * a token's agent), who then reads and changes the map back with its own sight and rights, as it would itself.
 */
export const forOf = (caller: { actor?: Actor; for?: Actor }): Actor | undefined => caller.for ?? caller.actor;

/** The remote plugins of one bridge, by the stream each came on. */
export function remotes(bridge: Context, config: RemoteConfig, push: (stream: string, value: unknown) => boolean) {
  const wait = Math.min(Math.max(Number(config.wait ?? 3000) || 3000, 1), 30000);
  const byStream = new Map<string, Remote>();

  const ask = (stream: string, r: Remote, msg: Asked, person?: Actor): Promise<Answer | undefined> =>
    new Promise((ok) => {
      const n = ++r.n;
      const timer = setTimeout(() => done(undefined), wait);
      const done = (a: Answer | undefined) => {
        clearTimeout(timer);
        r.asks.delete(n);
        r.fors.delete(n);
        ok(a);
      };
      r.asks.set(n, done);
      if (person) r.fors.set(n, person);
      if (!push(stream, { ...msg, ask: n })) done(undefined);
    });

  /** The types a change set touches: the ones it writes, and the ones its items have now. */
  const typesOf = async (graph: GraphRead, change: Proposed): Promise<Set<string>> => {
    const types = new Set<string>();
    const ids = [...new Set(change.facts.map((f) => f[1]))];
    for (const f of change.facts) if (f[2] === "type" && typeof f[3] === "string") types.add(f[3]);
    for (let i = 0; i < ids.length; i += LIMIT_MAX) {
      for (const item of await graph.get(ids.slice(i, i + LIMIT_MAX))) if (item) types.add(item.type);
    }
    return types;
  };

  const own = (id: string, name: unknown, what: string) => {
    if (typeof name !== "string" || !name.startsWith(`${id}.`) || name.length > 120) {
      throw new Error(`${id} may only define ${what} named ${id}.…, not ${String(name)}`);
    }
  };

  return {
    /**
     * Who a remote's call naming an open ask is for (box, edition 24): whom the ask was made for, while it waits
     * for its answer. Undefined for an ask that isn't open on that stream, or was made for no one.
     */
    forAsk(stream: unknown, n: unknown): Actor | undefined {
      const r = typeof stream === "string" ? byStream.get(stream) : undefined;
      return r && typeof n === "number" && r.asks.has(n) ? r.fors.get(n) : undefined;
    },

    /** `POST /plugin { stream, id }`: connects a plugin at a distance on that stream. */
    async connect(stream: string, id: unknown): Promise<void> {
      if (byStream.has(stream)) throw new Error(`a plugin is connected on this stream already: ${byStream.get(stream)!.id}`);
      if (typeof id !== "string" || !REMOTE_ID.test(id)) throw new Error("id: lowercase letters, digits and -, 2 to 40 long");
      if (RESERVED.has(id) || [...bridge.runtime.fibers].some((f) => f.plugin.id === id)) throw new Error(`${id} is taken: a plugin of that name is loaded, or the spec owns it`);
      let ready!: (c: Context) => void;
      const ctx = new Promise<Context>((ok) => (ready = ok));
      const child: Plugin = { id, about: "A plugin at a distance, connected through the bridge.", inject: REMOTE_INJECT, apply: (c) => void ready(c) };
      const r: Remote = { id, fiber: bridge.plugin(child), ctx, asks: new Map(), fors: new Map(), added: new Map(), n: 0 };
      byStream.set(stream, r);
      const timer = new Promise<undefined>((ok) => setTimeout(ok, wait, undefined));
      if (!(await Promise.race([ctx, timer]))) {
        await this.close(stream);
        throw new Error(`${id} could not start: the map has no ${REMOTE_INJECT.join(", ")} now`);
      }
    },

    /** `POST /plugin/add { stream, kind, def }`: adds a flavour, link, action or check. Answers its number, for `drop`. */
    async add(stream: string, kind: unknown, def: any): Promise<number> {
      const r = byStream.get(stream);
      if (!r) throw new Error("no plugin is connected on this stream");
      const ctx = await r.ctx;
      const id = r.id;
      let dispose: Dispose;
      if (kind === "flavour") {
        own(id, def?.name, "types");
        dispose = ctx.get<TypesDefine>("types.define").flavour(def as FlavourDef);
      } else if (kind === "link") {
        own(id, def?.name, "kinds of link");
        dispose = ctx.get<TypesDefine>("types.define").link(def as LinkDef);
      } else if (kind === "action") {
        const name = String(def?.name);
        dispose = ctx.get<ActionRegister>("action.register").register(hinted({
          name,
          title: String(def?.title ?? name),
          ...(def?.doc ? { doc: String(def.doc) } : {}),
          input: def?.input ?? { type: "object" },
          ...(def?.output ? { output: def.output } : {}),
          // Its hints (edition 22), only as booleans.
          ...(typeof def?.readOnly === "boolean" ? { readOnly: def.readOnly } : {}),
          ...(typeof def?.destructive === "boolean" ? { destructive: def.destructive } : {}),
          async run(input: Json, actx: ActionContext) {
            const person = forOf(actx.caller);
            const a = await ask(stream, r, { kind: "action", name, input, actor: (actx.caller.actor ?? null) as Json, ...(person ? { for: person as unknown as Json } : {}), authority: actx.authority as unknown as Json, reason: actx.reason }, person);
            if (!a) throw new Refused({ code: "bridge.no_answer", message: `${id} didn't answer ${name} within ${wait} ms.`, by: { plugin: id } });
            if (a.refuse !== undefined) throw new Refused({ code: "bridge.refused", message: `${id}: ${String(a.refuse).slice(0, 500)}`, by: { plugin: id } });
            if (a.facts !== undefined) {
              if (!Array.isArray(a.facts) || !a.facts.every(isFact)) throw new Refused({ code: "bridge.facts", message: `${id} answered ${name} with facts that aren't [op, id, field, value].`, by: { plugin: id } });
              actx.write(a.facts);
            }
            return (a.value ?? null) as Json;
          },
        }));
      } else if (kind === "check") {
        const name = String(def?.name ?? "");
        const types: unknown = def?.types;
        if (!/^[\w.-]{1,60}$/.test(name)) throw new Error("check: a name of letters, digits and . _ -");
        if (!Array.isArray(types) || !types.length || types.length > 50 || !types.every((t) => typeof t === "string")) throw new Error("check: types, the 1 to 50 types whose changes it is asked about");
        const graph = ctx.get<GraphRead>("graph.read");
        dispose = ctx.get<GraphStage>("graph.stage").stage(async (change, next) => {
          if (change.header.undoes === undefined && byStream.get(stream) === r) {
            const touched = await typesOf(graph, change);
            if (types.some((t) => touched.has(t as string))) {
              const a = await ask(stream, r, { kind: "check", name, change });
              if (!a) throw new Refused({ code: "bridge.no_answer", message: `${id} didn't answer its check ${name} within ${wait} ms, so the change is refused.`, by: { plugin: id, node: name } });
              if (a.ok !== true) throw new Refused({ code: "bridge.refused", message: `${id}'s check ${name}: ${String(a.refuse ?? "no").slice(0, 500)}`, by: { plugin: id, node: name } });
            }
          }
          return next(change);
        });
      } else {
        throw new Error("kind: flavour, link, action or check");
      }
      const n = ++r.n;
      r.added.set(n, dispose);
      return n;
    },

    /** `POST /plugin/drop { stream, n }`: takes back one thing it added. */
    async drop(stream: string, n: number): Promise<void> {
      const r = byStream.get(stream);
      const d = r?.added.get(n);
      r?.added.delete(n);
      await d?.();
    },

    /** `POST /answer { stream, ask, ... }`: a remote's answer to an ask. */
    answer(stream: string, n: number, a: Answer): boolean {
      const done = byStream.get(stream)?.asks.get(n);
      done?.(a && typeof a === "object" ? a : {});
      return !!done;
    },

    /** The stream closed: the plugin goes, and with it everything it added. Whatever it was asked is unanswered. */
    async close(stream: string): Promise<void> {
      const r = byStream.get(stream);
      if (!r) return;
      byStream.delete(stream);
      for (const done of [...r.asks.values()]) done(undefined);
      await r.fiber.dispose();
    },

    /** The plugin connected on a stream, if any. */
    of: (stream: string) => byStream.get(stream)?.id,
  };
}

/** A stream's id: not guessable, since whoever has it answers for the plugin on it. */
export const streamId = () => randomUUID();
