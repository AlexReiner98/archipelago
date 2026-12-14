/**
 * box: a plugin's page code the map doesn't trust, in a sandboxed frame.
 * Edition 14, proposed; `wasm` edition 25 (#164); a view's state edition 26
 * (#172); `download` edition 27 (#170); `links` edition 30 (#200). See box.md.
 *
 * A box is not a capability: nothing is injected. It is a format, like a
 * frame or a change set: what a page host puts around a box, and the
 * messages that pass between them. The host fills a slot with the frame
 * and answers its messages; the frame reaches the map only through them,
 * as the plugin, never as the person at the page.
 */
import type { Invocation } from "./action.ts";
import type { Actor, Json, Term } from "./common.ts";

/**
 * The frame's `sandbox` attribute: scripts, and nothing else. Never
 * `allow-same-origin`: without it the frame's origin is opaque, so it
 * reads no cookie, no storage and no DOM of the page, whatever it is
 * served from.
 */
export const SANDBOX = "allow-scripts";

/** What a box that declares `links` adds to its sandbox (edition 30): a link may open a new tab, and the page there is not sandboxed. */
export const LINKS = "allow-popups allow-popups-to-escape-sandbox";

/**
 * A box's frame's `sandbox`, and its page's `sandbox` directive: `SANDBOX`,
 * `allow-downloads` for a box that declares `download` (edition 27, #170),
 * so a file it makes can be saved, and `LINKS` for one that declares
 * `links` (edition 30, #200), so a web link it shows opens in a new tab. Nothing
 * else is ever added: never `allow-same-origin`, never
 * `allow-top-navigation`.
 */
export const boxSandbox = (opts: { download?: boolean; links?: boolean } = {}): string =>
  [SANDBOX, ...(opts.download ? ["allow-downloads"] : []), ...(opts.links ? [LINKS] : [])].join(" ");

/**
 * The Content-Security-Policy a box's files are served with, for the
 * pages that may hold it (`ancestors`, their origins). `sandbox` holds a
 * box opened on its own as it holds one in a frame; `connect-src 'none'`
 * leaves the frame no network of its own, so the messages are its one
 * way out; script, style, picture and font come from the box's own
 * server, styles inline too.
 *
 * `wasm` (edition 25, #164): a box that declares it (`BoxDef.wasm`) may
 * also compile WebAssembly (`'wasm-unsafe-eval'` in `script-src`), and
 * nothing else changes. It allows no JS `eval`; the module runs with only
 * the imports the box's own script hands it, and it still has no network.
 *
 * `download` (edition 27, #170): a box that declares it (`BoxDef.download`)
 * may give the person a file it made (`<a download>` to a `blob:` or
 * `data:` URL): `allow-downloads` in its `sandbox`, as in its frame's
 * (`boxSandbox`). It still has no network and opens no window.
 *
 * `links` (edition 30, #200): a box that declares it (`BoxDef.links`) may open a
 * web link in a new tab (`<a target="_blank">`): `LINKS` in its `sandbox`,
 * as in its frame's. The tab is the person's browser's, not the box's: the
 * box still has no network, and navigates nothing above it.
 */
export function boxPolicy(ancestors: readonly string[], opts: { wasm?: boolean; download?: boolean; links?: boolean } = {}): string {
  return [
    `sandbox ${boxSandbox(opts)}`,
    "default-src 'none'",
    opts.wasm ? "script-src 'self' 'wasm-unsafe-eval'" : "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
    `frame-ancestors ${ancestors.length ? ancestors.join(" ") : "'none'"}`,
  ].join("; ");
}

/** What a box is, as a plugin folder declares it (`box` in its archipelago.json). */
export interface BoxDef {
  /** Unique within the folder, stable across reloads: the fill's name. */
  name: string;
  /** The slot it fills: a region (`REGIONS`, slot.ts) or a declared slot. */
  slot: string;
  /** Its HTML file, relative to the folder. */
  src: string;
  /** What a frame shows for it (FillDef `title`). */
  title?: string;
  /** Shown only while `here` matches (FillDef `when`). */
  when?: Record<string, Json>;
  /**
   * It compiles WebAssembly (edition 25, #164): its page is served with
   * `boxPolicy(ancestors, { wasm: true })`. The views menu says so.
   */
  wasm?: boolean;
  /**
   * It gives the person files it made (edition 27, #170): its frame and its
   * page are sandboxed with `allow-downloads` (`boxSandbox`, `boxPolicy`).
   * The views menu says so.
   */
  download?: boolean;
  /**
   * It opens web links in a new tab (edition 30, #200): its frame and its page are
   * sandboxed with `allow-popups allow-popups-to-escape-sandbox` (`LINKS`,
   * `boxSandbox`, `boxPolicy`). The views menu says so.
   */
  links?: boolean;
}

/** Who a box acts as: the plugin (its folder's name), an agent, never the person at the page. */
export const boxActor = (plugin: string): Actor => ({ id: `box:${plugin}`, kind: "agent" });

/**
 * What a box may call, by key and method: bounded reads of the graph, and
 * running an action. Anything else is refused before it leaves the page.
 */
export const BOX_CALLS: Readonly<Record<string, readonly string[]>> = {
  "graph.read": ["get", "of", "links"],
  "action.invoke": ["invoke"],
};

/** Every message, both ways, carries this; any other message is not the box's. */
export const CHANNEL = "archipelago.box";

/** The frame says it is listening: the host answers with the tokens. */
export interface BoxReady {
  channel: typeof CHANNEL;
  ready: true;
}

/** A call: `key` and `method` from `BOX_CALLS`, its `args` as JSON. */
export interface BoxCall {
  channel: typeof CHANNEL;
  /** The frame's own number for it; the answer carries it back. */
  id: number;
  key: string;
  method: string;
  args: Json[];
}

/** `action.invoke`'s call, typed. */
export type BoxInvoke = BoxCall & { key: "action.invoke"; method: "invoke"; args: [Invocation] };

/** How tall the frame's content is, in CSS pixels: the host sizes the frame to it. */
export interface BoxSize {
  channel: typeof CHANNEL;
  height: number;
}

/**
 * A view's state (edition 26, #172): what the person had in progress in it
 * (a half-typed edit, a pick), which the page keeps for that view while it
 * is open, so a new version of the view, loaded after its plugin reloads,
 * can take it up. Never written to the map, and gone with the page. `get`
 * answers `{ id, value }`, the last one set or null; `set` answers
 * `{ id, value: null }`, or an error for one over `STATE_MAX`.
 */
export type BoxState = { channel: typeof CHANNEL; id: number; state: "get" } | { channel: typeof CHANNEL; id: number; state: "set"; value: Json };

/** The most a view's state may be, as JSON, in characters. */
export const STATE_MAX = 256 * 1024;

export type FromBox = BoxReady | BoxCall | BoxSize | BoxState;

/** A call's answer: `value`, or `error` and the refusal when there is one. */
export interface BoxAnswer {
  channel: typeof CHANNEL;
  id: number;
  value?: Json;
  error?: string;
  refusal?: Json;
}

/**
 * The style tokens (style.md) as the page has them where the frame is: a
 * value for every name in `TOKENS`, sent on `ready` and again whenever
 * they change. The frame sets each as a custom property on its own root.
 */
export interface BoxTokens {
  channel: typeof CHANNEL;
  tokens: Record<string, string>;
}

/**
 * The view's state, set by the version of the view shown before this one
 * after this one read it (edition 26): sent when this one comes to the
 * front, so nothing typed while it loaded is lost.
 */
export interface BoxStateNow {
  channel: typeof CHANNEL;
  state: Json;
}

export type ToBox = BoxAnswer | BoxTokens | BoxStateNow;

/** The box vocabulary, edition 14; seen by both, edition 23; for the person at the page, edition 24; view state, edition 26; saving a file, edition 27; opening a link, edition 30. */
export const terms: Term[] = [
  { term: "box", doc: "A plugin's page code the map doesn't trust, in a sandboxed frame from another origin; it reaches the map only through messages, as the plugin.", since: 14 },
  { term: "seen by both", doc: "What a box's read gave in edition 23: what the plugin sees that the person at the page sees too. Replaced in edition 24 by a call for the person at the page.", since: 23 },
  { term: "for the person at the page", doc: "How a box's call is made: as the plugin, for the person at the page, so their sight and rights apply, and a change set names them as for beside the plugin as actor. An action asked of a plugin at a distance for a person is for them while the plugin answers it.", since: 24 },
  { term: "view state", doc: "What a person had in progress in a box view, kept by the page for that view while it is open, so the view's next version takes it up; never written to the map.", since: 26 },
  { term: "saving a file", doc: "What a box that declares download may do: give the person a file it made, which their browser saves; its frame is sandboxed with allow-downloads, and nothing else about it changes.", since: 27 },
  { term: "opening a link", doc: "What a box that declares links may do: open a web link in a new tab of the person's browser, where the page opens as it would anywhere; its frame is sandboxed with allow-popups and allow-popups-to-escape-sandbox, and nothing else about it changes.", since: 30 },
];
