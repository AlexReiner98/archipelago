/**
 * The page host of boxes (spec/box.md): fills each box's slot with a
 * sandboxed frame from the box server's origin, and answers its messages.
 * A message is a box's by the window it came from, never by what it says.
 * Calls go to the bridge as the plugin (`boxActor`) for the person at the
 * page (edition 24): their sight and rights apply, and the plugin is
 * credited with what it makes. Only `BOX_CALLS` pass. The tokens go to each
 * frame on `ready` and whenever they change.
 *
 * One entry of this plugin per plugin folder that declares boxes
 * (runtime/folders.ts `boxEntries`), with the bridge's address added by the
 * page (app/boot.ts).
 *
 * A new version of a box (the entry's `version`, or its `src`, changed)
 * loads in a hidden frame behind the one that shows, which stays in use
 * until the new one has loaded; then they swap in one step (`Frames`). A
 * thin line at the view's top says one is loading. A version that doesn't
 * load leaves the one before, with a line saying so. A frame is never
 * shown before it has loaded, so the page's own surface is what shows
 * until it has.
 *
 * Each view's state (edition 26, #172) is kept here, by the view, for as
 * long as the page is open: a new version takes up what the person had in
 * progress in the one before (`held`), and what the one before set while
 * the new one loaded is sent to it as it comes to the front.
 */
import { h } from "preact";
import { useEffect, useMemo, useState } from "preact/hooks";
import htm from "htm";
import { BOX_CALLS, boxActor, boxSandbox, CHANNEL, STATE_MAX, type BoxAnswer, type BoxDef, type BoxStateNow, type BoxTokens } from "../../spec/box.ts";
import type { Actor, Json } from "../../spec/common.ts";
import type { SlotFill } from "../../spec/slot.ts";
import { CHANGED, TOKENS } from "../../spec/style.ts";
import type { Context, Plugin } from "../../runtime/core.ts";

const html: (s: TemplateStringsArray, ...v: unknown[]) => any = (htm as unknown as { bind(f: typeof h): any }).bind(h);

export interface BoxHostConfig {
  /** The plugin folder's name: who its boxes act as. */
  plugin: string;
  /** The repository the plugin came from (`acme/job-search`), when the host knows it: the views menu shows it (plugins/views). */
  repo?: string;
  boxes: BoxDef[];
  /** The box server, ending in `/`: a box's frame is `<origin><plugin>/<src>`. */
  origin: string;
  /** The bridge, ending in `/` (app/boot.ts adds it). */
  bridge?: string;
  /**
   * The version of the plugin's code its boxes are served from (a host that
   * updates plugins, such as a generation). A new one loads each box again,
   * behind the one that shows; none, a box loads again only when its `src`
   * changes.
   */
  version?: string | number;
}

/** Calls the map as an actor for the person at the page (edition 24): what the host hands a box's calls to. */
export type CallAs = (actor: Actor, key: string, method: string, args: Json[]) => Promise<Json>;

/**
 * How long a box's invocation of its own plugin's action is tried again
 * while no such action is registered, ms (#173): its plugin is reloading,
 * and the page may load the new view before the action is back. An action
 * that isn't registered never ran, so trying it again does nothing twice.
 */
export const REGISTER_MS = 90_000;
/** The waits between tries, ms: short at first, then every few seconds. */
const AGAIN_MS = [250, 500, 1000, 2000, 4000];

const sleep = (ms: number) => new Promise<void>((ok) => setTimeout(ok, ms));

/** Whether an invocation's outcome, or what it threw, is "no such action is registered now". */
const unregistered = (out: { value?: Json; refusal?: Json }): boolean => {
  const code = (r: unknown) => (r && typeof r === "object" ? (r as { code?: unknown }).code : undefined);
  const v = out.value as { ok?: unknown; refused?: unknown } | undefined;
  return code(out.refusal) === "action.unknown" || (!!v && typeof v === "object" && v.ok === false && code(v.refused) === "action.unknown");
};

/**
 * Answers one message from a box, or undefined when it is no call: what
 * isn't in `BOX_CALLS` is refused here, and nothing is called. An
 * invocation of the plugin's own action (`<plugin>.…`) that isn't
 * registered is tried again for up to `REGISTER_MS` (`wait` sleeps between
 * tries), then answered as it came.
 */
export async function answer(plugin: string, msg: unknown, call: CallAs, wait: (ms: number) => Promise<void> = sleep): Promise<BoxAnswer | undefined> {
  const m = msg as { channel?: unknown; id?: unknown; key?: unknown; method?: unknown; args?: unknown };
  if (!m || typeof m !== "object" || m.channel !== CHANNEL || typeof m.id !== "number" || typeof m.key !== "string") return undefined;
  const at = { channel: CHANNEL, id: m.id } as const;
  if (typeof m.method !== "string" || !Object.hasOwn(BOX_CALLS, m.key) || !BOX_CALLS[m.key]!.includes(m.method))
    return { ...at, error: `a box may not call ${m.key}.${String(m.method)}` };
  if (!Array.isArray(m.args)) return { ...at, error: "args: a list" };
  let args = m.args as Json[];
  let own = false;
  if (m.key === "action.invoke") {
    // On the box's own judgment: no person told it, whatever it says.
    const inv = args[0] as { action?: unknown; authority?: { basis?: unknown } } | null;
    if (!inv || typeof inv !== "object" || Array.isArray(inv)) return { ...at, error: "invoke: { action, input, reason }" };
    const basis = typeof inv.authority?.basis === "string" ? inv.authority.basis : `the ${plugin} box`;
    args = [{ ...(inv as Record<string, Json>), authority: { of: "agent", basis } }];
    own = typeof inv.action === "string" && inv.action.startsWith(`${plugin}.`);
  }
  const once = async (): Promise<BoxAnswer> => {
    try {
      return { ...at, value: await call(boxActor(plugin), m.key as string, m.method as string, args) };
    } catch (err) {
      const refusal = (err as { refusal?: Json }).refusal;
      return { ...at, error: (err as Error).message ?? String(err), ...(refusal ? { refusal } : {}) };
    }
  };
  let out = await once();
  // Its plugin is reloading: the action comes back once the new one has registered it.
  for (let waited = 0, i = 0; own && unregistered(out) && waited < REGISTER_MS; i++) {
    const ms = Math.min(AGAIN_MS[Math.min(i, AGAIN_MS.length - 1)]!, REGISTER_MS - waited);
    await wait(ms);
    waited += ms;
    out = await once();
  }
  return out;
}

/** Each box view's state (edition 26), by `<plugin>/<name>`, with how many times it was set. */
export type Kept = Map<string, { value: Json; n: number }>;

/**
 * Answers a view's `state` message, or undefined when it is none: `get`
 * gives the last value set for the view, or null; `set` keeps one, up to
 * `STATE_MAX` as JSON. `n` is how many times it was set as of this answer,
 * so the host knows what that frame has seen.
 */
export function held(kept: Kept, view: string, msg: unknown): { answer: BoxAnswer; n: number } | undefined {
  const m = msg as { channel?: unknown; id?: unknown; state?: unknown; value?: unknown };
  if (!m || typeof m !== "object" || m.channel !== CHANNEL || typeof m.id !== "number" || (m.state !== "get" && m.state !== "set")) return undefined;
  const at = { channel: CHANNEL, id: m.id } as const;
  const had = kept.get(view);
  if (m.state === "get") return { answer: { ...at, value: had?.value ?? null }, n: had?.n ?? 0 };
  let text: string | undefined;
  try {
    text = JSON.stringify(m.value ?? null);
  } catch {
    text = undefined;
  }
  if (text === undefined) return { answer: { ...at, error: "state: a JSON value" }, n: had?.n ?? 0 };
  if (text.length > STATE_MAX) return { answer: { ...at, error: `state: at most ${STATE_MAX} characters as JSON, not ${text.length}` }, n: had?.n ?? 0 };
  const now = { value: JSON.parse(text) as Json, n: (had?.n ?? 0) + 1 };
  kept.set(view, now);
  return { answer: { ...at, value: null }, n: now.n };
}

/** The bridge's `/call`, naming the actor (plugins/bridge/server.ts `agentActor`), for the person at the page (`for: "page"`). */
export const bridgeCall = (bridge: string, f: typeof fetch = fetch): CallAs => async (actor, key, method, args) => {
  const res = await f(bridge + "call", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key, method, args, actor, for: "page" }) });
  const out = (await res.json()) as { value?: Json; error?: string; refusal?: Json };
  if (out.error !== undefined) throw Object.assign(new Error(out.error), out.refusal ? { refusal: out.refusal } : {});
  return out.value ?? null;
};

/**
 * Every token as the page has it at `el`: its value there, else its plain
 * one. Raw, quotes kept, as a custom property holds it.
 */
export function tokensAt(get: (name: string) => string): Record<string, string> {
  return Object.fromEntries(Object.entries(TOKENS).map(([name, plain]) => [name, get(name).trim() || plain]));
}

/**
 * A box view's two frames: the one that shows (`front`) and the one loading
 * behind it. Each is its frame's URL, or nothing.
 */
export interface Frames {
  a?: string;
  b?: string;
  front: "a" | "b";
  /** Whether the front one has loaded: until then it is hidden, and the page's surface shows. */
  shown?: boolean;
  /** A URL that didn't load. The front one stays (or, when it was the front one, nothing shows). */
  failed?: string;
}

const behind = (s: Frames): "a" | "b" => (s.front === "a" ? "b" : "a");
/** The URL that shows, or loads to show first. */
export const showing = (s: Frames): string | undefined => s[s.front];
/** The URL loading behind it, if any. */
export const loading = (s: Frames): string | undefined => s[behind(s)];

/**
 * Asked to show `url`: the first one loads in front; a new one loads behind
 * the one that shows, which stays until it has (`loaded`). The one showing
 * asked for again drops what loads behind. One that just failed isn't tried
 * again until asked (`retry`).
 */
export function want(s: Frames, url: string): Frames {
  const front = s[s.front];
  if (!front) return { front: s.front, [s.front]: url };
  if (front === url) return s.failed === url || !loading(s) ? s : { front: s.front, [s.front]: front, shown: s.shown };
  if (loading(s) === url || s.failed === url) return s;
  return { front: s.front, [s.front]: front, [behind(s)]: url, shown: s.shown };
}

/**
 * A frame finished loading `url`, `ok` if it is there to show. The one
 * behind, loaded, comes to the front and the old one goes; not loaded, it
 * goes and the old one stays. The front one shows either way, said as failed
 * when it isn't there.
 */
export function loaded(s: Frames, url: string, ok: boolean): Frames {
  if (showing(s) === url && !s.shown) return { ...s, shown: true, ...(ok ? {} : { failed: url }) };
  if (loading(s) !== url) return s;
  const at = behind(s);
  if (ok) return { front: at, [at]: url, shown: true };
  return { front: s.front, [s.front]: s[s.front], shown: s.shown, failed: url };
}

/** Tries a URL that failed again: behind the one that shows, or in front when it was the front one. */
export function retry(s: Frames): Frames {
  const url = s.failed;
  if (!url) return s;
  if (showing(s) === url) {
    const at = behind(s);
    return { front: at, [at]: url };
  }
  return want({ ...s, failed: undefined }, url);
}

/** How long a frame may take to load before it counts as failed, ms. */
export const LOAD_MS = 30000;

/** Whether a box's file is there: its server allows any origin to read it (spec/box.md). */
const there = (url: string): Promise<boolean> =>
  fetch(url, { method: "HEAD", cache: "no-store", credentials: "omit" }).then(
    (r) => r.ok,
    () => false,
  );
/** Each frame's check, begun as it begins to load, so a slow server is waited for once. */
const checks = new Map<string, Promise<boolean>>();
const check = (url: string) => checks.get(url) ?? (checks.set(url, there(url)), checks.get(url)!);
/** Two frames: what a frame drew first, with its tokens, is painted before it shows (at once in a hidden page, which draws none). */
const painted = () =>
  new Promise<void>((ok) => {
    if (document.hidden) return ok();
    requestAnimationFrame(() => requestAnimationFrame(() => ok()));
    setTimeout(ok, 250);
  });

/** What each box view should show now, by `<plugin>/<name>`: set by the entry loaded last. */
const wanted = new Map<string, { url: string; title: string; plugin: string; sandbox: string }>();
/** Every box frame in the page, to its plugin: shared by every host, so a view kept through a reload is answered by the new one. */
const frameOf = new Map<HTMLIFrameElement, string>();
/** Each view's state, kept while the page is open (`held`). */
const kept: Kept = new Map();
/** How many times its view's state had been set when each frame last read or set it. */
const seen = new WeakMap<HTMLIFrameElement, number>();
/** One view per box, the same across reloads of its entry: the renderer keeps it in place (plugins/renderer), and its frames with it. */
const views = new Map<string, () => any>();

const line = { position: "absolute", top: "0", left: "0", right: "0", height: "2px", background: "var(--pick)", pointerEvents: "none", zIndex: "1" };
const note = { display: "flex", gap: "var(--space-3)", alignItems: "baseline", padding: "var(--space-2) var(--space-3)", font: "inherit", fontSize: "var(--text-s)", color: "var(--quiet)" };
const plain = { font: "inherit", fontSize: "inherit", color: "var(--pick)", background: "none", border: "0", padding: "0", cursor: "pointer" };

/** The loading line: still, or breathing slowly where motion is welcome. */
const breathe = (el: HTMLElement | null) => {
  if (!el || typeof el.animate !== "function" || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  el.animate([{ opacity: 0.25 }, { opacity: 0.85 }], { duration: 1200, direction: "alternate", iterations: Infinity, easing: "ease-in-out" });
};

function viewOf(key: string): () => any {
  const had = views.get(key);
  if (had) return had;
  const View = () => {
    const w = wanted.get(key);
    const [s, set] = useState<Frames>(() => (w ? want({ front: "a" }, w.url) : { front: "a" }));
    useEffect(() => {
      if (w) set((x) => want(x, w.url));
    }, [w?.url]);
    const back = loading(s);
    // One that never finishes loading has failed.
    const pending = back ?? (s.shown ? undefined : showing(s));
    useEffect(() => {
      if (!pending) return;
      const late = setTimeout(() => set((x) => loaded(x, pending, false)), LOAD_MS);
      return () => clearTimeout(late);
    }, [pending]);
    // Heard from as soon as it is in the page: an effect runs a frame later, and a box that
    // loads sooner says `ready` to no one, so it never gets its tokens.
    const refs = useMemo(() => {
      const at: Record<"a" | "b", HTMLIFrameElement | null> = { a: null, b: null };
      const ref = (which: "a" | "b") => (el: HTMLIFrameElement | null) => {
        if (at[which]) frameOf.delete(at[which]!);
        at[which] = el;
        if (el && w) frameOf.set(el, w.plugin);
      };
      return { a: ref("a"), b: ref("b"), at };
    }, []);
    // Come to the front: what the one before set after this one read it is sent to it.
    useEffect(() => {
      const el = refs.at[s.front];
      const had = kept.get(key);
      if (!el || !s.shown || !had || !seen.has(el) || seen.get(el) === had.n) return;
      seen.set(el, had.n);
      el.contentWindow?.postMessage({ channel: CHANNEL, state: had.value } satisfies BoxStateNow, "*");
    }, [s.front, s.shown]);
    if (!w) return null;
    const frame = (which: "a" | "b") => {
      const url = s[which];
      if (!url) return null;
      const front = which === s.front;
      if (!front || !s.shown) void check(url);
      const onLoad = async () => {
        const ok = await check(url);
        checks.delete(url);
        if (ok) await painted();
        set((x) => loaded(x, url, ok));
      };
      return html`<iframe
        key=${which}
        ref=${refs[which]}
        src=${url}
        sandbox=${w.sandbox}
        referrerpolicy="no-referrer"
        title=${w.title}
        data-box=${key}
        data-front=${front ? "" : undefined}
        aria-hidden=${front ? undefined : "true"}
        tabindex=${front ? undefined : "-1"}
        onLoad=${onLoad}
        style=${{
          display: "block",
          width: "100%",
          height: "100%",
          minHeight: "120px",
          border: "0",
          background: "transparent",
          // A box that names no scheme is light: the frame is too, so it stays see-through until its own sheet paints.
          colorScheme: "light",
          ...(front
            ? { position: "static", visibility: s.shown ? "visible" : "hidden", pointerEvents: "auto" }
            : { position: "absolute", top: "0", left: "0", visibility: "hidden", pointerEvents: "none" }),
        }}
      ></iframe>`;
    };
    const failed = s.failed;
    // The frame is as tall as its content (`{ height }`), so it never scrolls itself: this box fills the
    // slot and scrolls when the content is taller, and grows with it where the slot does.
    return html`<div data-box-view=${key} style=${{ position: "relative", height: "100%", minHeight: "120px", overflow: "auto" }}>
      ${back && html`<div role="status" aria-label="Loading the new version" title="Loading the new version" ref=${breathe} style=${line}></div>`}
      ${failed &&
      html`<div role="status" style=${note}>
        <span>${failed === showing(s) ? "This view didn't load." : "The new version didn't load, so this is the one before."}</span>
        <button type="button" style=${plain} onClick=${() => set(retry)}>Try again</button>
      </div>`}
      ${frame("a")}${frame("b")}
    </div>`;
  };
  views.set(key, View);
  return View;
}

const host: Plugin<BoxHostConfig> = {
  id: "box",
  about: "Shows a plugin's own views in a frame of their own.",
  category: "system",
  inject: ["slot.fill"],
  apply(ctx: Context, config: BoxHostConfig) {
    const call = config.bridge ? bridgeCall(config.bridge) : async () => {
      throw new Error("no bridge: this page has no way to the map");
    };
    const mine = () => [...frameOf].filter(([, p]) => p === config.plugin).map(([el]) => el);
    const tokensFor = (el: HTMLIFrameElement): BoxTokens => ({
      channel: CHANNEL,
      tokens: tokensAt((name) => getComputedStyle(el).getPropertyValue(`--${name}`)),
    });
    // An opaque origin can't be named: `*`. What goes is the plugin's own answers and the tokens.
    const send = (el: HTMLIFrameElement, m: BoxAnswer | BoxTokens) => el.contentWindow?.postMessage(m, "*");
    const restyle = () => mine().forEach((el) => send(el, tokensFor(el)));

    ctx.effect(() => {
      const onMessage = async (e: MessageEvent) => {
        const el = mine().find((f) => f.contentWindow === e.source);
        if (!el) return;
        const m = e.data as { channel?: unknown; ready?: unknown; height?: unknown; state?: unknown };
        if (!m || m.channel !== CHANNEL) return;
        if (m.ready === true) return send(el, tokensFor(el));
        if (m.state !== undefined) {
          const view = el.dataset.box;
          const out = view ? held(kept, view, e.data) : undefined;
          if (!out) return;
          seen.set(el, out.n);
          return send(el, out.answer);
        }
        if (typeof m.height === "number" && Number.isFinite(m.height)) {
          el.style.height = `${Math.max(0, Math.min(m.height, 10000))}px`;
          return;
        }
        const out = await answer(config.plugin, e.data, call);
        if (out && frameOf.has(el)) send(el, out);
      };
      const dark = matchMedia("(prefers-color-scheme: dark)");
      addEventListener("message", onMessage);
      document.addEventListener(CHANGED, restyle);
      dark.addEventListener("change", restyle);
      return () => {
        removeEventListener("message", onMessage);
        document.removeEventListener(CHANGED, restyle);
        dark.removeEventListener("change", restyle);
      };
    });

    const fill = ctx.get<SlotFill>("slot.fill");
    const version = config.version === undefined ? "" : `?v=${encodeURIComponent(String(config.version))}`;
    for (const box of config.boxes) {
      const key = `${config.plugin}/${box.name}`;
      const url = new URL(`${encodeURIComponent(config.plugin)}/${box.src.replaceAll("\\", "/")}`, config.origin).href + version;
      ctx.effect(() => {
        wanted.set(key, { url, title: box.title ?? box.name, plugin: config.plugin, sandbox: boxSandbox({ download: box.download === true, links: box.links === true }) });
        // Kept while the entry reloads, as its view is; gone with it.
        return () => {
          if (ctx.fiber.target === null && wanted.get(key)?.url === url) wanted.delete(key);
        };
      });
      fill.fill({ slot: box.slot, name: box.name, ...(box.title ? { title: box.title } : {}), ...(box.when ? { when: box.when } : {}), view: viewOf(key) });
    }
  },
};

export default host;
