/**
 * The bridge, server side: serves capabilities of this runtime over HTTP,
 * so a runtime in a browser can provide the same keys (client.ts). Not
 * kernel: a plugin like any other, and its server closes when it unloads.
 *
 * - `GET /caps`: the keys served, and which method of each the client keeps
 *   a copy of, for the reads that are synchronous (`agent.tree.nodes`); on
 *   a shared map no one signed in to on this browser, `signin`, where to.
 * - `POST /call` `{ key, method, args }`: calls it, answers `{ value }` or
 *   `{ error, refusal? }`.
 * - `GET /events`: an event stream; its first message names the stream.
 * - `POST /watch` `{ stream, id, key, method: "watch", args }`: calls a
 *   key's `watch` with a callback last, whose calls go down the stream as
 *   `{ watch: id, args }`. No other method is called this way: everything
 *   else goes through `/call`. `POST /unwatch` `{ stream, id }` stops it;
 *   so does the stream closing.
 *
 * Every call is made from this plugin's context, intercepted with
 * `config.actor`: whoever is at the page acts as that person. The server
 * listens on 127.0.0.1 and the runtime's guard refuses another Host, and an
 * Origin not in `config.origins`. Each call runs in its actor's scope
 * (`Context.enter`), so every capability and action it reaches, a key served
 * with `bridge.serve` included, and the calls they make, are for that actor:
 * `caller.as`, what its database transaction sets as `app.actor`.
 *
 * A script or agent calling `/call` says who it is with `actor`
 * (`{ id, kind: "agent" }`, `agentActor`): the call is made as that agent,
 * so its change sets are the agent's, not the person's. Only an agent can
 * be named: a caller can say it is less than the person at the page, never
 * someone else.
 *
 * With `config.plugins` set, code outside the map connects as a plugin at a
 * distance (remote.ts): on its own stream, `POST /plugin { stream, id }`,
 * then `POST /plugin/add { stream, kind, def }` for a flavour, a kind of
 * link, an action or a check, and `POST /answer { stream, ask, ... }` for
 * each ask that comes down the stream. Off unless configured.
 *
 * Behind a host that signs people in, many people can share one map:
 * `config.personHeader` names the header that host sets on every request
 * (`personActor`), and each `/call` acts as that person (`person:<value>`)
 * instead of `config.actor`. A `/call` without it is refused. So is a
 * `/watch`, which runs as that person too, and only on a stream that person
 * opened; `/unwatch` likewise. Set it only where every request reaches the
 * bridge through that host, which must replace the header on what it passes on.
 *
 * Real sign-in (plugins/signin) comes through `bridge.signin`: a plugin hands
 * the bridge a gate that says who a request is (a session it keeps) and
 * answers the paths under `/signin`. With a gate, a request the host's header
 * doesn't name is the gate's to name; one it names no one for is refused
 * with `signin: "signin"`, where the person signs in.
 *
 * On a shared map (a host's header or a sign-in gate) the exchange is
 * served as each person's own: `exchange.read` and `exchange.watch` give only the runs that person began (their fact
 * `person`, through `exchange.person`), never a colleague's prompts, tool
 * output or replies. A person `config.admins` names sees every run only by
 * asking for it, `everyone: true` beside the call or the watch; anyone else
 * asking so is refused.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { Actor, Dispose } from "../../spec/common.ts";
import { META } from "../../spec/common.ts";
import type { ExchangePerson } from "../../spec/exchange.ts";
import type { Context, Plugin } from "../../runtime/core.ts";
import { refuse } from "../../runtime/guard.ts";
import { remotes, streamId, type RemoteConfig } from "./remote.ts";

/** The core's keys served. Each is injected, so the bridge waits for all of them. */
export const KEYS = [
  "agent.tree",
  "exchange.read",
  "exchange.watch",
  "action.list",
  "action.invoke",
  "action.refusals",
  "graph.read",
  "graph.all",
  "graph.watch",
  "types.read",
  "types.mark",
  "docs.read",
  "claim.read",
] as const;

/** What the bridge waits for: the keys it serves, and `exchange.person` for a shared map's own exchange. */
export const INJECT = [...KEYS, "exchange.person"] as const;

/** Keys served as each person's own on a shared map (`config.personHeader`), through `exchange.person`. */
export const PERSONAL = ["exchange.read", "exchange.watch"] as const;

/** Reads a client keeps a copy of, refreshed when the key's `watch` fires. */
export const SYNC: Record<string, string> = { "agent.tree": "nodes", "action.list": "list", "types.read": "all", "types.mark": "marks" };

/** `bridge.signin`'s key: how a sign-in plugin tells the bridge who each request is. */
export const SIGNIN = "bridge.signin";

/** A sign-in plugin's gate (plugins/signin): who a request is, and its own pages. */
export interface SignInGate {
  /** The signed-in person a request is, why it can't be used, or undefined when no one has signed in. */
  who(req: IncomingMessage): Promise<Actor | { error: string } | undefined>;
  /** Answers a request under `/signin` (its pages and callbacks); `path` is the request's path. */
  handle(req: IncomingMessage, res: ServerResponse, path: string): Promise<void>;
}

/** `bridge.signin`: one gate at a time, until its plugin unloads or the Dispose. */
export interface BridgeSignIn {
  use(gate: SignInGate): Dispose;
  /** Closes every stream a person opened, with its watches: they were signed out or removed. */
  end(person: string): void;
}

/** `bridge.serve`'s key: how a plugin from elsewhere has the bridge serve a key of its own. */
export const SERVE = "bridge.serve";

/**
 * `bridge.serve`: a key served to the page besides the core's, handed over
 * by a plugin that injects it (a plugin folder's, such as the learning
 * loop's `verdict.read`). It is served until that plugin unloads, or the
 * Dispose; `sync` names a synchronous read the client keeps a copy of.
 * A page reads the keys as it loads (`/caps`): one served later is there
 * on its next load.
 */
export interface BridgeServe {
  serve(key: string, cap: object, sync?: string): Dispose;
}

export interface BridgeConfig {
  port?: number;
  /** Who calls through the bridge. */
  actor?: Actor;
  /** Origins allowed to call (CORS), besides the bridge's own. */
  origins?: string[];
  /** More Host values answered (runtime/guard.ts). */
  hosts?: string[];
  /**
   * The header a host in front sets to the signed-in person's id, when one map
   * is shared: each `/call` then acts as `person:<its value>`, and one without
   * it is refused. Only behind a host that replaces it on every request.
   */
  personHeader?: string;
  /**
   * On a shared map: the people (by the id the host names them with, as in
   * the header) who may read every person's runs on the exchange, each time
   * by asking with `everyone: true`. Everyone else reads only their own.
   */
  admins?: string[];
  /**
   * Lets code outside the map connect as plugins at a distance (remote.ts):
   * types, actions and checks under their own names, gone when they
   * disconnect. Absent, none can.
   */
  plugins?: RemoteConfig;
  onListen?: (port: number) => void;
}

/** An agent's id: what a caller may name itself (`agent:script`, `mcp-1a2b`). */
const AGENT_ID = /^[A-Za-z0-9][\w.:@/-]{0,127}$/;

/** The actor a `/call` names, or why it can't be used; undefined when it names none. */
export function agentActor(raw: unknown): Actor | { error: string } | undefined {
  if (raw === undefined || raw === null) return undefined;
  const a = raw as { id?: unknown; kind?: unknown };
  if (typeof a !== "object" || a.kind !== "agent") return { error: 'actor: only an agent can be named here, as { "id": "agent:<name>", "kind": "agent" }' };
  if (typeof a.id !== "string" || !AGENT_ID.test(a.id)) return { error: "actor: an id of letters, digits and . _ : @ / -, at most 128 long" };
  return { id: a.id, kind: "agent" };
}

/** A person's id as a host in front names them: letters, digits and . _ @ -, at most 128 long. */
const PERSON_ID = /^[A-Za-z0-9][\w.@-]{0,127}$/;

/**
 * Who a request acts as, where a host in front names the person
 * (`config.personHeader`): `person:<the header>`, or why not. Undefined when
 * the bridge has no such header configured, and the page's `actor` stands.
 */
export function personActor(req: IncomingMessage, header: string | undefined): Actor | { error: string } | undefined {
  if (!header) return undefined;
  const raw = req.headers[header.toLowerCase()];
  if (raw === undefined) return { error: "no person: this map is shared, and the host in front didn't say who is calling" };
  if (Array.isArray(raw) || !PERSON_ID.test(raw)) return { error: "person: one id of letters, digits and . _ @ -, at most 128 long" };
  return { id: `person:${raw}`, kind: "person" };
}

function body(req: IncomingMessage): Promise<any> {
  return new Promise((ok, fail) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      try {
        ok(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"));
      } catch (e) {
        fail(e);
      }
    });
    req.on("error", fail);
  });
}

const bridge: Plugin<BridgeConfig> = {
  id: "bridge",
  about: "Connects the page in your browser to the server.",
  category: "system",
  inject: INJECT,
  async apply(ctx: Context, config: BridgeConfig = {}) {
    const as = config.actor ? ctx.intercept({ [META.actor]: config.actor }) : ctx;
    // Each stream with its watches, and on a shared map the person who opened it.
    const streams = new Map<string, { res: ServerResponse; watches: Map<number, Dispose>; person?: string }>();
    // Keys served besides the core's, each by the plugin that handed it over (bridge.serve).
    const more = new Map<string, { cap: Record<string, unknown>; sync?: string }>();
    // The sign-in gate, when a sign-in plugin gave one (bridge.signin).
    let gate: SignInGate | undefined;
    ctx.provide(SIGNIN, (_caller, from): BridgeSignIn => ({
      use: (g) =>
        from.effect(() => {
          if (gate) throw new Error("bridge: a sign-in gate is in use already");
          gate = g;
          return () => {
            if (gate === g) gate = undefined;
          };
        }),
      end: (person) => {
        for (const [id, s] of [...streams]) {
          if (s.person !== person) continue;
          s.res.end();
          close(id);
        }
      },
    }));
    /**
     * Who a request acts as: the person the host in front names, else the one
     * signed in at the gate; undefined on a map no one signs in to (the page's
     * `actor` stands).
     */
    const personOf = async (req: IncomingMessage): Promise<Actor | { error: string; signin?: string } | undefined> => {
      const named = personActor(req, config.personHeader);
      if (named && !("error" in named)) return named;
      if (!gate) return named;
      const signed = await gate.who(req);
      return signed ?? { error: "Sign in first: this map is shared, and no one is signed in on this browser.", signin: "signin" };
    };
    /** The context a call is made from: as `who`, else as the page's actor; for `forWhom` when one is given (edition 24). */
    const callAs = (who: Actor | undefined, forWhom?: Actor): Context =>
      who ? ctx.intercept({ [META.actor]: who, ...(forWhom ? { [META.for]: forWhom } : {}) }) : as;
    /**
     * Who an agent's `/call` is for (box, edition 24): `for: "page"`, the person at the page (a plugin's view, as the
     * page host sends it); `ask: { stream, ask }`, whom an open ask to a plugin at a distance is for (its run,
     * reading the map back). Only with an agent: a person's call is their own.
     */
    const forCall = (msg: { for?: unknown; ask?: unknown }, who: Actor | undefined, person: Actor | undefined): Actor | { error: string } | undefined => {
      if (msg.for === undefined && msg.ask === undefined) return undefined;
      if (!who) return { error: "for, ask: only with an agent as the actor" };
      if (msg.for !== undefined) {
        if (msg.for !== "page") return { error: 'for: only "page", the person at the page' };
        const at = person ?? config.actor;
        return at?.kind === "person" ? at : undefined;
      }
      const a = msg.ask as { stream?: unknown; ask?: unknown } | null;
      const f = a && typeof a === "object" ? remote?.forAsk(a.stream, a.ask) : undefined;
      if (!f) return { error: "ask: no such ask is waiting for its answer, or it is for no one" };
      // Asked by the very agent that calls back (its plugin's own, on its own): its own work, for no one.
      return f.id === who.id ? undefined : f;
    };
    ctx.provide(SERVE, (_caller, from): BridgeServe => ({
      serve: (key, cap, sync) => {
        if ((KEYS as readonly string[]).includes(key) || more.has(key)) throw new Error(`${key} is served already`);
        return from.effect(() => {
          more.set(key, { cap: cap as Record<string, unknown>, ...(sync ? { sync } : {}) });
          return () => void more.delete(key);
        });
      },
    }));

    const method = (key: string, name: string, from: Context = as): ((...a: unknown[]) => unknown) => {
      const served = more.get(key)?.cap;
      if (!served && !(KEYS as readonly string[]).includes(key)) throw new Error(`${key} is not served`);
      const cap = served ?? from.get<Record<string, unknown>>(key);
      const fn = Object.hasOwn(cap, name) ? cap[name] : undefined;
      if (typeof fn !== "function") throw new Error(`${key} has no method ${name}`);
      return fn as (...a: unknown[]) => unknown;
    };
    /**
     * On a shared map, a person's own exchange for a key in PERSONAL: what
     * they began, or everything for an admin who asked (`everyone`). Undefined
     * for any other key, or a map not shared; an error for an `everyone` not allowed.
     */
    const personal = (key: string, person: Actor | undefined, everyone: unknown): Record<string, unknown> | { error: string } | undefined => {
      if ((!config.personHeader && !gate) || !person || !(PERSONAL as readonly string[]).includes(key)) return undefined;
      const id = person.id.slice("person:".length);
      if (everyone === true) {
        if (!config.admins?.includes(id)) return { error: "everyone: only an admin of this map reads every person's runs" };
        return undefined;
      }
      const p = ctx.get<ExchangePerson>("exchange.person");
      if (key === "exchange.watch") return { watch: (filter: never, on: never) => p.watch(id, filter, on) };
      return {
        runs: (page?: never) => p.runs(id, page),
        events: (run: never, page?: never) => p.events(id, run, page),
        said: (node: never, page?: never) => p.said(id, node, page),
      };
    };
    /** A served key's method, through `personal` where it applies. */
    const methodAs = (key: string, name: string, from: Context, person: Actor | undefined, everyone: unknown): ((...a: unknown[]) => unknown) => {
      const own = personal(key, person, everyone);
      if (own && "error" in own) throw new Error(own.error as string);
      if (!own) return method(key, name, from);
      const fn = Object.hasOwn(own, name) ? own[name] : undefined;
      if (typeof fn !== "function") throw new Error(`${key} has no method ${name}`);
      return fn as (...a: unknown[]) => unknown;
    };
    const send = (res: ServerResponse, status: number, value: unknown) =>
      res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value));
    const push = (res: ServerResponse, value: unknown) => res.write(`data: ${JSON.stringify(value)}\n\n`);
    const remote = config.plugins
      ? remotes(ctx, config.plugins, (stream, value) => {
          const s = streams.get(stream);
          if (s) push(s.res, value);
          return !!s;
        })
      : undefined;
    const close = (id: string) => {
      const s = streams.get(id);
      if (!s) return;
      streams.delete(id);
      for (const d of s.watches.values()) void d();
      void remote?.close(id).catch((err) => ctx.runtime.report(ctx.fiber, err));
    };

    const server = createServer(async (req, res) => {
      if (refuse(req, res, config)) return;
      const origin = req.headers.origin;
      if (origin) {
        res.setHeader("access-control-allow-origin", origin);
        res.setHeader("access-control-allow-headers", "content-type");
      }
      if (req.method === "OPTIONS") return res.writeHead(204).end();
      const path = (req.url ?? "/").split("?")[0] ?? "/";
      try {
        if (req.method === "GET" && path === "/caps") {
          const sync = { ...SYNC };
          for (const [k, m] of more) if (m.sync) sync[k] = m.sync;
          // A shared map no one on this browser signed in to: the page is told where to.
          const person = gate ? await personOf(req) : undefined;
          const signin = person && "signin" in person ? person.signin : undefined;
          return send(res, 200, { keys: [...KEYS, ...more.keys()], sync, ...(signin ? { signin } : {}) });
        }
        if (req.method === "GET" && path === "/events") {
          const id = streamId();
          res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
          const person = await personOf(req);
          streams.set(id, { res, watches: new Map(), ...(person && !("error" in person) ? { person: person.id } : {}) });
          push(res, { stream: id });
          req.on("close", () => close(id));
          return;
        }
        if (path === "/signin" || path.startsWith("/signin/")) {
          if (!gate) return send(res, 404, { error: "no one signs in to this map" });
          return await gate.handle(req, res, path);
        }
        if (req.method !== "POST") return send(res, 404, { error: "not found" });
        const msg = await body(req);
        if (path === "/call") {
          const person = await personOf(req);
          if (person && "error" in person) return send(res, 200, person);
          const who = agentActor(msg.actor);
          if (who && "error" in who) return send(res, 200, { error: who.error });
          const forWhom = forCall(msg, who, person);
          if (forWhom && "error" in forWhom) return send(res, 200, { error: forWhom.error });
          const from = callAs(who ?? person, forWhom);
          try {
            const value = await from.enter(() => methodAs(msg.key, msg.method, from, person, msg.everyone)(...(msg.args ?? [])));
            return send(res, 200, { value: value ?? null });
          } catch (err) {
            const refusal = (err as { refusal?: unknown }).refusal;
            return send(res, 200, { error: (err as Error).message ?? String(err), ...(refusal ? { refusal } : {}) });
          }
        }
        if (path === "/plugin" || path === "/plugin/add" || path === "/plugin/drop" || path === "/answer") {
          if (!remote) return send(res, 404, { error: "this map takes no plugins at a distance (bridge config.plugins)" });
          const person = await personOf(req);
          if (person && "error" in person) return send(res, 200, person);
          if (!streams.has(msg.stream)) return send(res, 404, { error: "no such stream" });
          try {
            if (path === "/plugin") await remote.connect(msg.stream, msg.id);
            if (path === "/plugin/add") return send(res, 200, { value: await remote.add(msg.stream, msg.kind, msg.def) });
            if (path === "/plugin/drop") await remote.drop(msg.stream, Number(msg.n));
            if (path === "/answer" && !remote.answer(msg.stream, Number(msg.ask), msg)) return send(res, 200, { error: "no such ask: answered already, or too late" });
            return send(res, 200, { value: true });
          } catch (err) {
            const refusal = (err as { refusal?: unknown }).refusal;
            return send(res, 200, { error: (err as Error).message ?? String(err), ...(refusal ? { refusal } : {}) });
          }
        }
        if (path === "/watch") {
          // Only a watch, and as the person who asked: never a way round /call.
          if (msg.method !== "watch") return send(res, 200, { error: "/watch calls a key's watch only; anything else goes through /call" });
          const args: unknown = msg.args ?? [];
          if (!Array.isArray(args)) return send(res, 200, { error: "args: a list" });
          const person = await personOf(req);
          if (person && "error" in person) return send(res, 200, person);
          const s = streams.get(msg.stream);
          if (!s || (person && s.person !== person.id)) return send(res, 404, { error: "no such stream" });
          const from = callAs(person);
          let fn: (...a: unknown[]) => unknown;
          try {
            fn = methodAs(msg.key, "watch", from, person, msg.everyone);
          } catch (err) {
            return send(res, 200, { error: (err as Error).message });
          }
          s.watches.get(msg.id)?.();
          const dispose = from.enter(() => fn(...args, (...a: unknown[]) => push(s.res, { watch: msg.id, args: a }))) as Dispose;
          s.watches.set(msg.id, dispose);
          return send(res, 200, { ok: true });
        }
        if (path === "/unwatch") {
          const person = await personOf(req);
          if (person && "error" in person) return send(res, 200, person);
          const s = streams.get(msg.stream);
          if (s && person && s.person !== person.id) return send(res, 404, { error: "no such stream" });
          const d = s?.watches.get(msg.id);
          s?.watches.delete(msg.id);
          await d?.();
          return send(res, 200, { ok: true });
        }
        send(res, 404, { error: "not found" });
      } catch (err) {
        ctx.runtime.report(ctx.fiber, err);
        if (!res.headersSent) send(res, 500, { error: String(err) });
      }
    });

    const beat = setInterval(() => {
      for (const s of streams.values()) s.res.write(": beat\n\n");
    }, 15000);
    ctx.effect(
      () => () =>
        new Promise<void>((done) => {
          clearInterval(beat);
          for (const id of [...streams.keys()]) {
            streams.get(id)!.res.end();
            close(id);
          }
          if (!server.listening) return done();
          server.close(() => done());
          server.closeAllConnections();
        }),
    );
    await new Promise<void>((ok, fail) => {
      server.once("error", fail);
      server.listen(config.port ?? 5182, "127.0.0.1", () => {
        server.off("error", fail);
        const a = server.address();
        if (a && typeof a === "object") config.onListen?.(a.port);
        ok();
      });
    });
  },
};

export default bridge;
