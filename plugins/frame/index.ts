/**
 * The frame we ship (spec/frame.md): fills `root` with the six regions and
 * nothing in them. Top and bottom run across, left and right stand beside
 * the center, over floats above all. A region with no fills takes no room.
 * Center shows one fill at a time: the one `here.view` names, else the
 * first, and the frame sets `here.view` to what it shows. With the config's
 * `wait`, it shows nothing until `here.view` first names a fill that is
 * there: a picker chooses the first view (center.ts). Left and right
 * stack their fills, sharing the height, each under its title when there
 * are two or more. Widths are style tokens. A side folds to a rail and
 * opens again (fold.ts): the folded fills are the page key `frame.folded`,
 * first the config's `folded`. The host's links, the config's `links`, show
 * at the end of the top bar (links.ts); with none, nothing does.
 */
import { h } from "preact";
import { useEffect, useState } from "preact/hooks";
import htm from "htm";
import type { HereDeclare, HereRead, HereSet } from "../../spec/here.ts";
import { KEYS } from "../../spec/here.ts";
import type { Region, SlotFill, SlotRead } from "../../spec/slot.ts";
import { REGIONS, fillKey } from "../../spec/slot.ts";
import type { Context, Plugin } from "../../runtime/core.ts";
import { sheet } from "../../spec/style.ts";
import { MARKS } from "../../sdk/ui.ts";
import { centerShown } from "./center.ts";
import { FOLDED, foldedOf, foldRegion, isRail } from "./fold.ts";
import { hostLinks } from "./links.ts";

// htm ships CommonJS types; in the page its module export is the function itself.
const html: (s: TemplateStringsArray, ...v: unknown[]) => any = (htm as unknown as { bind(f: typeof h): any }).bind(h);

const STYLE = sheet(`
html, body { margin:0; height:100%; }
html { background:var(--bg); }
body { background:var(--surface) fixed; color:var(--fg); font:var(--text)/var(--leading) var(--font); }
#app { height:100%; }
.fr { display:grid; height:100%; grid-template-rows:auto minmax(0,1fr) auto; grid-template-columns:auto minmax(0,1fr) auto;
  grid-template-areas:"top top top" "left center right" "bottom bottom bottom"; }
.fr-top { grid-area:top; position:relative; z-index:5; display:flex; align-items:center; gap:var(--space-3); min-height:48px; box-sizing:border-box; padding:var(--space-2) var(--space-4); border-bottom:1px solid var(--line); white-space:nowrap; container:ui-top / inline-size; backdrop-filter:var(--glass); -webkit-backdrop-filter:var(--glass); }
.fr-top > * { min-width:0; flex:none; order:3; }
.fr-top > .ui-top-start { order:0; }
.fr-top > .ui-top-mid { order:1; flex:0 1 30rem; margin-left:var(--space-4); }
.fr-top::after { content:""; order:2; flex:1 1 0; }
.fr-top > .fr-links { order:4; display:flex; align-items:center; gap:var(--space-3); padding-left:var(--space-3); border-left:1px solid var(--line); font-size:var(--text-s); }
.fr-top > .fr-links:first-child { padding-left:0; border-left:0; }
.fr-links a { color:var(--dim); text-decoration:none; }
.fr-links a:hover, .fr-links a:focus-visible { color:var(--fg); }
.fr-bottom { grid-area:bottom; display:flex; align-items:center; gap:var(--space-5); padding:var(--space-2) var(--space-4); border-top:1px solid var(--line); color:var(--dim); font-size:var(--text-s); }
.fr-left, .fr-right { min-height:0; position:relative; display:flex; flex-direction:column; background:var(--panel); backdrop-filter:var(--glass); -webkit-backdrop-filter:var(--glass); }
.fr-left { grid-area:left; width:min(var(--frame-left), 28vw); border-right:1px solid var(--line); }
.fr-right { grid-area:right; width:min(var(--frame-right), 32vw); border-left:1px solid var(--line); }
.fr-part { flex:1 1 0; min-height:0; overflow:auto; display:flex; flex-direction:column; }
.fr-part > :last-child { flex:1; min-height:0; }
.fr-part + .fr-part { border-top:1px solid var(--line); }
.fr-head { padding:var(--space-3) var(--space-4) 0; color:var(--dim); font-size:var(--text-s); cursor:pointer; }
.fr-head:hover, .fr-shut:hover { color:var(--fg); }
.fr-head svg, .fr-shut svg { width:10px; height:10px; margin-right:var(--space-1); vertical-align:-1px; }
.fr-head svg { transform:rotate(90deg); }
.fr-shut { flex:none; padding:var(--space-2) var(--space-4); color:var(--dim); font-size:var(--text-s); cursor:pointer; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.fr-part + .fr-shut, .fr-shut + .fr-shut, .fr-shut + .fr-part { border-top:1px solid var(--line); }
.fr-center { grid-area:center; min-height:0; min-width:0; display:flex; overflow:auto; }
.fr-center > * { flex:1; min-width:0; }
.fr-fold { position:absolute; top:50%; z-index:3; width:14px; height:40px; margin-top:-20px; padding:0; font:inherit; font-size:var(--text-xs); line-height:1; color:var(--dim); background:var(--panel); border:1px solid var(--line); border-radius:var(--radius); cursor:pointer; opacity:.55; }
.fr-fold:hover { opacity:1; color:var(--fg); }
.fr-left > .fr-fold { right:-8px; } .fr-right > .fr-fold { left:-8px; }
.fr-rail { width:26px !important; cursor:pointer; align-items:center; padding-top:var(--space-3); gap:var(--space-3); color:var(--dim); font-size:var(--text-s); }
.fr-rail:hover { color:var(--fg); }
.fr-rail .t:hover { color:var(--pick); }
.fr-rail .t { writing-mode:vertical-rl; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; max-height:40vh; }
.fr-left.fr-rail .t { transform:rotate(180deg); }
.fr-over { position:fixed; inset:0; pointer-events:none; }
.fr-over > * { pointer-events:auto; }
`);

/** Redraws when any region's fills change. */
function useRegions(read: SlotRead) {
  const [, tick] = useState(0);
  useEffect(() => {
    const stops = REGIONS.map((r) => read.watch(r, () => tick((x) => x + 1)));
    tick((x) => x + 1);
    return () => void stops.forEach((s) => s());
  }, []);
}

const frame: Plugin = {
  id: "frame",
  about: "Lays out the page: a top bar, sides, a centre and a bottom bar.",
  category: "system",
  inject: ["slot.fill", "slot.read", "here.read", "here.set", "here.declare"],
  apply(ctx: Context, config: { folded?: string[]; wait?: boolean; links?: unknown } = {}) {
    // Until a view is first picked, a waiting frame shows nothing in the center (center.ts).
    let picked = false;
    // The host's links (spec/frame.md): read once, as a reload gives the config again.
    const links = hostLinks(config.links);
    const read = ctx.get<SlotRead>("slot.read");
    const here = ctx.get<HereRead>("here.read");
    const set = ctx.get<HereSet>("here.set");
    ctx.effect(() => ctx.get<HereDeclare>("here.declare").declare({ key: FOLDED, scope: "page", doc: "The fills folded to a rail at the page's side, as plugin/name." }));
    // The page starts with the config's folds, so any plugin can open one by taking its fill out of the list.
    if (here.get(FOLDED) === undefined && config.folded?.length) set.set(FOLDED, [...config.folded]);

    const useFolded = (): string[] => {
      const [v, setV] = useState(() => foldedOf(here.get(FOLDED), config.folded));
      useEffect(() => here.watch(FOLDED, (c) => setV(foldedOf(c.value, config.folded))) as () => void, []);
      return v;
    };

    /**
     * Left or right: every fill, stacked, each under its title (a click on it
     * shuts it to that one line); or, all folded, a rail whose titles open one
     * each, and the rest of it all.
     */
    const Side = ({ region }: { region: Region }) => {
      const fills = read.fills(region);
      const folded = useFolded();
      if (!fills.length) return null;
      const keys = fills.map(fillKey);
      const fold = (which: string[], on: boolean) => set.set(FOLDED, foldRegion(folded, which, on));
      const name = (f: (typeof fills)[number]) => f.title ?? fillKey(f).split("/").pop();
      if (isRail(keys, folded))
        return html`<div class=${`fr-${region} fr-rail`} title=${`Open ${fills.map(name).join(", ")}`} onClick=${() => fold(keys, false)}>
          <span>${region === "left" ? "›" : "‹"}</span>
          ${fills.map((f) => html`<span class="t" key=${fillKey(f)} title=${`Open ${name(f)}`} onClick=${(e: Event) => (e.stopPropagation(), fold([fillKey(f)], false))}>${name(f)}</span>`)}
        </div>`;
      return html`<div class=${`fr-${region}`}>
        ${fills.map((f) => {
          const k = fillKey(f);
          if (folded.includes(k)) return html`<div class="fr-shut" key=${k} title=${`Open ${name(f)}`} onClick=${() => fold([k], false)}>${MARKS.fold()}${name(f)}</div>`;
          return html`<div class="fr-part" key=${k}>${fills.length > 1 && html`<div class="fr-head" title=${`Shut ${name(f)}`} onClick=${() => fold([k], true)}>${MARKS.fold()}${name(f)}</div>`}<${f.view} /></div>`;
        })}
        <button class="fr-fold" title="Fold to the side" onClick=${() => fold(keys, true)}>${region === "left" ? "‹" : "›"}</button>
      </div>`;
    };

    const Frame = () => {
      useRegions(read);
      const [view, setView] = useState(here.get<string>(KEYS.view));
      useEffect(() => here.watch(KEYS.view, (c) => setView(c.value as string | undefined)) as () => void, []);
      const center = read.fills("center");
      if (center.some((f) => fillKey(f) === view)) picked = true;
      const shown = centerShown(center, fillKey, view, !!config.wait && !picked);
      const key = shown && fillKey(shown);
      useEffect(() => {
        // Read the fills again: a plugin reloading takes its fill away and puts it back, and a render made
        // in between would stand another fill in for a view that is already back.
        if (key && key !== view && !read.fills("center").some((f) => fillKey(f) === view)) set.set(KEYS.view, key);
      }, [key, view]);
      return html`
        <div class="fr">
          ${(read.fills("top").length > 0 || links.length > 0) &&
          html`<div class="fr-top">
            <${read.Slot} name="top" />
            ${links.length > 0 && html`<nav class="fr-links" aria-label="Host">${links.map((l) => html`<a key=${l.href} href=${l.href} title=${l.title}>${l.label}</a>`)}</nav>`}
          </div>`}
          <${Side} region="left" />
          <div class="fr-center">${shown && html`<${shown.view} key=${key} />`}</div>
          <${Side} region="right" />
          ${read.fills("bottom").length > 0 && html`<div class="fr-bottom"><${read.Slot} name="bottom" /></div>`}
          <div class="fr-over"><${read.Slot} name="over" /></div>
        </div>
      `;
    };

    ctx.effect(() => {
      const style = document.createElement("style");
      style.textContent = STYLE;
      document.head.append(style);
      return () => style.remove();
    });
    ctx.get<SlotFill>("slot.fill").fill({ slot: "root", name: "frame", view: Frame });
  },
};

export default frame;
