/**
 * Charts for the view Business, drawn in SVG with the style's tokens only,
 * so they follow every theme by day and by night: one series in `pick`, a
 * second in `accent-2`, the grid in `line`, words in `fg` and `dim`, never
 * a colour of their own. A line's last value is the tile above it, so it isn't
 * printed twice. Thin marks (2px lines, bars at most 24px with a
 * 4px rounded end, square at the baseline), a hairline grid, one axis.
 *
 * Every mark answers hover and keyboard focus with its figure, and a click
 * (or Enter) picks it, so the view can list the items behind it. A table
 * of every figure is one click away, so no value lives only in a tooltip.
 */
import { html, useRef, useSize, useState } from "../../sdk/page.ts";
import { compact, ticks } from "./figures.ts";

/** One point or bar: what it is, its value in cents, and the key a pick names. */
export interface Mark {
  key: string;
  label: string;
  value: number;
  /** No figure here (a month with no statement): drawn as nothing, said in words. */
  gap?: boolean;
}
export interface Series {
  name: string;
  /** A token: `pick` or `accent-2`. */
  colour: "pick" | "accent-2";
  marks: Mark[];
}

export const CHART_CSS = `
.bd-chart { position:relative; }
.bd-chart svg { display:block; width:100%; overflow:visible; }
.bd-chart svg:focus-visible { outline:2px solid var(--pick); outline-offset:4px; border-radius:var(--radius); }
.bd-grid { stroke:var(--line); stroke-width:1; shape-rendering:crispEdges; }
.bd-base { stroke:color-mix(in srgb, var(--dim) 45%, var(--line)); stroke-width:1; shape-rendering:crispEdges; }
.bd-tick { fill:var(--dim); font-size:var(--text-xs); font-variant-numeric:tabular-nums; }
.bd-end { fill:var(--fg); font-size:var(--text-s); font-weight:var(--bold); }
.bd-hit { fill:transparent; cursor:pointer; outline:none; }
.bd-cross { stroke:color-mix(in srgb, var(--dim) 60%, transparent); stroke-width:1; shape-rendering:crispEdges; pointer-events:none; }
.bd-bar { transition:opacity .12s; }
.bd-chart.hovering .bd-bar:not(.on) { opacity:.55; }
.bd-bar.picked { stroke:var(--fg); stroke-width:1.5; }
.bd-tip { position:absolute; z-index:2; pointer-events:none; min-width:9rem; max-width:16rem; padding:var(--space-3) var(--space-4); border-radius:var(--radius); background:var(--panel); color:var(--fg); border:1px solid var(--line); box-shadow:0 4px 14px color-mix(in srgb, var(--fg) 14%, transparent), var(--shadow); font-size:var(--text-m); line-height:1.35; }
.bd-tip-head { color:var(--dim); margin-bottom:var(--space-2); }
.bd-tip-row { display:flex; align-items:center; gap:var(--space-3); }
.bd-tip-row b { font-weight:var(--bold); font-variant-numeric:tabular-nums; }
.bd-tip-row span { color:var(--dim); }
.bd-tip-key { width:12px; height:2px; border-radius:1px; flex:none; }
.bd-tip-foot { color:var(--dim); font-size:var(--text-s); margin-top:var(--space-2); }
.bd-legend { display:flex; gap:var(--space-5); flex-wrap:wrap; color:var(--dim); font-size:var(--text-m); margin:0 0 var(--space-3); }
.bd-legend span { display:inline-flex; align-items:center; gap:var(--space-2); }
.bd-legend i { width:10px; height:10px; border-radius:2px; display:inline-block; }
.bd-ranked { display:flex; flex-direction:column; }
.bd-ranked button { display:grid; grid-template-columns:minmax(6rem, 10rem) minmax(0, 1fr) auto; gap:var(--space-4); align-items:center; width:100%; padding:var(--space-2) var(--space-2); margin:0 calc(-1 * var(--space-2)); box-sizing:content-box; background:none; border:0; border-radius:var(--radius-control); font:inherit; color:inherit; cursor:pointer; text-align:left; }
.bd-ranked button:hover { background:color-mix(in srgb, var(--line) 30%, transparent); }
.bd-ranked button:focus-visible { outline:2px solid var(--pick); outline-offset:-2px; }
.bd-rname { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.bd-rbar { display:flex; align-items:center; }
.bd-rbar i { display:block; height:10px; border-radius:0 4px 4px 0; background:var(--pick); min-width:2px; }
.bd-rval { text-align:right; font-variant-numeric:tabular-nums; }
.bd-ranked button[aria-pressed="true"] { background:color-mix(in srgb, var(--pick) 10%, transparent); }
.bd-ranked button[aria-pressed="true"] .bd-rname { font-weight:var(--bold); }
@container (max-width: 24rem) {
  .bd-ranked button { grid-template-columns:minmax(0, 1fr) auto; gap:var(--space-1) var(--space-4); }
  .bd-ranked .bd-rbar { grid-column:1 / -1; grid-row:2; }
}
.bd-table { width:100%; border-collapse:collapse; font-size:var(--text-m); font-variant-numeric:tabular-nums; }
.bd-table th, .bd-table td { text-align:left; padding:var(--space-2) var(--space-3) var(--space-2) 0; border-bottom:1px solid var(--line); }
.bd-table th { color:var(--dim); font-weight:normal; }
.bd-table .n { text-align:right; }
`;

const PAD = { top: 14, right: 8, bottom: 26, left: 46 };

/** A rounded-end bar from the baseline: 4px corners at the data end, square at the baseline. */
function bar(x: number, w: number, y0: number, y1: number): string {
  const up = y1 <= y0;
  const h = Math.abs(y0 - y1);
  const r = Math.min(4, w / 2, h);
  if (h < 0.5) return "";
  return up
    ? `M${x},${y0}V${y1 + r}Q${x},${y1} ${x + r},${y1}H${x + w - r}Q${x + w},${y1} ${x + w},${y1 + r}V${y0}Z`
    : `M${x},${y0}V${y1 - r}Q${x},${y1} ${x + r},${y1}H${x + w - r}Q${x + w},${y1} ${x + w},${y1 - r}V${y0}Z`;
}

interface Tip {
  x: number;
  y: number;
  head: string;
  rows: { colour?: string; value: string; name?: string }[];
  foot?: string;
}
function TipBox({ tip, width }: { tip: Tip; width: number }) {
  const left = Math.max(0, Math.min(tip.x + 12, width - 180));
  return html`<div class="bd-tip" style=${`left:${left}px; top:${Math.max(0, tip.y - 10)}px`} role="tooltip">
    <div class="bd-tip-head">${tip.head}</div>
    ${tip.rows.map((r) => html`<div class="bd-tip-row">${r.colour ? html`<i class="bd-tip-key" style=${`background:var(--${r.colour})`}></i>` : null}<b>${r.value}</b>${r.name ? html`<span>${r.name}</span>` : null}</div>`)}
    ${tip.foot ? html`<div class="bd-tip-foot">${tip.foot}</div>` : null}
  </div>`;
}

/** Names of the series, beside a swatch: always there for two or more. */
export function Legend({ series }: { series: Series[] }) {
  if (series.length < 2) return null;
  return html`<div class="bd-legend">${series.map((s) => html`<span><i style=${`background:var(--${s.colour})`}></i>${s.name}</span>`)}</div>`;
}

/** Axis ticks for these values: zero always in. */
function scaleFor(values: number[]) {
  const max = Math.max(0, ...values);
  const min = Math.min(0, ...values);
  const t = ticks(max, min);
  return { t, lo: t[0]!, hi: t[t.length - 1]! };
}

/** Which month labels to print along the bottom so they never crowd: every k-th. */
const every = (count: number, width: number) => Math.max(1, Math.ceil(count / Math.max(1, Math.floor(width / 64))));

/**
 * A line over months, for a level (cash in the bank, what is owed): 2px,
 * a 10% wash under a single series, the last value labelled at its end. A
 * crosshair finds the nearest month; arrow keys step along it.
 */
export function LineChart({ series, height = 200, picked, onPick, fmt, gapWords = "No figure" }: { series: Series; height?: number; picked?: string; onPick: (m: Mark) => void; fmt: (c: number) => string; gapWords?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [width] = useSize(box);
  const [at, setAt] = useState<number>();
  const marks = series.marks;
  const w = Math.max(width, 120);
  const { t, lo, hi } = scaleFor(marks.filter((m) => !m.gap).map((m) => m.value));
  const iw = w - PAD.left - PAD.right;
  const ih = height - PAD.top - PAD.bottom;
  const x = (k: number) => PAD.left + (marks.length <= 1 ? iw / 2 : (k / (marks.length - 1)) * iw);
  const y = (v: number) => PAD.top + ih - ((v - lo) / (hi - lo || 1)) * ih;
  // The line breaks at a gap, never bridging a month with no figure.
  const runs: Mark[][] = [];
  marks.forEach((m) => (m.gap ? runs.push([]) : (runs[runs.length - 1] ?? runs[runs.push([]) - 1]!).push(m)));
  const idx = new Map(marks.map((m, k) => [m, k]));
  const path = (run: Mark[]) => run.map((m, j) => `${j ? "L" : "M"}${x(idx.get(m)!)},${y(m.value)}`).join("");
  const area = (run: Mark[]) => (run.length > 1 ? `${path(run)}L${x(idx.get(run[run.length - 1]!)!)},${y(Math.max(lo, 0))}L${x(idx.get(run[0]!)!)},${y(Math.max(lo, 0))}Z` : "");
  const last = [...marks].reverse().find((m) => !m.gap);
  const near = (px: number) => Math.max(0, Math.min(marks.length - 1, Math.round(((px - PAD.left) / (iw || 1)) * (marks.length - 1))));
  const move = (e: PointerEvent) => {
    const r = (e.currentTarget as SVGElement).getBoundingClientRect();
    setAt(near(((e.clientX - r.left) / r.width) * w));
  };
  const key = (e: KeyboardEvent) => {
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      e.preventDefault();
      setAt((k) => Math.max(0, Math.min(marks.length - 1, (k ?? marks.length - 1) + (e.key === "ArrowRight" ? 1 : -1))));
    } else if ((e.key === "Enter" || e.key === " ") && at !== undefined && !marks[at]!.gap) {
      e.preventDefault();
      onPick(marks[at]!);
    }
  };
  const hm = at !== undefined ? marks[at] : undefined;
  const step = every(marks.length, iw);
  return html`<div class="bd-chart" ref=${box}>
    ${width
      ? html`<svg viewBox=${`0 0 ${w} ${height}`} height=${height} tabindex="0" role="img" aria-label=${`${series.name}: ${last ? `${fmt(last.value)} in ${last.label}` : "no figures yet"}. Arrow keys step through the months, Enter lists what is behind one.`}
          onPointerMove=${move} onPointerLeave=${() => setAt(undefined)} onBlur=${() => setAt(undefined)} onKeyDown=${key}
          onClick=${() => hm && !hm.gap && onPick(hm)}>
          ${t.map((v) => html`<line class=${v === 0 ? "bd-base" : "bd-grid"} x1=${PAD.left} x2=${w - PAD.right} y1=${y(v)} y2=${y(v)} /><text class="bd-tick" x=${PAD.left - 8} y=${y(v) + 4} text-anchor="end">${compact(v)}</text>`)}
          ${marks.map((m, k) => (k % step === 0 || k === marks.length - 1 ? html`<text class="bd-tick" x=${x(k)} y=${height - 6} text-anchor=${k === 0 && marks.length > 1 ? "start" : k === marks.length - 1 && marks.length > 1 ? "end" : "middle"}>${m.label}</text>` : null))}
          ${runs.map((r) => html`<path d=${area(r)} style="fill:var(--${series.colour}); opacity:.1" /><path d=${path(r)} fill="none" style=${`stroke:var(--${series.colour})`} stroke-width="2" stroke-linejoin="round" stroke-linecap="round" />`)}
          ${runs.filter((r) => r.length === 1).map((r) => html`<circle cx=${x(idx.get(r[0]!)!)} cy=${y(r[0]!.value)} r="3" style=${`fill:var(--${series.colour})`} />`)}
          ${hm ? html`<line class="bd-cross" x1=${x(at!)} x2=${x(at!)} y1=${PAD.top} y2=${PAD.top + ih} />` : null}
          ${marks.map((m, k) => (m.key === picked || (hm === m && !m.gap) ? html`<circle cx=${x(k)} cy=${y(m.value)} r="4.5" style=${`fill:var(--${series.colour}); stroke:var(--panel)`} stroke-width="2" />` : null))}
          ${last && !hm ? html`<circle cx=${x(idx.get(last)!)} cy=${y(last.value)} r="4" style=${`fill:var(--${series.colour}); stroke:var(--panel)`} stroke-width="2" />` : null}
          <rect class="bd-hit" x=${PAD.left - 10} y=${PAD.top} width=${iw + 20} height=${ih} />
        </svg>`
      : html`<div style=${`height:${height}px`}></div>`}
    ${hm ? html`<${TipBox} width=${w} tip=${{ x: x(at!), y: hm.gap ? PAD.top : y(hm.value), head: hm.label, rows: [hm.gap ? { value: gapWords } : { colour: series.colour, value: fmt(hm.value) }], foot: hm.gap ? undefined : "Click to see what is behind it" }} />` : null}
  </div>`;
}

/**
 * Columns over months, one or two series side by side (money in and out):
 * at most 24px each, 2px apart, a 4px rounded top on a square baseline.
 * Each column is its own target, larger than its paint, and lifts on hover.
 */
export function Columns({ series, height = 200, picked, onPick, fmt, gapWords = "No figure" }: { series: Series[]; height?: number; picked?: string; onPick: (m: Mark) => void; fmt: (c: number) => string; gapWords?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [width] = useSize(box);
  const [hover, setHover] = useState<{ k: number; s: number }>();
  const w = Math.max(width, 120);
  const n = series[0]?.marks.length ?? 0;
  const { t, lo, hi } = scaleFor(series.flatMap((s) => s.marks.map((m) => m.value)));
  const iw = w - PAD.left - PAD.right;
  const ih = height - PAD.top - PAD.bottom;
  const band = iw / Math.max(n, 1);
  const bw = Math.max(3, Math.min(24, (band * 0.7 - 2 * (series.length - 1)) / series.length));
  const group = bw * series.length + 2 * (series.length - 1);
  const xOf = (k: number, s: number) => PAD.left + k * band + (band - group) / 2 + s * (bw + 2);
  const y = (v: number) => PAD.top + ih - ((v - lo) / (hi - lo || 1)) * ih;
  const step = every(n, iw);
  const hm = hover ? series[hover.s]!.marks[hover.k]! : undefined;
  return html`<div class=${`bd-chart${hover ? " hovering" : ""}`} ref=${box}>
    <${Legend} series=${series} />
    ${width
      ? html`<svg viewBox=${`0 0 ${w} ${height}`} height=${height} role="group" aria-label=${series.map((s) => s.name).join(" and ")}>
          ${t.map((v) => html`<line class=${v === 0 ? "bd-base" : "bd-grid"} x1=${PAD.left} x2=${w - PAD.right} y1=${y(v)} y2=${y(v)} /><text class="bd-tick" x=${PAD.left - 8} y=${y(v) + 4} text-anchor="end">${compact(v)}</text>`)}
          ${(series[0]?.marks ?? []).map((m, k) => (k % step === 0 || k === n - 1 ? html`<text class="bd-tick" x=${PAD.left + k * band + band / 2} y=${height - 6} text-anchor="middle">${m.label}</text>` : null))}
          ${(series[0]?.marks ?? []).map((m, k) => (m.gap ? html`<line class="bd-base" x1=${PAD.left + k * band + band / 2 - 6} x2=${PAD.left + k * band + band / 2 + 6} y1=${y(0)} y2=${y(0)} style="stroke-width:2" />` : null))}
          ${series.map((s, si) =>
            s.marks.map((m, k) => {
              const on = hover?.k === k && hover?.s === si;
              return html`<g key=${m.key}>
                ${m.gap ? null : html`<path class=${`bd-bar${on ? " on" : ""}${m.key === picked ? " picked" : ""}`} d=${bar(xOf(k, si), bw, y(0), y(m.value))} style=${`fill:var(--${s.colour})`} />`}
                <rect class="bd-hit" x=${xOf(k, si) - 1} y=${PAD.top} width=${bw + 2} height=${ih} tabindex="0" role="button"
                  aria-label=${`${s.name}, ${m.label}: ${m.gap ? gapWords : fmt(m.value)}`}
                  onPointerEnter=${() => setHover({ k, s: si })} onPointerLeave=${() => setHover(undefined)}
                  onFocus=${() => setHover({ k, s: si })} onBlur=${() => setHover(undefined)}
                  onClick=${() => !m.gap && onPick(m)} onKeyDown=${(e: KeyboardEvent) => (e.key === "Enter" || e.key === " ") && !m.gap && (e.preventDefault(), onPick(m))} />
              </g>`;
            }),
          )}
        </svg>`
      : html`<div style=${`height:${height}px`}></div>`}
    ${hm && hover ? html`<${TipBox} width=${w} tip=${{ x: xOf(hover.k, hover.s) + bw, y: y(Math.max(hm.value, 0)), head: hm.label, rows: hm.gap ? [{ value: gapWords }] : series.map((s) => ({ colour: s.colour, value: fmt(s.marks[hover.k]!.value), name: s.name })), foot: hm.gap ? undefined : "Click to see what is behind it" }} />` : null}
  </div>`;
}

/**
 * Bars ranked largest first, one hue, the name on the left and the figure
 * on the right: for comparing parts (kinds of cost, vendors). Each row is a
 * button; its name, bar and figure are all the target.
 */
export function Ranked({ marks, picked, onPick, fmt }: { marks: Mark[]; picked?: string; onPick: (m: Mark) => void; fmt: (c: number) => string }) {
  const max = Math.max(1, ...marks.map((m) => m.value));
  return html`<div class="bd-ranked">
    ${marks.map(
      (m) => html`<button key=${m.key} aria-pressed=${m.key === picked} title=${`${m.label}: ${fmt(m.value)}. Click to see what is behind it.`} onClick=${() => onPick(m)}>
        <span class="bd-rname">${m.label}</span>
        <span class="bd-rbar"><i style=${`width:${(Math.max(m.value, 0) / max) * 100}%`}></i></span>
        <span class="bd-rval">${fmt(m.value)}</span>
      </button>`,
    )}
  </div>`;
}

/** Every figure of a chart as a table: the same values, without hovering. */
export function Table({ series, fmt, gapWords = "No figure" }: { series: Series[]; fmt: (c: number) => string; gapWords?: string }) {
  const rows = series[0]?.marks ?? [];
  return html`<table class="bd-table">
    <thead><tr><th></th>${series.map((s) => html`<th class="n">${s.name}</th>`)}</tr></thead>
    <tbody>${rows.map((m, k) => html`<tr><td>${m.label}</td>${series.map((s) => html`<td class="n">${s.marks[k]!.gap ? gapWords : fmt(s.marks[k]!.value)}</td>`)}</tr>`)}</tbody>
  </table>`;
}
