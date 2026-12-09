/**
 * A plugin at a distance, its own side: what a plugin's server code
 * injects to add to a map it doesn't run in. The map's side is the
 * bridge's ([plugins/bridge/remote.ts](../plugins/bridge/remote.ts),
 * edition 13); this is its client, the one a firm's plugin box and
 * `plugins try --shared` both run. Node only.
 *
 * - `types.define` ([types](../spec/types.ts)): `flavour(def)`, `link(def)`,
 *   each named `<name>.…`.
 * - `action.register` ([action](../spec/action.ts)): `register(def)`, named
 *   `<name>.…`. When it is called, the map asks down the stream and `run`
 *   answers: its output, and the facts given to `ctx.write`. Anything it
 *   throws is the action's refusal. `ctx.call` isn't offered: an action at
 *   a distance writes only its own facts.
 * - `box.check` (`BoxCheck`, this SDK's key, not the spec's):
 *   `check(name, types, fn)`. Before a change set touching an item of one
 *   of `types` is saved, `fn(change)` answers `true` to let it pass, or the
 *   words of its refusal. The map waits a few seconds, then refuses.
 *
 * Everything it added is the map's while the stream is open. When the
 * stream closes, the map drops all of it, and `config.closed` is called
 * (default: the process ends with 3, so whatever runs it starts again).
 */
import type { Context, Plugin } from "../runtime/core.ts";
import { answering } from "../plugins/bridge/asking.ts";

/** `box.check`: asked before a change set touching `types` is saved. */
export interface BoxCheck {
  /** `fn` answers true to let it pass, or the words of a refusal. Returns the disposer. */
  check(name: string, types: string[], fn: (change: any) => true | string | Promise<true | string>): () => Promise<void>;
}

export interface RemoteConfig {
  /** The bridge, or a door in front of it, ending in `/`. */
  url: string;
  /** The plugin's name on the map: lowercase letters, digits and `-`. Absent, the door says it (`GET whoami`). */
  name?: string;
  /** When the stream closes. Default: the process ends with 3. */
  closed?: () => void;
}

/** What a plugin at a distance can add: the keys this provides. */
export const REMOTE_KEYS = ["types.define", "action.register", "box.check"] as const;

/** What a team's map serves a plugin at a distance to read, watch and call, through its bridge: the box's door gives these and no more. */
export const SERVED_KEYS = ["graph.read", "graph.all", "graph.watch", "types.read", "action.list", "action.refusals", "action.invoke"] as const;

/** Every key a plugin at a distance may inject: a key outside it keeps the plugin waiting. */
export const SHARED_KEYS: readonly string[] = [...SERVED_KEYS, ...REMOTE_KEYS];

/** The messages of a text/event-stream, as they come. */
async function* messages(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    buf += dec.decode(value, { stream: true }).replaceAll("\r\n", "\n");
    let i: number;
    while ((i = buf.indexOf("\n\n")) >= 0) {
      const data = buf
        .slice(0, i)
        .split("\n")
        .filter((l) => l.startsWith("data:"))
        .map((l) => l.slice(5).trimStart())
        .join("\n");
      buf = buf.slice(i + 2);
      if (data) yield data;
    }
  }
}

interface Ask {
  ask: number;
  kind: "action" | "check";
  name: string;
  input?: unknown;
  actor?: unknown;
  /** The person the ask is for (edition 24): its run's reads of the map are for them too. */
  for?: unknown;
  authority?: unknown;
  reason?: string;
  change?: unknown;
}

const remote: Plugin<RemoteConfig> = {
  id: "remote",
  about: "Adds a plugin's types, actions and checks to a map it doesn't run in, through the map's bridge.",
  category: "system",
  async apply(ctx: Context, config: RemoteConfig) {
    const url = config.url.replace(/\/?$/, "/");
    const post = async (path: string, body: unknown) => {
      const r = await fetch(url + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const out = (await r.json()) as { value?: unknown; error?: string };
      if (out.error !== undefined) throw new Error(`${path}: ${out.error}`);
      return out.value;
    };
    const name = config.name ?? ((await (await fetch(url + "whoami")).json()) as { plugin: string }).plugin;

    const actions = new Map<string, (input: unknown, actx: unknown) => unknown>();
    const checks = new Map<string, (change: unknown) => true | string | Promise<true | string>>();
    let stream: string | undefined;

    const answer = async (m: Ask) => {
      try {
        if (m.kind === "check") {
          const fn = checks.get(m.name);
          const said = fn ? await fn(m.change) : true;
          return void (await post("answer", said === true ? { stream, ask: m.ask, ok: true } : { stream, ask: m.ask, refuse: String(said) }));
        }
        const run = actions.get(m.name);
        if (!run) return void (await post("answer", { stream, ask: m.ask, refuse: `no action ${m.name} here` }));
        const facts: unknown[] = [];
        const actx = {
          caller: { actor: m.actor ?? undefined, ...(m.for ? { for: m.for } : {}) },
          authority: m.authority,
          reason: m.reason ?? "",
          write: (f: unknown[]) => void facts.push(...f),
          written: () => facts,
          call: async () => {
            throw new Error("an action at a distance writes only its own facts: ctx.write, not ctx.call");
          },
        };
        // For a person, its reads of the map name this ask, so they are for that person too (edition 24).
        const value = m.for && stream ? await answering({ stream, ask: m.ask }, () => run(m.input, actx)) : await run(m.input, actx);
        await post("answer", { stream, ask: m.ask, value: value ?? null, ...(facts.length ? { facts } : {}) });
      } catch (err) {
        await post("answer", { stream, ask: m.ask, refuse: (err as Error)?.message ?? String(err) }).catch(() => {});
      }
    };

    const abort = new AbortController();
    let leaving = false;
    ctx.effect(() => () => {
      leaving = true;
      abort.abort();
    });
    const res = await fetch(url + "events", { signal: abort.signal });
    if (!res.ok || !res.body) throw new Error(`the map's bridge has no stream at ${url}events (${res.status})`);
    const incoming = messages(res.body);
    // The first message names the stream; every one after is an ask.
    const first = await incoming.next();
    stream = first.done ? undefined : (JSON.parse(first.value) as { stream?: string }).stream;
    if (!stream) throw new Error(`the map's bridge at ${url} named no stream`);
    void (async () => {
      try {
        for await (const data of incoming) {
          const m = JSON.parse(data) as Partial<Ask>;
          if (typeof m.ask === "number") void answer(m as Ask);
        }
      } catch {}
      if (leaving) return;
      if (config.closed) config.closed();
      else {
        console.error("remote: the map's stream closed: everything this plugin added is gone with it");
        process.exit(3);
      }
    })();
    await post("plugin", { stream, id: name });

    const add = async (kind: string, def: unknown): Promise<() => Promise<void>> => {
      const n = await post("plugin/add", { stream, kind, def });
      return async () => void (await post("plugin/drop", { stream, n }).catch(() => {}));
    };
    const later = (p: Promise<() => Promise<void>>, from: Context) => {
      p.catch((err) => ctx.runtime.report(from.fiber, err));
      return () => p.then((d) => d(), () => {});
    };

    ctx.provide("types.define", (_c, from: Context) => ({
      flavour: (def: unknown) => later(add("flavour", def), from),
      link: (def: unknown) => later(add("link", def), from),
    }));
    ctx.provide("action.register", (_c, from: Context) => ({
      register: (def: { name: string; run: (input: unknown, actx: unknown) => unknown }) => {
        actions.set(def.name, def.run);
        const { run: _run, ...rest } = def;
        const off = later(add("action", rest), from);
        return () => (actions.delete(def.name), off());
      },
    }));
    ctx.provide("box.check", (_c, from: Context): BoxCheck => ({
      check: (name, types, fn) => {
        checks.set(name, fn);
        const off = later(add("check", { name, types }), from);
        return async () => {
          checks.delete(name);
          await off();
        };
      },
    }));
  },
};

export default remote;
