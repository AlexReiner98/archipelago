/**
 * The style view: every token as it is drawn now, day and night side by
 * side. Colours as swatches, the marks for each base and verdict, the type
 * scale, the spaces and a glass card (edition 16). It reads the page's tokens (spec/style.md), not
 * the style plugin's data, so it shows whatever style is loaded, or the
 * plain fallback when none is.
 *
 * It is a section of the style plugin's own page in the Plugins view (the
 * slot `docs.page`), not a view in the list: a reference for whoever
 * builds a plugin, out of the way of everyone else (21 Nov 2026).
 */
import { h } from "preact";
import { useEffect, useState } from "preact/hooks";
import htm from "htm";
import type { SlotFill } from "../../spec/slot.ts";
import type { Context, Plugin } from "../../runtime/core.ts";
import { HUES, MARK_SHAPES, markGlyph, onStyle, read, SIDES, sheet, VERDICTS, verdictGlyph, type Token } from "../../spec/style.ts";

const html: (s: TemplateStringsArray, ...v: unknown[]) => any = (htm as unknown as { bind(f: typeof h): any }).bind(h);

const COLOURS: [string, Token[]][] = [
  ["page", ["bg", "panel", "fg", "dim", "line", "lit", "pick"]],
  ["verdicts", ["held", "failed", "quiet"]],
  ["marks", ["mark-fresh", "mark-moving", "mark-done", "mark-gone"]],
  ["exchange", ["say", "write", "fire"]],
  ["sources", ["owner", "learned", "schema", "harness"]],
  ["plugins", [...HUES]],
  ["controls", ["control", "control-fg", "control-line"]],
];
const TYPE: Token[] = ["text-l", "text", "text-m", "text-s", "text-xs"];
const SPACE: Token[] = ["space-1", "space-2", "space-3", "space-4", "space-5", "radius"];

const STYLE = sheet(`
.sv { display:grid; grid-template-columns:1fr 1fr; height:100%; overflow:auto; }
.sv-half { background:var(--bg); color:var(--fg); padding:var(--space-4) var(--space-5); min-width:0; }
.sv-half + .sv-half { border-left:1px solid var(--line); }
.sv-head { font-weight:var(--bold); padding-bottom:var(--space-3); }
.sv-group { color:var(--dim); font-size:var(--text-s); padding:var(--space-3) 0 var(--space-1); border-bottom:1px solid var(--line); margin-bottom:var(--space-2); }
.sv-row { display:flex; flex-wrap:nowrap; gap:var(--space-5); white-space:nowrap; overflow:hidden; }
.sv-row > span { display:inline-flex; gap:var(--space-2); align-items:baseline; }
.sv-sw { display:inline-block; width:12px; height:12px; border-radius:var(--radius); box-shadow:inset 0 0 0 1px color-mix(in srgb, var(--fg) 20%, transparent); align-self:center; }
.sv-n { color:var(--dim); font-size:var(--text-s); }
.sv-mk { width:1.1em; text-align:center; }
.sv-mk.s-fresh { color:var(--mark-fresh); } .sv-mk.s-moving { color:var(--mark-moving); } .sv-mk.s-done { color:var(--mark-done); } .sv-mk.s-gone { color:var(--mark-gone); }
.sv-mk.v-held { color:var(--held); } .sv-mk.v-failed { color:var(--failed); } .sv-mk.v-quiet, .sv-mk.v-none { color:var(--quiet); }
.sv-gap { display:inline-block; height:10px; background:var(--pick); }
.sv-glass-back { padding:var(--space-5); border-radius:var(--radius-l); background:linear-gradient(135deg, var(--bg), var(--dim) 60%, var(--fg)); }
.sv-glass { background:var(--surface); border:1px solid var(--surface-line); border-radius:var(--radius-l); box-shadow:var(--shadow); backdrop-filter:blur(var(--surface-blur)); -webkit-backdrop-filter:blur(var(--surface-blur)); padding:var(--space-4) var(--space-5); }
.sv-ctl { font:inherit; background:var(--control); color:var(--control-fg); border:1px solid var(--control-line); border-radius:var(--radius); padding:0 var(--space-3); }
`);

const styleView: Plugin = {
  id: "style-view",
  about: "The style plugin's page shows every colour, type size and mark, day and night.",
  inject: ["slot.fill"],
  apply(ctx: Context) {
    const Half = ({ scheme }: { scheme: "light" | "dark" }) => html`
      <div class="sv-half" data-scheme=${scheme}>
        <div class="sv-head">${scheme === "light" ? "Day" : "Night"}</div>
        ${COLOURS.map(
          ([group, names]) => html`
            <div class="sv-group">${group}</div>
            <div class="sv-row">${names.map((n) => html`<span title=${`--${n}`}><span class="sv-sw" style=${`background:var(--${n})`}></span><span class="sv-n">${n}</span></span>`)}</div>
          `,
        )}
        <div class="sv-group">marks: fresh, moving, done, gone</div>
        ${MARK_SHAPES.map(
          (s) => html`<div class="sv-row"><span>${SIDES.map((side) => html`<span class=${`sv-mk s-${side}`} title=${`--${markGlyph(s, side)}`}>${read(markGlyph(s, side))}</span>`)}</span><span class="sv-n">${s}</span></div>`,
        )}
        <div class="sv-row">${VERDICTS.map((x) => html`<span><span class=${`sv-mk v-${x}`} title=${`--${verdictGlyph(x)}`}>${read(verdictGlyph(x))}</span><span class="sv-n">${x}</span></span>`)}</div>
        <div class="sv-group">type</div>
        ${TYPE.map((n) => html`<div class="sv-row"><span style=${`font-size:var(--${n})`}>An island of items</span><span class="sv-n">${n} · ${read(n)}</span></div>`)}
        <div class="sv-group">space</div>
        <div class="sv-row">${SPACE.map((n) => html`<span><span class="sv-gap" style=${`width:var(--${n})`}></span><span class="sv-n">${n}</span></span>`)}</div>
        <div class="sv-group">controls</div>
        <div class="sv-row"><button class="sv-ctl">inside</button><button class="sv-ctl">around</button></div>
        <div class="sv-group">glass: surface, surface-line, surface-blur, shadow, radius-l</div>
        <div class="sv-glass-back"><div class="sv-glass">A card over a backdrop <span class="sv-n">blur ${read("surface-blur")}</span></div></div>
      </div>
    `;

    const View = () => {
      const [, restyle] = useState(0);
      useEffect(() => onStyle(() => restyle((n) => n + 1)), []);
      return html`<div class="sv"><${Half} scheme="light" /><${Half} scheme="dark" /></div>`;
    };

    ctx.effect(() => {
      const el = document.createElement("style");
      el.textContent = STYLE;
      document.head.append(el);
      return () => el.remove();
    });
    // Not a view of its own: a section of the style plugin's page in the Plugins view (docs' slot `docs.page`).
    const Section = ({ plugin }: { plugin: { id: string } }) =>
      plugin.id === "style" ? html`<section class="dk-sec"><h4>Every token, as drawn now</h4><${View} /></section>` : null;
    ctx.get<SlotFill>("slot.fill").fill({ slot: "docs.page", name: "tokens", view: Section as any });
  },
};

export default styleView;
