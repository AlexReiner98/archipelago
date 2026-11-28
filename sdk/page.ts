/**
 * For a plugin's page side: Preact with htm, its styles, the size and theme
 * it draws in, and changes made as the person at the page. Each helper uses
 * only what the plugin injected: none hands out a capability.
 */
import { h } from "preact";
import { useEffect, useState } from "preact/hooks";
import htm from "htm";
import type { ActionInvoke, Outcome } from "../spec/action.ts";
import { UNDO } from "../spec/action.ts";
import type { Json } from "../spec/common.ts";
import { onStyle, sheet } from "../spec/style.ts";
import type { Context } from "../runtime/core.ts";

export { h };
export { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";

/** htm bound to the page's one copy of Preact: html`<div class=${c}>…</div>`. */
export const html: (strings: TemplateStringsArray, ...values: unknown[]) => any = (htm as unknown as { bind(f: typeof h): any }).bind(h);

/**
 * Adds CSS to the page while the plugin is loaded, each style token given
 * its plain fallback. Start every class with the plugin's id. With no page
 * (a test on Node) it does nothing.
 */
export function addStyle(ctx: Context, css: string): void {
  if (typeof document === "undefined") return;
  ctx.effect(() => {
    const style = document.createElement("style");
    style.textContent = sheet(css);
    document.head.append(style);
    return () => style.remove();
  });
}

/** An element's width and height in pixels, followed: `[0, 0]` until it is measured. The element is there from the first drawing on. */
export function useSize(element: { current: Element | null }): [width: number, height: number] {
  const [size, set] = useState<[number, number]>([0, 0]);
  useEffect(() => {
    if (!element.current) return;
    const seen = new ResizeObserver(([e]) => e && set([e.contentRect.width, e.contentRect.height]));
    seen.observe(element.current);
    return () => seen.disconnect();
  }, []);
  return size;
}

/** Redraws when the theme changes, and returns a number that changes with it: for a canvas, which reads tokens itself (`read` in spec/style.ts). */
export function useTheme(): number {
  const [n, set] = useState(0);
  useEffect(() => onStyle(() => set((x) => x + 1)), []);
  return n;
}

/** Recorded with a change: `reason` is why it was made, `basis` what the person did ("clicked Water in Plants"). */
export interface Why {
  reason: string;
  basis: string;
}

export interface Person {
  /** Runs a declared action. A refusal is an answer (`ok: false`), never thrown. */
  act<O extends Json = Json>(action: string, input: Json, why: Why): Promise<Outcome<O>>;
  /** Takes back a change, by the `change` of its outcome. */
  undo(change: string, why: Why): Promise<Outcome>;
}

/**
 * Changes made on the say-so of the person at the page. The plugin injects
 * `action.invoke`. Call it only from something the person did, such as a
 * click: it is recorded as their decision. Who they are comes from the
 * page's own connection, so a plugin can't name someone else.
 */
export function person(ctx: Context): Person {
  const invoke = ctx.get<ActionInvoke>("action.invoke");
  const act: Person["act"] = (action, input, { reason, basis }) => invoke.invoke({ action, input, authority: { of: "human", basis }, reason });
  return { act, undo: (change, why) => act(UNDO, { change }, why) };
}
