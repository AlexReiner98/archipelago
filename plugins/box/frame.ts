/**
 * A box's side of spec/box.md, for its own code: served by the box server
 * at `/@box/frame.js`, so a box's page imports it from its own origin:
 *
 *   import { call, invoke } from "/@box/frame.js";
 *   const [item] = await call("graph.read", "get", [["i_1"]]);
 *   await invoke({ action: "items.create", input: { … }, reason: "…" });
 *   const draft = await state.get();   // what was in progress before a reload
 *   input.oninput = () => void state.set({ draft: input.value });
 *
 * It sets the page's tokens as custom properties on this document's root
 * as they come, firing `style:changed`, so a sheet's `var(--fg)` and
 * spec/style.ts `read` work here as in the page. It tells the page how tall
 * the content is, so the frame fits it. No imports: it is all a box needs.
 */
const CHANNEL = "archipelago.box";

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };

const waiting = new Map<number, { ok: (v: Json) => void; fail: (e: Error) => void }>();
let n = 0;

const post = (m: Record<string, unknown>) => parent.postMessage({ channel: CHANNEL, ...m }, "*");

addEventListener("message", (e: MessageEvent) => {
  // Only the page this box is in speaks to it.
  if (e.source !== parent) return;
  const m = e.data as { channel?: unknown; id?: number; value?: Json; error?: string; refusal?: Json; tokens?: Record<string, string>; state?: Json };
  if (!m || m.channel !== CHANNEL) return;
  // Set by the version of this view shown before, after this one read it: newer than what `get` gave.
  if (m.id === undefined && "state" in m) {
    document.dispatchEvent(new CustomEvent("state:changed", { detail: m.state ?? null }));
    return;
  }
  if (m.tokens) {
    const root = document.documentElement.style;
    for (const [name, value] of Object.entries(m.tokens)) root.setProperty(`--${name}`, value);
    document.dispatchEvent(new Event("style:changed"));
    return;
  }
  const w = typeof m.id === "number" ? waiting.get(m.id) : undefined;
  if (!w) return;
  waiting.delete(m.id!);
  if (m.error !== undefined) w.fail(Object.assign(new Error(m.error), m.refusal ? { refusal: m.refusal } : {}));
  else w.ok(m.value ?? null);
});

/** Sends a message the page answers, and waits for its answer. */
function ask<T>(m: Record<string, unknown>): Promise<T> {
  const id = ++n;
  return new Promise<T>((ok, fail) => {
    waiting.set(id, { ok: ok as (v: Json) => void, fail });
    post({ id, ...m });
  });
}

/** Calls the map as this box's plugin: `key` and `method` from the spec's `BOX_CALLS`. */
export const call = <T = Json>(key: string, method: string, args: Json[] = []): Promise<T> => ask<T>({ key, method, args });

/**
 * What the person has in progress in this view (spec/box.md "A view's
 * state"): kept by the page for this view while it is open, never written
 * to the map. `get` gives the last one set, by this version of the view or
 * the one before it (its plugin reloaded), or null. A newer one set by the
 * one before after this one read it comes as `state:changed` on the
 * document, its `detail` the value, when this one comes to the front.
 */
export const state = {
  get: <T = Json>(): Promise<T | null> => ask<T | null>({ state: "get" }),
  set: (value: Json): Promise<void> => ask<null>({ state: "set", value }).then(() => undefined),
};

/**
 * Runs an action as this box's plugin (`action.invoke`): its outcome,
 * `{ ok, … }`. Its authority is always the box's own judgment (`of:
 * "agent"`); `basis` says what it rests on.
 */
export const invoke = (invocation: { action: string; input: Json; reason: string; authority?: { basis: string } }) =>
  call<{ ok: boolean; [k: string]: Json }>("action.invoke", "invoke", [invocation as unknown as Json]);

// The frame fits what it holds.
let said = -1;
const size = () => {
  const h = Math.ceil(document.documentElement.getBoundingClientRect().height);
  if (h !== said) post({ height: (said = h) });
};
new ResizeObserver(size).observe(document.documentElement);

post({ ready: true });
