/**
 * The bridge, browser side: provides the keys a bridge server serves
 * (server.ts) by calling it, so plugins in the page inject `agent.tree` or
 * `verdict.read` as if they ran there. Each consumer's watches are its own
 * effects and go when it unloads. If the stream drops and comes back (the
 * server restarted), every watch is made again and the copies refreshed.
 *
 * A stream the browser gives up on is opened again: an EventSource retries
 * by itself only after a network error, and closes for good on an answer
 * that isn't the stream, such as a proxy's 502 while the server restarts
 * behind it. The page would then stay on its old copy of the map.
 *
 * A copy refreshed while the server can't answer (it restarts, or a proxy
 * answers 502 meanwhile) is read again, later each time, and the old copy
 * kept meanwhile: never an unhandled failure, which would end a plugin at a
 * distance's process. The first read, as it starts, is tried a few times
 * before the plugin fails.
 *
 * `bridge.link` says whether the stream is up now: `state()` is `open` or
 * `down`, and `watch(on)` calls `on` when it changes.
 *
 * On a shared map no one on this browser has signed in to, `/caps` says
 * where to (`signin`): the page goes there, and loads nothing else.
 */
import type { Dispose } from "../../spec/common.ts";
import type { Context, Plugin } from "../../runtime/core.ts";
import { asking } from "./asking.ts";

export interface BridgeClientConfig {
  /** The bridge server, ending in `/`. Default http://127.0.0.1:5182/. */
  url?: string;
  /** Milliseconds before a closed stream is opened again, doubling to 30 s. Default 1000. */
  retry?: number;
  /** Provide only these of the keys the server serves (a plugin at a distance, sdk/shared.ts). Absent, all of them. */
  keys?: string[];
  /**
   * An agent every `/call` is made as (`{ "id": "agent:<name>", "kind": "agent" }`), instead of the page's actor.
   * A call made while the plugin answers an ask for a person (`asking.ts`) names the ask, and is for them.
   */
  actor?: { id: string; kind: "agent" };
}

/** `bridge.link`: whether the page reaches the server now. */
export interface BridgeLink {
  state(): "open" | "down";
  /** When it changes; returns the disposer. */
  watch(on: (state: "open" | "down") => void): Dispose;
}

/** How many times a copy's first read is tried as the client starts, before it fails. */
const FIRST_TRIES = 5;

interface Watch {
  key: string;
  method: string;
  args: unknown[];
  on: (...args: any[]) => void;
}

const client: Plugin<BridgeClientConfig> = {
  id: "bridge",
  about: "Connects the page in your browser to the server.",
  category: "system",
  async apply(ctx: Context, config: BridgeClientConfig = {}) {
    const url = config.url ?? "http://127.0.0.1:5182/";
    const post = async (path: string, msg: unknown) => {
      const res = await fetch(url + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(msg) });
      return res.json();
    };
    const call = async (key: string, method: string, args: unknown[]) => {
      // Made while a plugin at a distance answers an ask for a person: for that person too (edition 24).
      const a = config.actor ? asking() : undefined;
      const out = await post("call", { key, method, args, ...(config.actor ? { actor: config.actor } : {}), ...(a ? { ask: a } : {}) });
      if ("error" in out) throw Object.assign(new Error(out.error), out.refusal ? { refusal: out.refusal } : {});
      return out.value;
    };

    const caps = (await (await fetch(url + "caps")).json()) as { keys: string[]; sync: Record<string, string>; signin?: string };
    if (config.keys) {
      const only = new Set(config.keys);
      caps.keys = caps.keys.filter((k) => only.has(k));
      caps.sync = Object.fromEntries(Object.entries(caps.sync).filter(([k]) => only.has(k)));
    }
    if (caps.signin && typeof location !== "undefined") {
      location.assign(new URL(caps.signin, url).href);
      throw new Error("Sign in first: going to the sign-in page.");
    }
    const watches = new Map<number, Watch>();
    let n = 0;
    let stream: string | undefined;
    const copies = new Map<string, unknown>();
    const local = new Map<string, Set<() => void>>();

    // Made again on the next stream when the server can't take it now: never an unhandled failure.
    const subscribe = (id: number, w: Watch) => stream && post("watch", { stream, id, key: w.key, method: w.method, args: w.args }).catch(() => {});
    const refresh = async (key: string) => {
      copies.set(key, await call(key, caps.sync[key]!, []));
      for (const on of [...(local.get(key) ?? [])]) on();
    };
    const first = config.retry ?? 1000;
    /** A refusal is the server's answer, not its absence: never tried again. */
    const refused = (err: unknown) => !!(err as { refusal?: unknown }).refusal;
    // Copies refreshed behind a watch or a new stream: tried again until read, one wait at a time per key.
    const again = new Map<string, ReturnType<typeof setTimeout>>();
    let done = false;
    const refreshLater = (key: string, wait = first) => {
      clearTimeout(again.get(key));
      again.delete(key);
      refresh(key).catch((err) => {
        if (done) return;
        if (refused(err)) return ctx.runtime.report(ctx.fiber, err);
        again.set(key, setTimeout(() => refreshLater(key, Math.min(wait * 2, 30000)), wait));
      });
    };
    /** The first read of a copy, as it starts: tried FIRST_TRIES times, waiting longer each time. */
    const refreshFirst = async (key: string) => {
      for (let n = 1, wait = first; ; n++, wait = Math.min(wait * 2, 30000)) {
        try {
          return await refresh(key);
        } catch (err) {
          if (n >= FIRST_TRIES || refused(err) || done) throw err;
          await new Promise((ok) => setTimeout(ok, wait));
        }
      }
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
        const reopened = stream !== undefined;
        stream = m.stream;
        for (const [id, w] of watches) void subscribe(id, w);
        if (reopened) for (const key of Object.keys(caps.sync)) refreshLater(key);
        opened();
        return;
      }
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
      for (const t of again.values()) clearTimeout(t);
      events?.close();
    });
    open();
    await ready;

    // The synchronous reads: a copy, kept fresh by the key's own watch.
    for (const key of Object.keys(caps.sync)) {
      local.set(key, new Set());
      const id = ++n;
      watches.set(id, { key, method: "watch", args: [], on: () => refreshLater(key) });
      void subscribe(id, watches.get(id)!);
      await refreshFirst(key);
    }

    ctx.provide("bridge.link", (_caller, from): BridgeLink => ({
      state: () => link,
      watch: (on) =>
        from.effect(() => {
          linkOn.add(on);
          return () => void linkOn.delete(on);
        }),
    }));

    for (const key of caps.keys) {
      ctx.provide(key, (_caller, from) => {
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
                    const w = { key, method: name, args, on };
                    watches.set(id, w);
                    void subscribe(id, w);
                    return () => {
                      watches.delete(id);
                      if (stream) void post("unwatch", { stream, id }).catch(() => {});
                    };
                  });
                };
              }
              return (...args: unknown[]) => call(key, name, args);
            },
          },
        );
      });
    }
  },
};

export default client;
