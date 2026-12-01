/**
 * Views whose code is a versioned copy (under /ext/@…, plugins/living):
 * one that throws shows why in its place, and breaks nothing around it; and
 * all of a plugin's can be drawn once out of sight, to see if they throw.
 * Every other plugin's views are drawn as they were given.
 */
import { Component, Fragment, h, render, type ComponentChildren } from "preact";
import type { Dispose } from "../../spec/common.ts";
import type { View } from "../../spec/slot.ts";

/** The key the renderer provides it as: its own, not a spec contract. */
export const DRAWS = "renderer.draws";

/** A view that threw while it was on the page. */
export interface DrawFailed {
  /** The path of the module that filled it. */
  code: string;
  /** Its fill, as plugin/name. */
  fill: string;
  error: string;
}

/** `renderer.draws`. */
export interface Draws {
  /**
   * Draws every view filled from code under `path` once, out of sight, and
   * takes them away again. Says why the first that throws did. A view whose
   * slot hands it props is left out: there are none to give it here.
   */
  draw(path: string): Promise<string | undefined>;
  /** Hears of each view on the page that throws. */
  watch(on: (failed: DrawFailed) => void): Dispose;
}

/** How long a view drawn out of sight is kept, so its effects run too: Preact runs them after the next frame, or 35 ms. */
export const EFFECTS_MS = 60;

const textOf = (e: unknown) => String((e as Error)?.message ?? e);

interface GuardProps {
  name: string;
  failed(error: string): void;
  children?: ComponentChildren;
}

/** Draws its children, or why they threw. */
export class Guard extends Component<GuardProps, { error?: string }> {
  static getDerivedStateFromError(e: unknown) {
    return { error: textOf(e) };
  }
  componentDidCatch(e: unknown) {
    this.props.failed(textOf(e));
  }
  render(p: GuardProps, s: { error?: string }) {
    return s.error === undefined ? p.children : h("div", { style: "padding:var(--space-4);color:var(--failed);overflow-wrap:anywhere", role: "alert" }, `${p.name} couldn't draw: ${s.error}`);
  }
}

/** A view that says why in its place when it throws. */
export function guarded(view: View<any>, name: string, failed: (error: string) => void): View<any> {
  return (props) => h(Guard, { name, failed }, h(view, props));
}

/** Draws these once, out of sight. Says why the first that throws did. */
export async function drawn(views: { name: string; view: View<any> }[]): Promise<string | undefined> {
  if (!views.length || typeof document === "undefined") return undefined;
  const box = document.createElement("div");
  box.setAttribute("aria-hidden", "true");
  box.setAttribute("inert", "");
  box.style.cssText = "position:fixed;left:-10000px;top:0;width:1000px;height:700px;overflow:hidden;visibility:hidden";
  document.body.append(box);
  const errors: string[] = [];
  try {
    render(h(Fragment, {}, views.map(({ name, view }) => h(Guard, { key: name, name, failed: (e) => void errors.push(`${name} couldn't draw: ${e}`) }, h(view, {})))), box);
    await new Promise((ok) => setTimeout(ok, EFFECTS_MS));
  } catch (err) {
    errors.push(textOf(err));
  } finally {
    try {
      render(null, box);
    } catch (err) {
      errors.push(`a view couldn't be put away: ${textOf(err)}`);
    }
    box.remove();
  }
  return errors[0];
}
