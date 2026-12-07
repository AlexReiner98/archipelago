/**
 * The share plugin, page side, in the Plugins view: on each plugin's page
 * (docs' slot `docs.page`), whose items it sees. On the server, what the
 * person asking sees, and every item when it works on its own; in the page,
 * what you see; a box, what is shared with its own agent (`sightOf`).
 * Listed after the docs view, so it follows what the page says first.
 *
 * Injects slot.fill. Reads nothing: it says what follows from where the
 * plugin runs (spec/share.md).
 */
import { h } from "preact";
import htm from "htm";
import type { SlotFill } from "../../spec/slot.ts";
import type { Context, Plugin } from "../../runtime/core.ts";
import type { PluginDoc } from "../docs/read.ts";

const html: (s: TemplateStringsArray, ...v: unknown[]) => any = (htm as unknown as { bind(f: typeof h): any }).bind(h);

/** A box's entry names the folder it is for: its calls are made as `box:<folder>` (spec/box.md). */
const boxOf = (doc: PluginDoc): string | undefined => {
  const c = doc.config as { plugin?: unknown; boxes?: unknown } | undefined;
  return c && typeof c.plugin === "string" && Array.isArray(c.boxes) ? c.plugin : undefined;
};

/** Whose items a plugin sees, by where it runs, in words. Pure. */
export function sightOf(doc: PluginDoc): string[] {
  const box = boxOf(doc);
  if (box) {
    return [
      `It runs in a frame of its own, cut off from the page, and reads the map as its own agent, box:${box}, never as you. On a map people sign in to, it sees only what is shared with that agent, or lent to it with Lend my rights; on a map no one signs in to, everything.`,
    ];
  }
  const sides = new Set((doc.entries?.length ? doc.entries.map((e) => e.side) : [doc.side]).filter(Boolean));
  const out: string[] = [];
  if (sides.has("server")) {
    out.push(
      "On the server, it reads the map directly. Asked by someone (you at the page, an agent, a box), it sees only what they see. Working on its own, with no one asking, it sees every item: installing it trusts it with that.",
    );
  }
  if (sides.has("page")) out.push("In the page, it reads the map as you, through the server: it sees only what you see.");
  if (!out.length) out.push("It doesn't say where it runs, so whose items it sees is unknown.");
  return out;
}

const sight: Plugin = {
  id: "share-sight",
  about: "Says on each plugin's page whose items it sees.",
  category: "system",
  inject: ["slot.fill"],
  apply(ctx: Context) {
    const Sight = ({ plugin }: { plugin: PluginDoc }) =>
      html`<section class="dk-sec"><h4>Whose items it sees</h4>${sightOf(plugin).map((x) => html`<p key=${x}>${x}</p>`)}</section>`;
    ctx.get<SlotFill>("slot.fill").fill({ slot: "docs.page", name: "sight", view: Sight as any });
  },
};

export default sight;
