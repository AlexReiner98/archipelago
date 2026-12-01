/**
 * The bridge, browser side: provides the keys a bridge server serves
 * (server.ts) by calling it, so plugins in the page inject `agent.tree` or
 * `verdict.read` as if they ran there. Each consumer's watches are its own
 * effects and go when it unloads. If the stream drops and comes back (the
 * server restarted), every watch is made again and the copies refreshed.
 *
 * A key the server starts serving later is provided then. When one is handed
 * over again (its plugin reloaded), its watches are made again and its copy
 * refreshed. A key that is gone stays provided, and its calls fail, so a
 * reload on the server doesn't unload what uses the key here.
 *
 * A stream the browser gives up on is opened again: an EventSource retries
 * by itself only after a network error, and closes for good on an answer
 * that isn't the stream, such as a proxy's 502 while the server restarts
 * behind it. The page would then stay on its old copy of the map.
 *
 * `bridge.link` says whether the stream is up now: `state()` is `open` or
 * `down`, and `watch(on)` calls `on` when it changes. `settled()` ends once
 * every key the server has said so far is provided.
 */
import type { Dispose } from "../../spec/common.ts";
import type { Context, Plugin } from "../../runtime/core.ts";
import { codeOf } from "./code.ts";

export interface BridgeClientConfig {
  /** The bridge server, ending in `/`. Default http://127.0.0.1:5182/. */
  url?: string;
  /** Milliseconds before a closed stream is opened again, doubling to 30 s. Default 1000. */
  retry?: number;
}

/** `bridge.link`: whether the page reaches the server now. */
export interface BridgeLink {
  state(): "open" | "down";
  /** When it changes; returns the disposer. */
  watch(on: (state: "open" | "down") => void): Dispose;
  /** Once every key the server has said so far is provided. */
  settled(): Promise<void>;
}

interface Caps {
  keys: string[];
  sync: Record<string, string>;
  /** How many times each key was handed over to the bridge. */
  made?: Record<string, number>;
}

interface Watch {
  key: string;
  method: string;
  args: unknown[];
  on: (...args: any[]) => void;
  code?: string;
}

const client: Plugin<BridgeClientConfig> = {
  id: "bridge",
  about: "Connects the page in your browser to the server.",
  async apply(ctx: Context, config: BridgeClientConfig = {}) {
    const url = config.url ?? "http://127.0.0.1:5182/";
    const post = async (path: string, msg: unknown) => {
      const res = await fetch(url + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(msg) });
      return res.json();
    };
    const call = async (key: string, method: string, args: unknown[], code?: string) => {
      const out = await post("call", { key, method, args, ...(code ? { code } : {}) });
      if ("error" in out) throw Object.assign(new Error(out.error), out.refusal ? { refusal: out.refusal } : {});
      return out.value;
    };

    const caps = (await (await fetch(url + "caps")).json()) as Caps;
    const watches = new Map<number, Watch>();
    let n = 0;
    let stream: string | undefined;
    const copies = new Map<string, unknown>();
    const local = new Map<string, Set<() => void>>();

    const subscribe = (id: number, w: Watch) => stream && post("watch", { stream, id, key: w.key, method: w.method, args: w.args, ...(w.code ? { code: w.code } : {}) });
    /** The refresh of each key that is under way, and those asked for again since it began. */
    const refreshing = new Map<string, Promise<void>>();
    const stale = new Set<string>();
    /** Changes come in bursts (a plugin with many actions reloads): one refresh at a time, and one more for all that came during it. */
    const refresh = (key: string): Promise<void> => {
      const now = refreshing.get(key);
      if (now) {
        stale.add(key);
        return now;
      }
      const run = (async () => {
        do {
          stale.delete(key);
          copies.set(key, await call(key, caps.sync[key]!, []));
          for (const on of [...(local.get(key) ?? [])]) on();
        } while (stale.has(key));
      })().finally(() => {
        stale.delete(key);
        refreshing.delete(key);
      });
      refreshing.set(key, run);
      return run;
    };

    /** Changes to the keys, one at a time, once the first are provided. */
    let keeping: Promise<void> = Promise.resolve();
    let started = false;
    let pending: Caps | undefined;
    const heard = (next?: Caps) => {
      if (!next) return;
      if (!started) pending = next;
      else keeping = keeping.then(() => adopt(next)).catch((err) => ctx.runtime.report(ctx.fiber, err));
    };

    let opened!: () => void;
    const ready = new Promise<void>((ok) => (opened = ok));
    let events: EventSource | undefined;
    let wait = config.retry ?? 1000;
    let link: "open" | "down" = "down";
    const linkOn = new Set<(s: "open" | "down") => void>();
    const setLink = (s: "open" | "down") => {
      if (s === link) return;
      link = s;
      for (const on of [...linkOn]) on(s);
    };
    const onmessage = (e: MessageEvent) => {
      wait = config.retry ?? 1000;
      const m = JSON.parse(e.data);
      if (m.stream) {
        setLink("open");
        const again = stream !== undefined;
        stream = m.stream;
        for (const [id, w] of watches) void subscribe(id, w);
        if (again) for (const key of Object.keys(caps.sync)) void refresh(key);
        heard(m.caps);
        opened();
        return;
      }
      if (m.caps) return heard(m.caps);
      const w = watches.get(m.watch);
      if (!w) return;
      try {
        w.on(...(m.args ?? []));
      } catch (err) {
        ctx.runtime.report(ctx.fiber, err);
      }
    };
    // The stream, and opening it again when the browser has given up on it.
    let reopen: ReturnType<typeof setTimeout> | undefined;
    let done = false;
    const open = () => {
      reopen = undefined;
      if (done) return;
      const es = new EventSource(url + "events");
      events = es;
      es.onmessage = onmessage;
      es.onerror = () => {
        setLink("down");
        if (es.readyState !== EventSource.CLOSED || done || reopen) return;
        reopen = setTimeout(open, wait);
        wait = Math.min(wait * 2, 30000);
      };
    };
    ctx.effect(() => () => {
      done = true;
      clearTimeout(reopen);
      events?.close();
    });
    open();
    await ready;

    // The synchronous reads: a copy, kept fresh by the key's own watch.
    const copy = async (key: string) => {
      local.set(key, new Set());
      const id = ++n;
      watches.set(id, { key, method: "watch", args: [], on: () => void refresh(key) });
      void subscribe(id, watches.get(id)!);
      await refresh(key);
    };
    for (const key of Object.keys(caps.sync)) await copy(key);

    ctx.provide("bridge.link", (_caller, from): BridgeLink => ({
      state: () => link,
      watch: (on) =>
        from.effect(() => {
          linkOn.add(on);
          return () => void linkOn.delete(on);
        }),
      settled: () => keeping,
    }));

    const provide = (key: string) => {
      ctx.provide(key, (_caller, from) => {
        const code = codeOf(from);
        const sync = caps.sync[key];
        return new Proxy(
          {},
          {
            get(_t, name) {
              if (typeof name !== "string" || name === "then") return undefined;
              if (name === sync) return () => copies.get(key);
              if (name === "watch") {
                return (...args: unknown[]): Dispose => {
                  const on = args.pop() as Watch["on"];
                  if (sync) {
                    return from.effect(() => {
                      local.get(key)!.add(on);
                      return () => local.get(key)!.delete(on);
                    });
                  }
                  return from.effect(() => {
                    const id = ++n;
                    const w: Watch = { key, method: name, args, on, ...(code ? { code } : {}) };
                    watches.set(id, w);
                    void subscribe(id, w);
                    return () => {
                      watches.delete(id);
                      if (stream) void post("unwatch", { stream, id }).catch(() => {});
                    };
                  });
                };
              }
              return (...args: unknown[]) => call(key, name, args, code);
            },
          },
        );
      });
    };
    for (const key of caps.keys) provide(key);

    /** Provides the keys there weren't before, and makes the watches of those handed over again. */
    async function adopt(next: Caps): Promise<void> {
      // Gone for now. A restarted server counts from nothing, so when it is back its count may be the same.
      for (const key of Object.keys(caps.made ?? {})) if (!next.keys.includes(key)) caps.made![key] = 0;
      for (const key of next.keys) {
        if (done) return;
        const isNew = !caps.keys.includes(key);
        const again = !isNew && (caps.made?.[key] ?? 0) !== (next.made?.[key] ?? 0);
        if (isNew) {
          const sync = next.sync[key];
          if (sync) {
            caps.sync[key] = sync;
            await copy(key);
            if (done) return;
          }
          caps.keys.push(key);
          provide(key);
        } else if (again) {
          for (const [id, w] of watches) if (w.key === key) void subscribe(id, w);
          if (caps.sync[key]) await refresh(key);
        }
        (caps.made ??= {})[key] = next.made?.[key] ?? 0;
      }
    }
    started = true;
    heard(pending);
  },
};

export default client;
