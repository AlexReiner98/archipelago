/**
 * A frame of floating glass panels over a backdrop (spec/frame.md). It fills
 * `root` with the six regions, as `frame` does, and every fill lands in it
 * unchanged: the center shows the fill `here.view` names (frame's
 * center.ts), the sides stack their fills and fold to a rail (frame's
 * fold.ts and its page key `frame.folded`), `over` lies above all, and a
 * region with no fills takes no room (layout.ts).
 *
 * What differs is the look. Behind everything is the slot `glass.backdrop`
 * (one fill, full window); with nothing in it the page is `bg`. Top, left,
 * right and bottom are frosted panels with round corners, inset from the
 * window's edge with gaps between them; the left is a tall card. The center
 * is no panel: it is clear, so a view's own cards float over the backdrop.
 */
import { h } from "preact";
import { useEffect, useState } from "preact/hooks";
import htm from "htm";
import type { HereDeclare, HereRead, HereSet } from "../../spec/here.ts";
import { KEYS } from "../../spec/here.ts";
import type { Region, SlotDeclare, SlotFill, SlotRead } from "../../spec/slot.ts";
import { REGIONS, fillKey } from "../../spec/slot.ts";
import type { Context, Plugin } from "../../runtime/core.ts";
import { sheet } from "../../spec/style.ts";
import { centerShown } from "../frame/center.ts";
import { FOLDED, foldedOf, foldRegion, isRail } from "../frame/fold.ts";
import { BACKDROP, OWN_FOLDED, glassGrid, shownPanels } from "./layout.ts";

// htm ships CommonJS types; in the page its module export is the function itself.
const html: (s: TemplateStringsArray, ...v: unknown[]) => any = (htm as unknown as { bind(f: typeof h): any }).bind(h);

// The surface tokens are style edition 16; until a style sets them, each falls back to a token of before.
const PANEL = `background:var(--surface, var(--panel)); border:1px solid var(--surface-line, var(--line)); border-radius:var(--radius-l, var(--radius));
  box-shadow:var(--shadow, none); -webkit-backdrop-filter:blur(var(--surface-blur, 0px)); backdrop-filter:blur(var(--surface-blur, 0px));`;

const STYLE = sheet(`
html, body { margin:0; height:100%; background:var(--bg); color:var(--fg); font:var(--text)/var(--leading) var(--font); }
#app { height:100%; }
.gl { position:relative; height:100%; isolation:isolate; }
.gl-back { position:fixed; inset:0; z-index:0; overflow:hidden; pointer-events:none; }
.gl-back > * { position:absolute; inset:0; }
.gl-page { position:relative; z-index:1; display:grid; height:100%; box-sizing:border-box; padding:var(--space-4); gap:var(--space-4); }
.gl-panel { ${PANEL} box-sizing:border-box; min-width:0; min-height:0; }
.gl-top { grid-area:top; display:flex; align-items:center; gap:var(--space-5); padding:var(--space-3) var(--space-4); white-space:nowrap; }
.gl-top > * { min-width:0; }
.gl-bottom { grid-area:bottom; display:flex; align-items:center; gap:var(--space-5); padding:var(--space-2) var(--space-4); color:var(--dim); font-size:var(--text-s); }
.gl-left, .gl-right { position:relative; display:flex; flex-direction:column; padding:var(--space-2) 0; }
.gl-left { grid-area:left; width:min(var(--frame-left), 28vw); }
.gl-right { grid-area:right; width:min(var(--frame-right), 32vw); }
.gl-part { flex:1 1 0; min-height:0; overflow:auto; display:flex; flex-direction:column; }
.gl-part > :last-child { flex:1; min-height:0; }
.gl-part + .gl-part { border-top:1px solid var(--surface-line, var(--line)); }
.gl-head { padding:var(--space-3) var(--space-4) 0; color:var(--dim); font-size:var(--text-s); cursor:pointer; }
.gl-head:hover, .gl-shut:hover { color:var(--fg); }
.gl-shut { flex:none; padding:var(--space-2) var(--space-4); color:var(--dim); font-size:var(--text-s); cursor:pointer; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.gl-part + .gl-shut, .gl-shut + .gl-shut, .gl-shut + .gl-part { border-top:1px solid var(--surface-line, var(--line)); }
.gl-center { grid-area:center; min-height:0; min-width:0; display:flex; background:transparent; }
.gl-center > * { flex:1; min-width:0; }
.gl-fold { position:absolute; top:50%; z-index:3; width:14px; height:40px; margin-top:-20px; padding:0; font:inherit; font-size:var(--text-xs); line-height:1;
  color:var(--dim); background:var(--surface, var(--panel)); border:1px solid var(--surface-line, var(--line)); border-radius:var(--radius); cursor:pointer; opacity:.55; }
.gl-fold:hover { opacity:1; color:var(--fg); }
.gl-left > .gl-fold { right:-8px; } .gl-right > .gl-fold { left:-8px; }
.gl-rail { width:30px !important; cursor:pointer; align-items:center; padding-top:var(--space-3); gap:var(--space-3); color:var(--dim); font-size:var(--text-s); }
.gl-rail:hover { color:var(--fg); }
.gl-rail .t:hover { color:var(--pick); }
.gl-rail .t { writing-mode:vertical-rl; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; max-height:40vh; }
.gl-left.gl-rail .t { transform:rotate(180deg); }
.gl-over { position:fixed; inset:0; z-index:2; pointer-events:none; }
.gl-over > * { pointer-events:auto; }
`);

/** Redraws when any region's fills, or the backdrop's, change. */
function useRegions(read: SlotRead) {
  const [, tick] = useState(0);
  useEffect(() => {
    const stops = [...REGIONS, BACKDROP].map((r) => read.watch(r, () => tick((x) => x + 1)));
    tick((x) => x + 1);
    return () => void stops.forEach((s) => s());
  }, []);
}

const glass: Plugin = {
  id: "glass",
  about: "The page's layout as floating glass panels over a backdrop: a top, a bottom, two sides, a center, and a layer over them.",
  inject: ["slot.declare", "slot.fill", "slot.read", "here.read", "here.set", "here.declare"],
  apply(ctx: Context, config: { folded?: string[]; wait?: boolean } = {}) {
    // Until a view is first picked, a waiting frame shows nothing in the center (frame's center.ts).
    let picked = false;
    const read = ctx.get<SlotRead>("slot.read");
    const here = ctx.get<HereRead>("here.read");
    const set = ctx.get<HereSet>("here.set");

    ctx.get<SlotDeclare>("slot.declare").declare({
      name: BACKDROP,
      merge: "one",
      doc: "What shows behind the glass panels, filling the window. With nothing in it, the page is bg.",
    });

    // The folds are frame's page key, so they carry over between the two frames. `frame` declares it; with
    // frame off it isn't there, and glass keeps its folds in a key of its own, read the same way.
    ctx.effect(() => ctx.get<HereDeclare>("here.declare").declare({ key: OWN_FOLDED, scope: "page", doc: "The fills folded to a rail, as plugin/name, while frame.folded isn't declared." }));
    const foldKey = (): string => {
      try {
        set.set(FOLDED, here.get(FOLDED)); // unchanged: only asks whether the key is declared
        return FOLDED;
      } catch {
        return OWN_FOLDED;
      }
    };

    const useFolded = (): string[] => {
      const [v, setV] = useState(() => foldedOf(here.get(foldKey()), config.folded));
      useEffect(() => {
        const update = () => setV(foldedOf(here.get(foldKey()), config.folded));
        const stops = [here.watch(FOLDED, update), here.watch(OWN_FOLDED, update)];
        return () => void stops.forEach((s) => (s as () => void)());
      }, []);
      return v;
    };

    /** Left or right, as frame draws them, in a glass panel: stacked fills, or all folded, a rail. */
    const Side = ({ region }: { region: Region }) => {
      const fills = read.fills(region);
      const folded = useFolded();
      if (!fills.length) return null;
      const keys = fills.map(fillKey);
      const fold = (which: string[], on: boolean) => set.set(foldKey(), foldRegion(folded, which, on));
      const name = (f: (typeof fills)[number]) => f.title ?? fillKey(f).split("/").pop();
      if (isRail(keys, folded))
        return html`<div class=${`gl-panel gl-${region} gl-rail`} title=${`Open ${fills.map(name).join(", ")}`} onClick=${() => fold(keys, false)}>
          <span>${region === "left" ? "›" : "‹"}</span>
          ${fills.map((f) => html`<span class="t" key=${fillKey(f)} title=${`Open ${name(f)}`} onClick=${(e: Event) => (e.stopPropagation(), fold([fillKey(f)], false))}>${name(f)}</span>`)}
        </div>`;
      return html`<div class=${`gl-panel gl-${region}`}>
        ${fills.map((f) => {
          const k = fillKey(f);
          if (folded.includes(k)) return html`<div class="gl-shut" key=${k} title=${`Open ${name(f)}`} onClick=${() => fold([k], false)}>▸ ${name(f)}</div>`;
          return html`<div class="gl-part" key=${k}>${fills.length > 1 && html`<div class="gl-head" title=${`Shut ${name(f)}`} onClick=${() => fold([k], true)}>▾ ${name(f)}</div>`}<${f.view} /></div>`;
        })}
        <button class="gl-fold" title="Fold to the side" onClick=${() => fold(keys, true)}>${region === "left" ? "‹" : "›"}</button>
      </div>`;
    };

    const Glass = () => {
      useRegions(read);
      const [view, setView] = useState(here.get<string>(KEYS.view));
      useEffect(() => here.watch(KEYS.view, (c) => setView(c.value as string | undefined)) as () => void, []);
      // The page starts with the config's folds, so any plugin can open one by taking its fill out of the list.
      useEffect(() => {
        const k = foldKey();
        if (here.get(k) === undefined && config.folded?.length) set.set(k, [...config.folded]);
      }, []);
      const center = read.fills("center");
      if (center.some((f) => fillKey(f) === view)) picked = true;
      const shown = centerShown(center, fillKey, view, !!config.wait && !picked);
      const key = shown && fillKey(shown);
      useEffect(() => {
        // Read the fills again: a plugin reloading takes its fill away and puts it back, and a render made
        // in between would stand another fill in for a view that is already back.
        if (key && key !== view && !read.fills("center").some((f) => fillKey(f) === view)) set.set(KEYS.view, key);
      }, [key, view]);
      const panels = shownPanels((r) => read.fills(r).length);
      const grid = glassGrid(panels);
      return html`
        <div class="gl">
          <div class="gl-back"><${read.Slot} name=${BACKDROP} /></div>
          <div class="gl-page" style=${{ gridTemplateColumns: grid.columns, gridTemplateRows: grid.rows, gridTemplateAreas: grid.areas }}>
            ${panels.has("top") && html`<div class="gl-panel gl-top"><${read.Slot} name="top" /></div>`}
            <${Side} region="left" />
            <div class="gl-center">${shown && html`<${shown.view} key=${key} />`}</div>
            <${Side} region="right" />
            ${panels.has("bottom") && html`<div class="gl-panel gl-bottom"><${read.Slot} name="bottom" /></div>`}
          </div>
          <div class="gl-over"><${read.Slot} name="over" /></div>
        </div>
      `;
    };

    ctx.effect(() => {
      const style = document.createElement("style");
      style.textContent = STYLE;
      document.head.append(style);
      return () => style.remove();
    });
    ctx.get<SlotFill>("slot.fill").fill({ slot: "root", name: "glass", view: Glass });
  },
};

export default glass;
