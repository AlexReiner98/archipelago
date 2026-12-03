/**
 * A box's side of spec/box.md, for its own code: served by the box server
 * at `/@box/frame.js`, so a box's page imports it from its own origin:
 *
 *   import { call, invoke } from "/@box/frame.js";
 *   const [item] = await call("graph.read", "get", [["i_1"]]);
 *   await invoke({ action: "items.create", input: { … }, reason: "…" });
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
  const m = e.data as { channel?: unknown; id?: number; value?: Json; error?: string; refusal?: Json; tokens?: Record<string, string> };
  if (!m || m.channel !== CHANNEL) return;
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

/** Calls the map as this box's plugin: `key` and `method` from the spec's `BOX_CALLS`. */
export function call<T = Json>(key: string, method: string, args: Json[] = []): Promise<T> {
  const id = ++n;
  return new Promise<T>((ok, fail) => {
    waiting.set(id, { ok: ok as (v: Json) => void, fail });
    post({ id, key, method, args });
  });
}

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
