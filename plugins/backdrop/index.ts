/**
 * Backdrop: what shows behind the glass frame's panels. A few large soft
 * shapes over the page's background, in the style's colours only, drifting
 * slowly. It fills `glass.backdrop`, which the glass frame declares and
 * draws behind every region; until then the fill waits.
 *
 * Shapes, seed and motion are its config (shapes.ts).
 *
 * Turn it on: page.set { plugin: "backdrop", on: true }
 */
import { h } from "preact";
import htm from "htm";
import type { SlotFill } from "../../spec/slot.ts";
import type { Context, Plugin } from "../../runtime/core.ts";
import { sheet } from "../../spec/style.ts";
import { type BackdropConfig, type Shape, shapes } from "./shapes.ts";

const html: (s: TemplateStringsArray, ...v: unknown[]) => any = (htm as unknown as { bind(f: typeof h): any }).bind(h);

// Views keep no colours of their own: shade is `fg` and light is `panel`,
// each mixed into transparent, so by day the shapes read as soft shadow and
// by night as soft light. Each shape's numbers come in as its own
// properties (`--bd-…`), not tokens.
const STYLE = sheet(`
.bd-layer { position:absolute; inset:0; overflow:hidden; pointer-events:none; contain:strict;
  background:linear-gradient(160deg, var(--bg), color-mix(in srgb, var(--fg) 5%, var(--bg))); }
.bd-shape { position:absolute; left:var(--bd-x); top:var(--bd-y); width:var(--bd-w); height:var(--bd-h);
  border-radius:50%; filter:blur(48px); will-change:transform;
  transform:translate(-50%, -50%) rotate(var(--bd-r));
  background:radial-gradient(closest-side, var(--bd-c), transparent); }
.bd-fg { --bd-c:color-mix(in srgb, var(--fg) calc(var(--bd-s) * 2.2), transparent); }
.bd-panel { --bd-c:color-mix(in srgb, var(--panel) calc(var(--bd-s) * 5), transparent); }
.bd-move .bd-shape { animation:bd-drift var(--bd-t) ease-in-out var(--bd-d) infinite alternate; }
@keyframes bd-drift {
  from { transform:translate(-50%, -50%) rotate(var(--bd-r)); }
  to { transform:translate(calc(-50% + var(--bd-dx)), calc(-50% + var(--bd-dy))) rotate(calc(var(--bd-r) + 20deg)) scale(1.08); }
}
@media (prefers-reduced-motion: reduce) { .bd-move .bd-shape { animation:none; } }
`);

/** A shape's numbers as the properties its rule reads. */
export function shapeStyle(s: Shape): Record<string, string> {
  return {
    "--bd-x": `${s.x}%`,
    "--bd-y": `${s.y}%`,
    "--bd-w": `${s.size}vmax`,
    "--bd-h": `${Math.round(s.size * s.aspect * 100) / 100}vmax`,
    "--bd-r": `${s.rotate}deg`,
    "--bd-s": `${s.strength}%`,
    "--bd-dx": `${s.dx}vmax`,
    "--bd-dy": `${s.dy}vmax`,
    "--bd-t": `${s.duration}s`,
    "--bd-d": `${s.delay}s`,
  };
}

const backdrop: Plugin = {
  id: "backdrop",
  about: "Soft shapes in the style's colours behind the glass frame's panels.",
  inject: ["slot.fill"],
  apply(ctx: Context, config: BackdropConfig = {}) {
    const list = shapes(config);
    const move = config.motion !== false;

    const Backdrop = () =>
      html`<div class=${move ? "bd-layer bd-move" : "bd-layer"} aria-hidden="true">${list.map(
        (s, i) => html`<div key=${i} class=${`bd-shape bd-${s.tone}`} style=${shapeStyle(s)}></div>`,
      )}</div>`;

    ctx.effect(() => {
      const style = document.createElement("style");
      style.textContent = STYLE;
      document.head.append(style);
      return () => style.remove();
    });
    ctx.get<SlotFill>("slot.fill").fill({ slot: "glass.backdrop", name: "backdrop", title: "Backdrop", view: Backdrop });
  },
};

export default backdrop;
