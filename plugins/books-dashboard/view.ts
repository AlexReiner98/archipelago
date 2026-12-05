/**
 * Page side of the books dashboard: the view Business, in center. Two tabs:
 *
 * - Figures: how the company is doing, from its books. The headline
 *   figures (cash in the bank, costs, owed to the owner, tax to claim
 *   back), then the charts: cash at each month's end, money in and out of
 *   the bank, costs by month, by kind and by vendor, and what is owed to the
 *   owner. A range above them scopes all of them. Hover or focus gives a
 *   figure; a click lists the items behind it, and the conversations about
 *   it, with a question or a reply one field away.
 * - Conversations: every question asked about a figure, open ones first,
 *   each opening to its replies.
 *
 * Built from sdk/ui.ts by guide/ui.md; the charts from chart.ts, the
 * figures from figures.ts. Reads in bounded pages, hears changes live with
 * graph.watch (so a reply from an advisor shows at once), and writes only
 * through the books-dashboard actions.
 */
import type { Id, Json } from "../../spec/common.ts";
import type { GraphRead, GraphWatch, Item } from "../../spec/graph.ts";
import { LIMIT_MAX } from "../../spec/graph.ts";
import { KEYS, type HereSet } from "../../spec/here.ts";
import type { SlotFill } from "../../spec/slot.ts";
import { addUi, Button, Field, Filter, Foot, Notice, Page, Row, Status, Tabs } from "../../sdk/ui.ts";
import { addStyle, html, person, useEffect, useMemo, useRef, useState } from "../../sdk/page.ts";
import type { Context, Plugin } from "../../runtime/core.ts";
import { CHART_CSS, Columns, LineChart, Ranked, Table, type Mark, type Series } from "./chart.ts";
import { cash, costOf, settingsOf, costsByMonth, dollars, inOut, missing, monthWords, nameOf, owed, RANGES, ranked, spanOf, T, TALK, NOTE, totals, type Books, type Figure, type Range } from "./figures.ts";

const STYLE = `
.bd h2 { font-size:calc(var(--text-l) + 6px); letter-spacing:-0.015em; font-weight:var(--bold); margin:var(--space-3) 0 var(--space-2); }
.bd h3 { font-size:var(--text); font-weight:var(--bold); margin:0; }
.bd-lead { color:var(--dim); margin:0 0 var(--space-5); max-width:65ch; line-height:var(--leading); }
.bd-top { display:flex; gap:var(--space-5); align-items:center; flex-wrap:wrap; justify-content:space-between; }
.bd-top .ui-filter { margin:0; }
.bd-tiles { display:grid; grid-template-columns:minmax(0, 1.4fr) repeat(3, minmax(0, 1fr)); gap:var(--space-4); margin:var(--space-5) 0; }
.bd-tile { display:flex; flex-direction:column; justify-content:flex-start; text-align:left; font:inherit; color:var(--fg); background:var(--panel); border:1px solid var(--line); border-radius:calc(var(--radius) + 4px); padding:var(--space-4) var(--space-5); cursor:pointer; box-shadow:var(--shadow); backdrop-filter:var(--glass); -webkit-backdrop-filter:var(--glass); }
.bd-tile:hover { border-color:color-mix(in srgb, var(--pick) 45%, var(--line)); }
.bd-tile:focus-visible { outline:2px solid var(--pick); outline-offset:2px; }
.bd-tile[aria-pressed="true"] { border-color:var(--pick); }
.bd-tile span { display:block; color:var(--dim); font-size:var(--text-m); }
.bd-tile b { display:block; font-size:calc(var(--text-l) + 4px); font-weight:var(--bold); margin-top:var(--space-2); letter-spacing:-0.01em; }
.bd-tile.hero b { font-size:48px; line-height:1.05; letter-spacing:-0.02em; }
.bd-tile small { display:block; color:var(--dim); font-size:var(--text-s); margin-top:var(--space-2); }
.bd-cards { display:grid; grid-template-columns:repeat(2, minmax(0, 1fr)); gap:var(--space-4); }
.bd-card { background:var(--panel); border:1px solid var(--line); border-radius:calc(var(--radius) + 4px); padding:var(--space-4) var(--space-5) var(--space-5); box-shadow:var(--shadow); backdrop-filter:var(--glass); -webkit-backdrop-filter:var(--glass); container-type:inline-size; min-width:0; }
.bd-card-head { display:flex; gap:var(--space-3); align-items:baseline; flex-wrap:wrap; margin-bottom:var(--space-1); }
.bd-card-head .ui-btn.link { margin-left:auto; font-size:var(--text-m); }
.bd-card-sub { color:var(--dim); font-size:var(--text-m); margin:0 0 var(--space-4); }
.bd-talks { font-size:var(--text-s); }
.bd-detail { grid-column:1 / -1; background:var(--panel); border:1px solid var(--pick); border-radius:calc(var(--radius) + 4px); padding:var(--space-4) var(--space-5) var(--space-5); box-shadow:var(--shadow); }
.bd-detail-head { display:flex; gap:var(--space-4); align-items:baseline; flex-wrap:wrap; }
.bd-detail-head b { font-size:var(--text-l); }
.bd-detail-head .ui-btn.link { margin-left:auto; }
.bd-cols { display:grid; grid-template-columns:minmax(0, 1.1fr) minmax(0, 1fr); gap:var(--space-5); margin-top:var(--space-4); }
.bd-items { width:100%; border-collapse:collapse; font-size:var(--text-m); font-variant-numeric:tabular-nums; }
.bd-items td { padding:var(--space-2) var(--space-3) var(--space-2) 0; border-bottom:1px solid var(--line); vertical-align:baseline; }
.bd-items td.n { text-align:right; white-space:nowrap; }
.bd-items td.d { color:var(--dim); white-space:nowrap; width:4.5rem; }
.bd-items td.t { max-width:16rem; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.bd-items td.s { color:var(--dim); white-space:nowrap; font-size:var(--text-s); }
.bd-items tr { cursor:pointer; }
.bd-items tr:hover td { background:color-mix(in srgb, var(--line) 30%, transparent); }
.bd-more { color:var(--dim); font-size:var(--text-m); margin-top:var(--space-2); }
.bd-sec { color:var(--dim); font-size:var(--text-m); margin:0 0 var(--space-3); }
.bd-thread { border-bottom:1px solid var(--line); padding:var(--space-3) 0 var(--space-4); }
.bd-thread:last-of-type { border-bottom:0; }
.bd-q { font-weight:var(--bold); }
.bd-meta { color:var(--dim); font-size:var(--text-s); margin-top:var(--space-1); }
.bd-note { margin:var(--space-3) 0 0 var(--space-4); padding-left:var(--space-4); border-left:2px solid var(--line); }
.bd-note p { margin:var(--space-1) 0 0; white-space:pre-wrap; line-height:var(--leading); }
.bd-said { margin-top:var(--space-3); }
.bd textarea { font:inherit; width:100%; box-sizing:border-box; min-height:4.5rem; resize:vertical; background:var(--bg); color:var(--control-fg); border:1px solid var(--control-line); border-radius:var(--radius-control); padding:var(--space-3); }
.bd textarea::placeholder { color:var(--dim); opacity:1; }
.bd-ask { margin-top:var(--space-4); }
.bd-ask .ui-actions { margin-top:var(--space-3); }
.bd-empty { color:var(--dim); padding:var(--space-5) 0; }
.bd-page-wide { }
@container (max-width: 56rem) {
  .bd-tiles { grid-template-columns:repeat(3, minmax(0, 1fr)); gap:var(--space-3); }
  .bd-tile { padding:var(--space-4); }
  .bd-tile b { font-size:var(--text-l); }
  .bd-tile.hero { grid-column:1 / -1; }
  .bd-cards { grid-template-columns:minmax(0, 1fr); }
  .bd-cols { grid-template-columns:minmax(0, 1fr); }
}
@container (max-width: 30rem) {
  .bd-tiles { grid-template-columns:minmax(0, 1fr); }
}
`;

const s = (v: Json | undefined) => (typeof v === "string" ? v : "");
const n = (v: Json | undefined) => (typeof v === "number" ? v : 0);
const plural = (k: number, one: string, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;
/** Who said it, as a person reads it: `person:pat@example.org` → pat@example.org. */
const whoWords = (by: string) => by.replace(/^(person|agent):/, "") || "someone";
const dayWords = (d: string) => (d ? new Date(`${d}T12:00`).toLocaleDateString("en-CA", { month: "short", day: "numeric", year: "numeric" }) : "");

/** The charts, in order: each its key prefix (a figure's key starts with it), its title and one line. */
type ChartId = "cash" | "inout" | "cost" | "kind" | "vendor" | "owed" | "total";
const PREFIXES: Record<ChartId, string[]> = { cash: ["cash"], inout: ["in", "out"], cost: ["cost"], kind: ["kind"], vendor: ["vendor"], owed: ["owed"], total: ["total"] };
const chartOf = (key: string): ChartId => (Object.entries(PREFIXES).find(([, ps]) => ps.includes(key.split(":")[0]!))?.[0] as ChartId) ?? "total";

interface Data extends Books {
  talks: Item[];
  notes: Item[];
}

/** Every item of a type, a bounded page at a time. */
async function every(graph: GraphRead, type: string): Promise<Item[]> {
  const out: Item[] = [];
  let after: string | undefined;
  do {
    const page = await graph.of(type, { limit: LIMIT_MAX, ...(after ? { after } : {}) });
    out.push(...page.items);
    after = page.next;
  } while (after && out.length < 50_000);
  return out;
}

/** What a picked figure says, in a line: "$4,210.00 · money out · March 2026". */
const shownOf = (chart: ChartId, f: { label: string; value: number }, series?: string) => {
  const what: Record<ChartId, string> = { cash: "cash in the bank", inout: (series ?? "").toLowerCase(), cost: "costs", kind: "costs", vendor: "paid", owed: "owed to you", total: f.label.toLowerCase() };
  const v = chart === "total" && f.label === "Charges to answer" ? plural(f.value, "charge") : dollars(f.value);
  return chart === "total" ? `${v} · ${what.total}` : `${v} · ${what[chart]} · ${f.label}`;
};

const dashboardView: Plugin = {
  id: "books-dashboard-view",
  about: "See how the business is doing, in charts from its books, and talk about any figure.",
  category: "apps",
  inject: ["graph.read", "graph.watch", "action.invoke", "slot.fill", "here.set"],
  apply(ctx: Context) {
    const graph = ctx.get<GraphRead>("graph.read");
    const watch = ctx.get<GraphWatch>("graph.watch");
    const here = ctx.get<HereSet>("here.set");
    const me = person(ctx);

    const load = async (): Promise<Data> => {
      const [settings, statements, charges, entries, talks, notes] = await Promise.all([graph.of(T.settings, { limit: 1 }).then((p) => p.items[0]), every(graph, T.statement), every(graph, T.charge), every(graph, T.entry), every(graph, TALK), every(graph, NOTE)]);
      notes.sort((a, z) => s(a.fields.as_of).localeCompare(s(z.fields.as_of)) || a.id.localeCompare(z.id));
      return { settings, statements, charges, entries, talks, notes };
    };
    const show = (id: Id) => (here.set(KEYS.item, id), here.set(KEYS.view, "field/field"));
    const toBooks = () => here.set(KEYS.view, "books-view/books");

    /** A figure picked: which chart, which mark, and the items behind it. */
    interface Picked {
      chart: ChartId;
      figure: Figure;
      series?: string;
    }
    type Said = { text: string; bad?: boolean; change?: string };
    type Act = (action: string, input: Record<string, Json>, reason: string, done: string) => Promise<boolean>;

    const View = () => {
      const [data, setData] = useState<Data>();
      const [tab, setTab] = useState<"figures" | "talk">("figures");
      const [range, setRange] = useState<Range>("year");
      const [picked, setPicked] = useState<Picked>();
      const [tables, setTables] = useState<Set<ChartId>>(new Set());
      const [said, setSaid] = useState<Said>();
      useEffect(() => {
        let live = true;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const again = () => void load().then((d) => live && setData(d));
        again();
        const stop = watch.watch({ types: [...Object.values(T), TALK, NOTE] }, () => {
          clearTimeout(timer);
          timer = setTimeout(again, 150);
        });
        return () => {
          live = false;
          clearTimeout(timer);
          (stop as () => void)();
        };
      }, []);
      const act: Act = async (action, input, reason, done) => {
        const r = await me.act(action, input, { reason, basis: "the Business view" });
        if (!r.ok) {
          setSaid({ text: r.refused.message, bad: true });
          return false;
        }
        setSaid({ text: done, ...(r.change ? { change: r.change } : {}) });
        return true;
      };
      const undo = async () => {
        if (!said?.change) return;
        const r = await me.undo(said.change, { reason: "took back the last change in the Business view", basis: "clicked Undo in the Business view" });
        setSaid(r.ok ? { text: "Taken back." } : { text: r.refused.message, bad: true });
      };

      if (!data) return html`<${Page}><div class="bd">Reading the books…</div></${Page}>`;
      const open = data.talks.filter((t) => t.fields.status === "open");
      const foot = said
        ? html`<${Foot}><span class=${said.bad ? "ui-why bad" : "said"}>${said.text}</span>${said.change ? html`<${Button} link onClick=${undo}>Undo</${Button}>` : null}</${Foot}>`
        : null;
      return html`<${Page}><div class="bd">
        <${Tabs} items=${[["figures", "Figures"], ["talk", open.length ? `Conversations (${open.length} open)` : "Conversations"]]} value=${tab} onPick=${(k: "figures" | "talk") => (setTab(k), setSaid(undefined))} />
        ${tab === "figures"
          ? html`<${Figures} data=${data} range=${range} setRange=${(r: Range) => (setRange(r), setPicked(undefined))} picked=${picked} setPicked=${setPicked} tables=${tables} setTables=${setTables} act=${act} />`
          : html`<${Conversations} data=${data} act=${act} onFigure=${(key: string) => {
              setTab("figures");
              setRange("all");
              setPicked(pickOf(data, "all", key));
            }} />`}
        ${foot}
      </div></${Page}>`;
    };

    /** Every figure of a range by its key, so a conversation can open its figure again. */
    const pickOf = (data: Data, range: Range, key: string): Picked | undefined => {
      const w = spanOf(data, range);
      if (!w) return undefined;
      const t = totals(data, w);
      const all: [ChartId, Figure, string?][] = [
        ...cash(data, w).map((f) => ["cash", f] as [ChartId, Figure]),
        ...inOut(data, w).flatMap((m) => [["inout", m.in, "Money in"], ["inout", m.out, "Money out"]] as [ChartId, Figure, string][]),
        ...costsByMonth(data, w).map((f) => ["cost", f] as [ChartId, Figure]),
        ...ranked(data, w, "kind").map((f) => ["kind", f] as [ChartId, Figure]),
        ...ranked(data, w, "vendor").map((f) => ["vendor", f] as [ChartId, Figure]),
        ...owed(data, w).map((f) => ["owed", f] as [ChartId, Figure]),
        ...[t.cash, t.costs, t.owed, t.taxBack, t.toAnswer].filter((f): f is Figure => !!f).map((f) => ["total", f] as [ChartId, Figure]),
      ];
      const hit = all.find(([, f]) => f.key === key);
      return hit ? { chart: hit[0], figure: hit[1], ...(hit[2] ? { series: hit[2] } : {}) } : undefined;
    };

    const Figures = ({ data, range, setRange, picked, setPicked, tables, setTables, act }: { data: Data; range: Range; setRange: (r: Range) => void; picked?: Picked; setPicked: (p?: Picked) => void; tables: Set<ChartId>; setTables: (t: Set<ChartId>) => void; act: Act }) => {
      const w = spanOf(data, range);
      const figs = useMemo(() => {
        if (!w) return undefined;
        return { totals: totals(data, w), cash: cash(data, w), inOut: inOut(data, w), cost: costsByMonth(data, w), kind: ranked(data, w, "kind"), vendor: ranked(data, w, "vendor"), owed: owed(data, w), missing: missing(data) };
      }, [data, range]);
      const lead = html`<h2>Business</h2>`;
      if (!w || !figs)
        return html`${lead}<p class="bd-lead">Nothing in the books yet. Import a bank or card statement in Books, and the charts fill in from it.</p>
          <div class="ui-actions"><${Button} primary onClick=${toBooks}>Open Books</${Button}></div>`;
      const t = figs.totals;
      const months = range === "all" || w.from !== w.to ? `${monthWords(w.from)} to ${monthWords(w.to)}` : monthWords(w.to);
      const pick = (chart: ChartId, series?: string) => (m: Mark | Figure) => {
        const f = "ids" in m ? m : findFig(chart, m.key);
        if (!f) return;
        setPicked(picked?.figure.key === f.key ? undefined : { chart, figure: f, ...(series ? { series } : {}) });
      };
      const findFig = (chart: ChartId, key: string): Figure | undefined => {
        const lists: Record<ChartId, Figure[]> = { cash: figs.cash, inout: figs.inOut.flatMap((m) => [m.in, m.out]), cost: figs.cost, kind: figs.kind, vendor: figs.vendor, owed: figs.owed, total: [] };
        return lists[chart].find((f) => f.key === key);
      };
      const talksOn = (chart: ChartId) => data.talks.filter((x) => x.fields.status === "open" && chartOf(s(x.fields.figure)) === chart);
      const toggle = (c: ChartId) => {
        const next = new Set(tables);
        next.has(c) ? next.delete(c) : next.add(c);
        setTables(next);
      };
      const key = picked?.figure.key;
      const asMarks = (fs: (Figure & { gap?: boolean; month?: string })[]): Mark[] => fs.map((f) => ({ key: f.key, label: f.month ? monthWords(f.month, true) : f.label, value: f.value, ...(f.gap ? { gap: true } : {}) }));
      const fmt = (c: number) => dollars(c);

      const card = (id: ChartId, title: string, sub: string, body: unknown, series: Series[]) => {
        const on = talksOn(id);
        return html`<section class="bd-card" key=${id}>
          <div class="bd-card-head"><h3>${title}</h3>${on.length ? html`<span class="bd-talks"><${Status} tone="todo">${plural(on.length, "open conversation")}</${Status}></span>` : null}
            <${Button} link onClick=${() => toggle(id)}>${tables.has(id) ? "Show the chart" : "Show as a table"}</${Button}></div>
          <p class="bd-card-sub">${sub}</p>
          ${tables.has(id) ? html`<${Table} series=${series} fmt=${fmt} gapWords="No statement" />` : body}
        </section>`;
      };
      const cashS: Series = { name: "Cash in the bank", colour: "pick", marks: asMarks(figs.cash) };
      const inS: Series = { name: "Money in", colour: "pick", marks: asMarks(figs.inOut.map((m) => ({ ...m.in, month: m.month, gap: m.gap }))) };
      const outS: Series = { name: "Money out", colour: "accent-2", marks: asMarks(figs.inOut.map((m) => ({ ...m.out, month: m.month, gap: m.gap }))) };
      const costS: Series = { name: "Costs", colour: "pick", marks: asMarks(figs.cost) };
      const kindS: Series = { name: "Costs", colour: "pick", marks: asMarks(figs.kind) };
      const vendorS: Series = { name: "Paid", colour: "pick", marks: asMarks(figs.vendor) };
      const owedS: Series = { name: "Owed to you", colour: "pick", marks: asMarks(figs.owed) };
      const noCosts = html`<p class="bd-empty">No costs in the books for these months yet.</p>`;
      const rows: [ChartId, unknown][][] = [
        [
          ["cash", card("cash", "Cash in the bank", "At the end of each month, from the bank statements.", figs.cash.some((f) => !f.gap) ? html`<${LineChart} series=${cashS} picked=${key} onPick=${pick("cash")} fmt=${fmt} gapWords="No statement for this month" />` : html`<p class="bd-empty">No bank statement for these months yet.</p>`, [cashS])],
          ["inout", card("inout", "Money in and out of the bank", "Everything paid into and out of the company's bank account.", html`<${Columns} series=${[inS, outS]} picked=${key} onPick=${(m: Mark) => pick("inout", m.key.startsWith("in:") ? "Money in" : "Money out")(m)} fmt=${fmt} gapWords="No statement for this month" />`, [inS, outS])],
        ],
        [
          ["cost", card("cost", "Costs each month", "The company's share of each charge in the books, less the tax it gets back.", t.costs.value ? html`<${Columns} series=${[costS]} picked=${key} onPick=${pick("cost")} fmt=${fmt} />` : noCosts, [costS])],
          ["kind", card("kind", "Costs by kind", "What the money went on, largest first.", figs.kind.length ? html`<${Ranked} marks=${kindS.marks} picked=${key} onPick=${pick("kind")} fmt=${fmt} />` : noCosts, [kindS])],
        ],
        [
          ["vendor", card("vendor", "Biggest vendors", "Who the company paid most.", figs.vendor.length ? html`<${Ranked} marks=${vendorS.marks} picked=${key} onPick=${pick("vendor")} fmt=${fmt} />` : noCosts, [vendorS])],
          ["owed", card("owed", "Owed to you", "What the company owes you for business charges on your own card.", data.entries.length ? html`<${LineChart} series=${owedS} picked=${key} onPick=${pick("owed")} fmt=${fmt} />` : html`<p class="bd-empty">Nothing owed to you yet.</p>`, [owedS])],
        ],
      ];
      const tile = (f: Figure | undefined, title: string, note: unknown, hero = false) =>
        html`<button class=${`bd-tile${hero ? " hero" : ""}`} aria-pressed=${!!f && key === f.key} disabled=${!f} onClick=${() => f && pick("total")(f)}>
          <span>${title}</span><b>${f ? dollars(f.value, hero) : "No statement yet"}</b><small>${note}</small>
        </button>`;
      const lastCash = figs.cash.filter((f) => !f.gap).pop();
      return html`
        ${lead}
        <p class="bd-lead">How the company is doing, from its books: ${months}. Hover a figure to read it, and click it to see what is behind it and talk about it.</p>
        ${t.toAnswer.value ? html`<${Notice}>${plural(t.toAnswer.value, "charge")} in these months still ${t.toAnswer.value === 1 ? "needs" : "need"} an answer in Books, so these figures may change. <${Button} link onClick=${toBooks}>Answer them</${Button}></${Notice}>` : null}
        ${figs.missing.length ? html`<${Notice}>No statement yet for ${figs.missing.slice(0, 3).map((g) => `${g.account} in ${monthWords(g.month)}`).join(", ")}${figs.missing.length > 3 ? `, and ${figs.missing.length - 3} more months` : ""}. ${figs.missing.length === 1 ? "That month looks smaller than it was." : "Those months look smaller than they were."}</${Notice}>` : null}
        <div class="bd-top"><${Filter} label="Which months" items=${RANGES} value=${range} onPick=${setRange} /></div>
        <div class="bd-tiles">
          ${tile(t.cash, "Cash in the bank", lastCash ? `At the end of ${monthWords(lastCash.month)}` : "From the bank statements", true)}
          ${tile(t.costs, "Costs", "The company's share, less tax back")}
          ${tile(t.owed, "Owed to you", "For charges on your own card")}
          ${tile(t.taxBack, "Tax to claim back", "HST in the costs")}
        </div>
        ${picked?.chart === "total" ? html`<${Detail} data=${data} picked=${picked} close=${() => setPicked(undefined)} act=${act} />` : null}
        <div class="bd-cards">
          ${rows.map((pair) => html`${pair.map(([, c]) => c)}${pair.some(([id]) => id === picked?.chart) ? html`<${Detail} data=${data} picked=${picked!} close=${() => setPicked(undefined)} act=${act} />` : null}`)}
        </div>`;
    };

    /** A picked figure: the items behind it, largest first, and the conversations about it. */
    const Detail = ({ data, picked, close, act }: { data: Data; picked: Picked; close: () => void; act: Act }) => {
      const [ask, setAsk] = useState("");
      const f = picked.figure;
      const byId = useMemo(() => new Map([...data.charges, ...data.statements, ...data.entries].map((i) => [i.id, i])), [data]);
      const items = f.ids.map((id) => byId.get(id)).filter((i): i is Item => !!i).sort((a, z) => Math.abs(n(z.fields.amount)) - Math.abs(n(a.fields.amount)));
      const talks = data.talks.filter((x) => s(x.fields.figure) === f.key).sort((a, z) => (a.fields.status === "open" ? 0 : 1) - (z.fields.status === "open" ? 0 : 1));
      const shown = shownOf(picked.chart, f, picked.series);
      const st = settingsOf(data.settings);
      const costly = ["cost", "kind", "vendor"].includes(picked.chart) || f.key === "total:costs";
      const head = picked.chart === "total" ? f.label : `${picked.series ?? CHART_NAMES[picked.chart]} · ${f.label}`;
      const send = async () => {
        if (await act("books-dashboard.ask", { figure: f.key, shown, ask: ask.trim(), about: f.ids.slice(0, 50) }, `asked about ${shown} in the Business view`, "Asked. Everyone who opens this map sees it now, and can reply.")) setAsk("");
      };
      const words = (i: Item) => {
        if (i.type === T.statement) return [dayWords(s(i.fields.period_to)), `${s(i.fields.account) || "Statement"} statement`, dollars(n((i.fields.stated as Record<string, Json> | undefined)?.closing)), "closing balance"];
        if (i.type === T.entry) return [dayWords(s(i.fields.as_of)), nameOf(s(i.fields.vendor) || s(i.fields.title)), dollars(n(i.fields.amount)), i.fields.kind === "reversal" ? "taken back" : s(i.fields.what_for)];
        const stand = i.fields.review === "confirmed" ? "In the books" : i.fields.review === "none" ? "" : "Needs an answer";
        const name = nameOf(s(i.fields.vendor) || s(i.fields.description));
        // On a chart of costs, the company's share less the tax back, as the figure adds it up; the charge's whole amount on hover.
        if (costly) return [dayWords(s(i.fields.as_of)), name, dollars(costOf(i, st)), i.fields.business === "part" ? `${n(i.fields.business_pct)}% of ${dollars(n(i.fields.amount))}` : stand];
        return [dayWords(s(i.fields.as_of)), name, dollars(Math.abs(n(i.fields.amount))), stand];
      };
      const SHOW = 12;
      const box = useRef<HTMLElement>(null);
      useEffect(() => box.current?.scrollIntoView({ block: "nearest", behavior: "smooth" }), [f.key]);
      return html`<section class="bd-detail" ref=${box} aria-label=${`What is behind ${head}`}>
        <div class="bd-detail-head"><b>${head}</b><span>${f.label === "Charges to answer" ? plural(f.value, "charge") : dollars(f.value)}</span><${Button} link onClick=${close}>Close</${Button}></div>
        <div class="bd-cols">
          <div>
            <p class="bd-sec">${items.length ? `Behind it: ${plural(items.length, items[0]!.type === T.statement ? "statement" : items[0]!.type === T.entry ? "amount owed to you" : "charge", items[0]!.type === T.entry ? "amounts owed to you" : undefined)}, largest first. Click one to see it on the map.` : "Nothing behind this figure."}</p>
            ${items.length
              ? html`<table class="bd-items"><tbody>${items.slice(0, SHOW).map((i) => {
                  const [d, t, v, st] = words(i);
                  return html`<tr key=${i.id} onClick=${() => show(i.id)} title="See it on the map"><td class="d">${d}</td><td class="t">${t}</td><td class="n">${v}</td><td class="s">${st}</td></tr>`;
                })}</tbody></table>${items.length > SHOW ? html`<div class="bd-more">And ${plural(items.length - SHOW, "more")}, smaller.</div>` : null}`
              : null}
          </div>
          <div>
            <p class="bd-sec">${talks.length ? `Conversations about this figure` : "No one has asked about this figure yet."}</p>
            ${talks.map((t) => html`<${Thread} key=${t.id} talk=${t} data=${data} act=${act} />`)}
            <div class="bd-ask">
              <textarea aria-label="Ask about this figure" placeholder="Ask about this figure, such as “Why is this higher than last month?”" value=${ask} onInput=${(e: Event) => setAsk((e.target as HTMLTextAreaElement).value)}></textarea>
              <div class="ui-actions"><${Button} primary disabled=${!ask.trim()} onClick=${send}>Ask</${Button}>${ask.trim() ? null : html`<span class="ui-why">Write a question first.</span>`}</div>
            </div>
          </div>
        </div>
      </section>`;
    };
    const CHART_NAMES: Record<ChartId, string> = { cash: "Cash in the bank", inout: "Money in and out", cost: "Costs", kind: "Costs", vendor: "Paid", owed: "Owed to you", total: "" };

    /** One conversation: the question, its replies, a reply box, and settling it. */
    const Thread = ({ talk, data, act, onFigure, inRow }: { talk: Item; data: Data; act: Act; onFigure?: (key: string) => void; inRow?: boolean }) => {
      const [reply, setReply] = useState("");
      const [settling, setSettling] = useState(false);
      const notes = data.notes.filter((x) => s(x.fields.talk) === talk.id);
      const settled = talk.fields.status !== "open";
      const asked = s(talk.fields.asked) || s(talk.fields.title);
      const send = async () => {
        if (settling) {
          if (await act("books-dashboard.settle", { talk: talk.id, outcome: reply.trim() }, `settled a conversation in the Business view`, "Settled. A reply later opens it again.")) (setReply(""), setSettling(false));
        } else if (await act("books-dashboard.reply", { talk: talk.id, say: reply.trim() }, `replied about ${s(talk.fields.shown)} in the Business view`, settled ? "Replied, and the conversation is open again." : "Replied. Everyone who opens this map sees it now.")) setReply("");
      };
      return html`<div class="bd-thread">
        ${inRow && asked === s(talk.fields.title) ? null : html`<div class="bd-q">${asked}</div>`}
        <div class="bd-meta">${inRow ? `Asked by ${whoWords(s(talk.fields.by))}` : `${whoWords(s(talk.fields.by))} asked when it read ${s(talk.fields.shown)}`}${onFigure ? html` · <${Button} link onClick=${() => onFigure(s(talk.fields.figure))}>See the figure</${Button}>` : null}</div>
        ${notes.map((x) => html`<div class="bd-note" key=${x.id}><div class="bd-meta">${whoWords(s(x.fields.by))} · ${dayWords(s(x.fields.as_of))}</div><p>${s(x.fields.text) || s(x.fields.title)}</p></div>`)}
        ${settled ? html`<div class="bd-said"><${Status} tone="done">Settled: ${s(talk.fields.outcome)}</${Status}></div>` : null}
        <div class="bd-ask">
          <textarea aria-label=${settling ? "What was settled" : "Reply"} placeholder=${settling ? "What was settled, in a line, such as “A one-off: the yearly plan renewed”" : settled ? "Reply, and the conversation opens again" : "Reply"} value=${reply} onInput=${(e: Event) => setReply((e.target as HTMLTextAreaElement).value)}></textarea>
          <div class="ui-actions">
            <${Button} primary=${!!inRow} disabled=${!reply.trim()} onClick=${send}>${settling ? "Settle it" : "Reply"}</${Button}>
            ${settled ? null : html`<${Button} link onClick=${() => setSettling(!settling)}>${settling ? "Reply instead" : "Settle it…"}</${Button}>`}
          </div>
        </div>
      </div>`;
    };

    /** Every conversation, open ones first, one row each. */
    const Conversations = ({ data, act, onFigure }: { data: Data; act: Act; onFigure: (key: string) => void }) => {
      const [which, setWhich] = useState<"open" | "settled">("open");
      const [openId, setOpenId] = useState<Id>();
      const open = data.talks.filter((t) => t.fields.status === "open");
      const settled = data.talks.filter((t) => t.fields.status !== "open");
      const list = (which === "open" ? open : settled).slice().sort((a, z) => z.id.localeCompare(a.id));
      return html`<h2>Conversations</h2>
        <p class="bd-lead">Questions about the figures, from you and your advisors. Everyone who opens this map sees them as they are written.</p>
        <${Filter} label="Which conversations" items=${[["open", "Open", open.length], ["settled", "Settled", settled.length]]} value=${which} onPick=${(k: "open" | "settled") => (setWhich(k), setOpenId(undefined))} />
        ${list.length
          ? html`<div class="ui-list">${list.map((t) => {
              const notes = data.notes.filter((x) => s(x.fields.talk) === t.id);
              const lastNote = notes[notes.length - 1];
              return html`<${Row} key=${t.id} open=${openId === t.id} onToggle=${() => setOpenId(openId === t.id ? undefined : t.id)}
                status=${t.fields.status === "open" ? html`<${Status} tone="todo">Open</${Status}>` : html`<${Status} tone="done">Settled</${Status}>`}
                title=${s(t.fields.title)} detail=${s(t.fields.shown)}
                answer=${t.fields.status === "open" ? (lastNote ? `${whoWords(s(lastNote.fields.by))}: ${s(lastNote.fields.title)}` : null) : s(t.fields.outcome)}
                aside=${html`<b>${notes.length}</b><small>${notes.length === 1 ? "reply" : "replies"}</small>`}>
                <${Thread} talk=${t} data=${data} act=${act} onFigure=${onFigure} inRow />
              </${Row}>`;
            })}</div>`
          : html`<p class="bd-empty">${which === "open" ? "No open conversations. Click any figure under Figures to ask about it." : "None settled yet."}</p>`}`;
    };

    addUi(ctx);
    addStyle(ctx, CHART_CSS + STYLE);
    ctx.get<SlotFill>("slot.fill").fill({ slot: "center", name: "business", title: "Business", view: View });
  },
};

export default dashboardView;
