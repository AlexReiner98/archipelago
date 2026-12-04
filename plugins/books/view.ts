/**
 * Page side of the books plugin: the view Books, in center. Tabs:
 *
 * - Review: the charges grouped by vendor. Each group is answered at once
 *   (business yes, no or a part; what for; the receipt's HST), and can be
 *   kept as the vendor's rule so its next charges come pre-filled. Then
 *   confirmed into the books.
 * - Shareholder loan: what the company owes the owner, entry by entry, each
 *   back to its charge and statement, with the check that the entries tie
 *   out to the confirmed charges. A wrong entry is reversed, never deleted.
 * - Statements: import one (its text, checked against its own totals
 *   before anything is written), and each one in, its totals side by side.
 * - Vendor rules, and Company (the dates the flags come from).
 *
 * Reads with graph.read in bounded pages, hears changes with graph.watch,
 * writes only through the books.* actions.
 */
import { h } from "preact";
import { useEffect, useMemo, useState } from "preact/hooks";
import htm from "htm";
import type { ActionInvoke } from "../../spec/action.ts";
import type { Json } from "../../spec/common.ts";
import type { GraphRead, GraphWatch, Item } from "../../spec/graph.ts";
import { LIMIT_MAX } from "../../spec/graph.ts";
import type { SlotFill } from "../../spec/slot.ts";
import { sheet } from "../../spec/style.ts";
import type { Context, Plugin } from "../../runtime/core.ts";
import { FORMAT_NAMES, money, type Format } from "./parse.ts";
import { entryFor, flagsFor, T, type Answer, type Settings } from "./review.ts";

const html: (s: TemplateStringsArray, ...v: unknown[]) => any = (htm as unknown as { bind(f: typeof h): any }).bind(h);

const STYLE = sheet(`
.bk { padding:var(--space-4) var(--space-5); overflow:auto; height:100%; box-sizing:border-box; font-variant-numeric:tabular-nums; max-width:1100px; }
.bk h2 { font-size:var(--text-l); font-weight:var(--bold); margin:0 0 4px; }
.bk-lead { color:var(--dim); margin:0 0 14px; max-width:70ch; line-height:var(--leading); }
.bk-tabs { display:flex; gap:6px; flex-wrap:wrap; margin-bottom:14px; }
.bk-tab, .bk-chip { border:1px solid var(--line); background:none; color:var(--dim); border-radius:var(--radius); padding:3px 10px; cursor:pointer; font:inherit; font-size:var(--text-s); }
.bk-tab[aria-pressed="true"], .bk-chip[aria-pressed="true"] { color:var(--fg); border-color:var(--fg); }
.bk-say { border:1px solid var(--line); border-radius:var(--radius); padding:8px 12px; margin-bottom:12px; white-space:pre-wrap; }
.bk-say.bad { border-color:var(--failed); color:var(--failed); }
.bk-group { border:1px solid var(--line); border-radius:var(--radius); margin-bottom:12px; }
.bk-ghead { display:flex; gap:12px; align-items:baseline; flex-wrap:wrap; padding:8px 12px; border-bottom:1px solid var(--line); }
.bk-vendor { font-weight:var(--bold); }
.bk-dim { color:var(--dim); font-size:var(--text-s); }
.bk-row { display:grid; grid-template-columns:20px 92px 1fr 110px 150px; gap:8px; align-items:baseline; padding:3px 12px; }
.bk-row:nth-child(even) { background:color-mix(in srgb, var(--line) 8%, transparent); }
.bk-amt { text-align:right; }
.bk-desc { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.bk-flag { display:inline-block; font-size:var(--text-xs); border:1px solid var(--line); border-radius:var(--radius); padding:0 5px; margin-left:4px; color:var(--dim); }
.bk-flag.warn { border-color:var(--failed); color:var(--failed); }
.bk-state { font-size:var(--text-xs); color:var(--dim); }
.bk-state.new { color:var(--failed); }
.bk-form { display:flex; gap:8px; align-items:center; flex-wrap:wrap; padding:8px 12px; border-top:1px solid var(--line); }
.bk input, .bk select, .bk textarea { font:inherit; font-size:var(--text-s); background:var(--control); color:var(--control-fg); border:1px solid var(--control-line); border-radius:var(--radius); padding:3px 6px; }
.bk textarea { width:100%; min-height:140px; font-family:var(--mono); }
.bk button.go { font:inherit; font-size:var(--text-s); background:var(--control); color:var(--control-fg); border:1px solid var(--control-line); border-radius:var(--radius); padding:3px 12px; cursor:pointer; }
.bk button.go:disabled { opacity:.5; cursor:default; }
.bk-seg button { font:inherit; font-size:var(--text-s); border:1px solid var(--control-line); background:none; color:var(--fg); padding:3px 10px; cursor:pointer; }
.bk-seg button:first-child { border-radius:var(--radius) 0 0 var(--radius); }
.bk-seg button:last-child { border-radius:0 var(--radius) var(--radius) 0; }
.bk-seg button[aria-pressed="true"] { background:var(--control); font-weight:var(--bold); }
.bk-bar { position:sticky; bottom:0; background:var(--bg); border-top:1px solid var(--line); padding:10px 0; display:flex; gap:12px; align-items:center; flex-wrap:wrap; }
.bk table { border-collapse:collapse; width:100%; font-size:var(--text-s); }
.bk th, .bk td { text-align:left; padding:3px 8px; border-bottom:1px solid color-mix(in srgb, var(--line) 40%, transparent); vertical-align:top; }
.bk th { color:var(--dim); font-weight:normal; }
.bk td.n, .bk th.n { text-align:right; }
.bk-ok { color:var(--fg); }
.bk-bad { color:var(--failed); font-weight:var(--bold); }
.bk-tot { display:flex; gap:24px; flex-wrap:wrap; margin-bottom:12px; }
.bk-tot b { font-size:var(--text-l); display:block; }
.bk-field { display:flex; flex-direction:column; gap:3px; margin-bottom:10px; max-width:420px; }
.bk-struck { text-decoration:line-through; color:var(--dim); }
`);

type Tab = "review" | "loan" | "statements" | "rules" | "company";
type Filter = "need" | "prefilled" | "answered" | "confirmed" | "all";
const TABS: [Tab, string][] = [["review", "Review"], ["loan", "Shareholder loan"], ["statements", "Statements"], ["rules", "Vendor rules"], ["company", "Company"]];

const s = (v: Json | undefined) => (typeof v === "string" ? v : "");
const n = (v: Json | undefined) => (typeof v === "number" ? v : 0);
const $ = (c: number) => (c < 0 ? `−$${money(-c)}` : `$${money(c)}`);
const TYPES = Object.values(T) as string[];

interface Data {
  settings?: Item;
  statements: Item[];
  charges: Item[];
  rules: Item[];
  entries: Item[];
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

const settingsOf = (i?: Item): Settings => ({ incorporated_on: s(i?.fields.incorporated_on) || undefined, hst_registered_on: s(i?.fields.hst_registered_on) || undefined });

/** The answer a charge has, for the books' rules. */
const answerOf = (c: Item) => ({ on: s(c.fields.as_of), amount: n(c.fields.amount), business: (s(c.fields.business) || undefined) as Answer | undefined, business_pct: c.fields.business_pct as number | undefined, hst_pct: typeof c.fields.hst_pct === "number" ? c.fields.hst_pct : undefined });

/**
 * The check on the loan: the entries that stand (owed, less reversals) add
 * up to the business share of every confirmed charge paid on the owner's
 * card. A difference means an entry and its charge disagree.
 */
export function tieOut(charges: Item[], entries: Item[], st: Settings): { entries: number; charges: number; ok: boolean } {
  const fromEntries = entries.reduce((a, e) => a + n(e.fields.amount), 0);
  const fromCharges = charges
    .filter((c) => c.fields.review === "confirmed" && c.fields.paid_by === "owner")
    .reduce((a, c) => a + entryFor(answerOf(c), st).amount, 0);
  return { entries: fromEntries, charges: fromCharges, ok: fromEntries === fromCharges };
}

const books: Plugin = {
  id: "books-view",
  about: "The Books view: review card and bank charges, and the shareholder loan they make.",
  inject: ["graph.read", "graph.watch", "action.invoke", "slot.fill"],
  apply(ctx: Context) {
    const graph = ctx.get<GraphRead>("graph.read");
    const watch = ctx.get<GraphWatch>("graph.watch");
    const invoke = ctx.get<ActionInvoke>("action.invoke");

    const load = async (): Promise<Data> => {
      const [settings, statements, charges, rules, entries] = await Promise.all([graph.of(T.settings, { limit: 1 }).then((p) => p.items[0]), every(graph, T.statement), every(graph, T.charge), every(graph, T.rule), every(graph, T.entry)]);
      const date = (i: Item) => s(i.fields.as_of);
      charges.sort((a, b) => date(a).localeCompare(date(b)) || n(a.fields.line) - n(b.fields.line));
      entries.sort((a, b) => date(a).localeCompare(date(b)));
      return { settings, statements, charges, rules, entries };
    };

    const View = () => {
      const [data, setData] = useState<Data>();
      const [tab, setTab] = useState<Tab>("review");
      const [said, setSaid] = useState<{ text: string; bad?: boolean }>();
      useEffect(() => {
        let live = true;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const again = () => void load().then((d) => live && setData(d));
        again();
        const stop = watch.watch({ types: TYPES }, () => {
          clearTimeout(timer);
          timer = setTimeout(again, 150);
        });
        return () => {
          live = false;
          clearTimeout(timer);
          (stop as () => void)();
        };
      }, []);
      /** Calls a books action; says what came of it. */
      const act = async (action: string, input: Record<string, Json>, reason: string, done?: (out: Json) => string): Promise<Json | undefined> => {
        const r = await invoke.invoke({ action, input, authority: { of: "human", basis: "the Books view" }, reason });
        if (!r.ok) {
          setSaid({ text: r.refused.message, bad: true });
          return undefined;
        }
        setSaid(done ? { text: done(r.output) } : undefined);
        return r.output;
      };
      if (!data) return html`<div class="bk">Reading the books…</div>`;
      const st = settingsOf(data.settings);
      const ready = !!st.incorporated_on && !!st.hst_registered_on;
      const p = { data, st, act, setTab };
      return html`<div class="bk">
        <div class="bk-tabs">${TABS.map(([k, label]) => html`<button class="bk-tab" aria-pressed=${tab === k} onClick=${() => (setTab(k), setSaid(undefined))}>${label}</button>`)}</div>
        ${!ready && tab !== "company" ? html`<div class="bk-say bad">First, set the company's dates under <a href="#" onClick=${(e: Event) => (e.preventDefault(), setTab("company"))}>Company</a>: the flags and the HST depend on them.</div>` : null}
        ${said ? html`<div class=${`bk-say${said.bad ? " bad" : ""}`}>${said.text}</div>` : null}
        ${tab === "review" ? html`<${Review} ...${p} />` : tab === "loan" ? html`<${Loan} ...${p} />` : tab === "statements" ? html`<${Statements} ...${p} />` : tab === "rules" ? html`<${Rules} ...${p} />` : html`<${Company} ...${p} />`}
      </div>`;
    };

    type Props = { data: Data; st: Settings; act: (action: string, input: Record<string, Json>, reason: string, done?: (out: Json) => string) => Promise<Json | undefined>; setTab: (t: Tab) => void };

    const Flags = ({ c, st }: { c: Item; st: Settings }) => {
      const f = flagsFor(s(c.fields.as_of), st);
      return html`${f.before_incorporation ? html`<span class="bk-flag warn" title="Made before the company existed: the accountant decides how it is treated.">before incorporation</span>` : null}${f.before_hst ? html`<span class="bk-flag" title="Made before the GST/HST registration: no HST is claimed back on it.">before HST registration</span>` : null}`;
    };

    const STATE: Record<string, string> = { new: "needs you", prefilled: "pre-filled: check", answered: "answered", confirmed: "in the books", none: "" };
    const answerText = (c: Item) => {
      const b = s(c.fields.business);
      if (!b) return "";
      const head = b === "yes" ? "business" : b === "no" ? "not business" : `${n(c.fields.business_pct)}% business`;
      return [head, s(c.fields.what_for)].filter(Boolean).join(": ");
    };

    const Review = ({ data, st, act }: Props) => {
      const [filter, setFilter] = useState<Filter>("need");
      const reviewable = data.charges.filter((c) => c.fields.review !== "none");
      const count = (f: Filter) => reviewable.filter((c) => matches(c, f)).length;
      const shown = reviewable.filter((c) => matches(c, filter));
      const groups = useMemo(() => {
        const m = new Map<string, Item[]>();
        for (const c of shown) m.set(s(c.fields.vendor), [...(m.get(s(c.fields.vendor)) ?? []), c]);
        return [...m.entries()].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
      }, [shown]);
      const ready = reviewable.filter((c) => c.fields.review === "answered" || c.fields.review === "prefilled");
      const owed = ready.filter((c) => c.fields.paid_by === "owner").map((c) => entryFor(answerOf(c), st));
      const confirm = (cs: Item[]) =>
        act("books.confirm", { charges: cs.map((c) => c.id) }, `confirmed ${cs.length} charge${cs.length > 1 ? "s" : ""} in the Books view`, (o) => {
          const out = o as { confirmed: number; entries: number; total: number; hst: number };
          return `Confirmed ${out.confirmed}. ${out.entries} shareholder-loan entr${out.entries === 1 ? "y" : "ies"} written: ${$(out.total)} owed to you, ${$(out.hst)} of HST to claim back.`;
        });
      return html`<div>
        <h2>Review charges</h2>
        <p class="bk-lead">For each vendor, say whether its charges are the company's, and what for. Tick “remember” and its next charges come pre-filled: only new or unclear ones will need you. Nothing is in the books until you confirm it.</p>
        <div class="bk-tabs">
          ${([["need", "Needs you"], ["prefilled", "Pre-filled: check"], ["answered", "Answered: to confirm"], ["confirmed", "In the books"], ["all", "All"]] as [Filter, string][]).map(
            ([k, label]) => html`<button class="bk-chip" aria-pressed=${filter === k} onClick=${() => setFilter(k)}>${label} (${count(k)})</button>`,
          )}
        </div>
        ${!reviewable.length ? html`<p>No charges yet. Import a statement under <b>Statements</b>.</p>` : !shown.length ? html`<p class="bk-dim">Nothing here.</p>` : null}
        ${groups.map(([vendor, cs]) => html`<${Group} key=${vendor} vendor=${vendor} cs=${cs} data=${data} st=${st} act=${act} confirm=${confirm} />`)}
        ${ready.length
          ? html`<div class="bk-bar">
              <button class="go" onClick=${() => confirm(ready)}>Confirm all ${ready.length} answered</button>
              <span class="bk-dim">adds ${$(owed.reduce((a, e) => a + e.amount, 0))} to what the company owes you, with ${$(owed.reduce((a, e) => a + e.hst, 0))} of HST to claim back</span>
            </div>`
          : null}
      </div>`;
    };

    const matches = (c: Item, f: Filter) =>
      f === "all" ? true : f === "need" ? c.fields.review === "new" : f === "prefilled" ? c.fields.review === "prefilled" : f === "answered" ? c.fields.review === "answered" : c.fields.review === "confirmed";

    const HST_CHOICES: [string, string][] = [["", "not sure yet"], ["13", "13% HST"], ["5", "5% GST"], ["0", "no tax on receipt"]];

    const Group = ({ vendor, cs, data, st, act, confirm }: { vendor: string; cs: Item[]; data: Data; st: Settings; act: Props["act"]; confirm: (cs: Item[]) => unknown }) => {
      const open = cs.filter((c) => c.fields.review !== "confirmed");
      const first = open[0] ?? cs[0]!;
      const rule = data.rules.find((r) => r.id === first.fields.rule && r.fields.status === "current");
      const [business, setBusiness] = useState<Answer | undefined>((s(first.fields.business) || undefined) as Answer | undefined);
      const [pct, setPct] = useState<number>(n(first.fields.business_pct) || 50);
      const [whatFor, setWhatFor] = useState(s(first.fields.what_for));
      const [expense, setExpense] = useState(s(first.fields.expense));
      const [hst, setHst] = useState(typeof first.fields.hst_pct === "number" ? String(first.fields.hst_pct) : "");
      const [remember, setRemember] = useState(!rule);
      const [picked, setPicked] = useState<Set<string>>(new Set(open.map((c) => c.id)));
      useEffect(() => setPicked(new Set(open.map((c) => c.id))), [open.map((c) => c.id).join()]);
      const chosen = open.filter((c) => picked.has(c.id));
      const total = cs.reduce((a, c) => a + n(c.fields.amount), 0);
      const answer = () =>
        act(
          "books.answer",
          {
            charges: chosen.map((c) => c.id),
            business: business!,
            ...(business === "part" ? { business_pct: pct } : {}),
            ...(whatFor.trim() ? { what_for: whatFor.trim() } : {}),
            ...(expense.trim() ? { expense: expense.trim() } : {}),
            hst_pct: hst === "" ? null : Number(hst),
            ...(remember ? { remember: true, vendor } : {}),
          },
          `answered ${chosen.length} ${vendor} charge${chosen.length > 1 ? "s" : ""} in the Books view`,
          () => `Answered ${chosen.length} from ${vendor}${remember ? ", and kept as its rule" : ""}. Confirm them to put them in the books.`,
        );
      const toConfirm = open.filter((c) => c.fields.review === "answered" || c.fields.review === "prefilled");
      return html`<div class="bk-group">
        <div class="bk-ghead">
          <span class="bk-vendor">${vendor}</span>
          <span class="bk-dim">${cs.length} charge${cs.length > 1 ? "s" : ""} · ${$(total)}</span>
          ${rule ? html`<span class="bk-dim">rule: ${rule.fields.business === "ask" ? "ask each time" : rule.fields.business === "part" ? `${rule.fields.business_pct}% business` : rule.fields.business === "yes" ? "business" : "not business"}${rule.fields.receipt ? ` · receipts: ${rule.fields.receipt}` : ""}</span>` : null}
        </div>
        ${cs.map(
          (c) => html`<div class="bk-row" key=${c.id}>
            <input type="checkbox" disabled=${c.fields.review === "confirmed"} checked=${picked.has(c.id)} onChange=${(e: Event) => {
              const next = new Set(picked);
              (e.target as HTMLInputElement).checked ? next.add(c.id) : next.delete(c.id);
              setPicked(next);
            }} />
            <span>${s(c.fields.as_of)}</span>
            <span class="bk-desc" title=${`${s(c.fields.description)} · statement line ${n(c.fields.line)}`}>${s(c.fields.description)}<${Flags} c=${c} st=${st} /></span>
            <span class="bk-amt">${$(n(c.fields.amount))}${c.fields.foreign ? html`<div class="bk-dim">${money(n((c.fields.foreign as { amount: number }).amount))} ${(c.fields.foreign as { currency: string }).currency}</div>` : null}</span>
            <span class=${`bk-state ${s(c.fields.review)}`}>${STATE[s(c.fields.review)]}${answerText(c) ? html`<div class="bk-dim">${answerText(c)}</div>` : null}</span>
          </div>`,
        )}
        ${open.length
          ? html`<div class="bk-form">
              <span class="bk-seg">${(["yes", "no", "part"] as Answer[]).map((b) => html`<button aria-pressed=${business === b} onClick=${() => setBusiness(b)}>${b === "yes" ? "Business" : b === "no" ? "Not business" : "Part"}</button>`)}</span>
              ${business === "part" ? html`<label><input type="number" min="1" max="99" style="width:56px" value=${pct} onInput=${(e: Event) => setPct(Number((e.target as HTMLInputElement).value))} />% business</label>` : null}
              ${business !== "no" ? html`<input placeholder="What for? (e.g. design software)" size="28" value=${whatFor} onInput=${(e: Event) => setWhatFor((e.target as HTMLInputElement).value)} />` : null}
              ${business !== "no" ? html`<input placeholder="Kind of cost (Software)" size="16" value=${expense} onInput=${(e: Event) => setExpense((e.target as HTMLInputElement).value)} />` : null}
              ${business !== "no" ? html`<label class="bk-dim">receipt shows <select value=${hst} onChange=${(e: Event) => setHst((e.target as HTMLSelectElement).value)}>${HST_CHOICES.map(([v, l]) => html`<option value=${v}>${l}</option>`)}</select></label>` : null}
              <label class="bk-dim"><input type="checkbox" checked=${remember} onChange=${(e: Event) => setRemember((e.target as HTMLInputElement).checked)} /> remember for ${vendor}</label>
              <button class="go" disabled=${!business || !chosen.length} onClick=${answer}>Answer ${chosen.length}</button>
              ${toConfirm.length ? html`<button class="go" onClick=${() => confirm(toConfirm)}>Confirm ${toConfirm.length}</button>` : null}
            </div>`
          : null}
      </div>`;
    };

    const Loan = ({ data, st, act }: Props) => {
      const [why, setWhy] = useState<Record<string, string>>({});
      const [asking, setAsking] = useState<string>();
      const charges = new Map(data.charges.map((c) => [c.id, c]));
      const statements = new Map(data.statements.map((x) => [x.id, x]));
      const owed = data.entries.reduce((a, e) => a + n(e.fields.amount), 0);
      const hst = data.entries.reduce((a, e) => a + n(e.fields.hst), 0);
      const check = tieOut(data.charges, data.entries, st);
      const toCheck = data.entries.filter((e) => e.fields.hst_check === true && !e.fields.reversed_by).length;
      return html`<div>
        <h2>Shareholder loan</h2>
        <p class="bk-lead">What the company owes you for business costs you paid on your own card. No interest, repayable on demand. HST in a cost, once the company was registered, can be claimed back by the company (an input tax credit). A wrong entry is reversed by a new one, never deleted.</p>
        <div class="bk-tot">
          <span><b>${$(owed)}</b><span class="bk-dim">owed to you</span></span>
          <span><b>${$(hst)}</b><span class="bk-dim">HST to claim back</span></span>
          <span><b class=${check.ok ? "bk-ok" : "bk-bad"}>${check.ok ? "✓ ties out" : "✗ doesn't tie out"}</b><span class="bk-dim">${check.ok ? "entries = confirmed charges" : `entries ${$(check.entries)}, confirmed charges ${$(check.charges)}`}</span></span>
          ${toCheck ? html`<span><b class="bk-bad">${toCheck}</b><span class="bk-dim">receipts' HST not known yet: none claimed on them</span></span>` : null}
        </div>
        ${!data.entries.length ? html`<p class="bk-dim">No entries yet: confirm charges under Review.</p>` : null}
        <table>
          <thead><tr><th>Date</th><th>Vendor</th><th>What for</th><th class="n">Owed</th><th class="n">HST</th><th class="n">Cost</th><th>Source</th><th></th></tr></thead>
          <tbody>
            ${data.entries.map((e) => {
              const c = charges.get(s(e.fields.charge));
              const stmt = statements.get(s(e.fields.statement));
              const struck = !!e.fields.reversed_by;
              return html`<tr key=${e.id} class=${struck ? "bk-struck" : ""}>
                <td>${s(e.fields.as_of)}</td>
                <td>${s(e.fields.vendor)}</td>
                <td>${e.fields.kind === "reversal" ? html`<i>reversal: ${s(e.fields.why)}</i>` : s(e.fields.what_for)}${e.fields.before_incorporation ? html`<span class="bk-flag warn">before incorporation</span>` : null}${e.fields.before_hst ? html`<span class="bk-flag">before HST</span>` : null}${e.fields.hst_check ? html`<span class="bk-flag warn">check receipt's HST</span>` : null}</td>
                <td class="n">${$(n(e.fields.amount))}</td>
                <td class="n">${$(n(e.fields.hst))}</td>
                <td class="n">${$(n(e.fields.net))}</td>
                <td class="bk-dim" title=${c ? s(c.fields.description) : ""}>${stmt ? `${s(stmt.fields.source)}, line ${c ? n(c.fields.line) : "?"}` : "?"}</td>
                <td>${e.fields.kind === "reversal" || struck
                  ? null
                  : asking === e.id
                    ? html`<span><input placeholder="Why?" value=${why[e.id] ?? ""} onInput=${(ev: Event) => setWhy({ ...why, [e.id]: (ev.target as HTMLInputElement).value })} /> <button class="go" disabled=${!(why[e.id] ?? "").trim()} onClick=${async () => (await act("books.reverse", { entry: e.id, why: why[e.id]!.trim() }, `reversed an entry in the Books view: ${why[e.id]!.trim()}`, () => "Reversed. Its charge is back under Review, in Needs you: answer it again and confirm it.")) && setAsking(undefined)}>Reverse</button></span>`
                    : html`<button class="bk-chip" onClick=${() => setAsking(e.id)}>Reverse…</button>`}</td>
              </tr>`;
            })}
          </tbody>
        </table>
      </div>`;
    };

    const Statements = ({ data, act }: Props) => {
      const [text, setText] = useState("");
      const [source, setSource] = useState("");
      const [format, setFormat] = useState<Format | "auto">("auto");
      const [account, setAccount] = useState("");
      const [checked, setChecked] = useState<Record<string, Json>>();
      const input = () => ({ text, source: source.trim(), format, ...(account.trim() ? { account: account.trim() } : {}) });
      const check = async () => setChecked((await act("books.import", { ...input(), dry: true }, "checked a statement in the Books view")) as Record<string, Json> | undefined);
      const doImport = async () => {
        const out = await act("books.import", input(), `imported a statement in the Books view`, (o) => {
          const x = o as { lines: number; to_review: number; prefilled: number };
          return `Imported ${x.lines} transactions: ${x.to_review} to review, ${x.prefilled} of them pre-filled by your vendor rules. Its totals tie out.`;
        });
        if (out) (setText(""), setSource(""), setChecked(undefined));
      };
      const readFile = async (e: Event) => {
        const f = (e.target as HTMLInputElement).files?.[0];
        if (!f) return;
        setText(await f.text());
        if (!source) setSource(f.name.replace(/\.txt$/i, ".pdf"));
        setChecked(undefined);
      };
      const totals = (t: Json | undefined) => Object.entries((t ?? {}) as Record<string, number>);
      return html`<div>
        <h2>Statements</h2>
        <p class="bk-lead">Import a statement's text. Its lines are added up and checked against the statement's own totals first: if they don't match to the cent, nothing is imported, and you are told by how much. Get the text from the PDF with <code>python -c "import pypdf,sys; print('\\n'.join(p.extract_text() for p in pypdf.PdfReader(sys.argv[1]).pages))" statement.pdf > statement.txt</code>.</p>
        <div class="bk-field"><label>The statement's text (a .txt file, or paste it)</label><input type="file" accept=".txt,text/plain" onChange=${readFile} /></div>
        <textarea placeholder="…or paste the statement's text here" value=${text} onInput=${(e: Event) => (setText((e.target as HTMLTextAreaElement).value), setChecked(undefined))}></textarea>
        <div class="bk-form" style="padding-left:0; border:0">
          <label class="bk-dim">Where the PDF is kept <input size="34" placeholder="records/2026/visa-2026-01.pdf" value=${source} onInput=${(e: Event) => setSource((e.target as HTMLInputElement).value)} /></label>
          <label class="bk-dim">Bank <select value=${format} onChange=${(e: Event) => (setFormat((e.target as HTMLSelectElement).value as Format | "auto"), setChecked(undefined))}><option value="auto">tell from the text</option>${(Object.keys(FORMAT_NAMES) as Format[]).map((f) => html`<option value=${f}>${FORMAT_NAMES[f]}</option>`)}</select></label>
          <label class="bk-dim">Account name <input size="16" placeholder="(the bank's)" value=${account} onInput=${(e: Event) => setAccount((e.target as HTMLInputElement).value)} /></label>
          <button class="go" disabled=${!text.trim() || !source.trim()} onClick=${check}>Check</button>
          <button class="go" disabled=${!checked} onClick=${doImport}>Import</button>
        </div>
        ${checked
          ? html`<div class="bk-say">${String(checked.name)}, ${s((checked.period as Record<string, Json>).from)} to ${s((checked.period as Record<string, Json>).to)}: ${String(checked.lines)} transactions, ${String(checked.to_review)} to review. ✓ ${totals(checked.stated).map(([k, v]) => `${k} ${$(v)}`).join(", ")} — the lines add up to the same.${(checked.notes as string[]).length ? `\n${(checked.notes as string[]).join("\n")}` : ""}</div>`
          : null}
        <h2 style="margin-top:18px">In the books</h2>
        <table>
          <thead><tr><th>Statement</th><th>Paid by</th><th>Lines</th><th>Totals: statement / lines</th><th>Document</th></tr></thead>
          <tbody>
            ${data.statements.map((x) => {
              const stated = x.fields.stated as Record<string, number>;
              const parsed = (x.fields.parsed ?? {}) as Record<string, number>;
              return html`<tr key=${x.id}>
                <td>${s(x.fields.title)}</td>
                <td>${x.fields.paid_by === "owner" ? "you (shareholder loan)" : "the company"}</td>
                <td>${n(x.fields.lines)}</td>
                <td>${Object.entries(stated ?? {}).map(([k, v]) => html`<div>${k}: ${$(v)} / ${$(parsed[k] ?? 0)} ${parsed[k] === v ? html`<span class="bk-ok">✓</span>` : html`<span class="bk-bad">✗</span>`}</div>`)}</td>
                <td class="bk-dim">${s(x.fields.source)}</td>
              </tr>`;
            })}
          </tbody>
        </table>
      </div>`;
    };

    const Rules = ({ data, act }: Props) => {
      const rules = data.rules.filter((r) => r.fields.status === "current");
      const [draft, setDraft] = useState({ pattern: "", vendor: "", business: "yes", pct: 50, what_for: "", expense: "", receipt: "", hst: "" });
      const set = (k: keyof typeof draft) => (e: Event) => setDraft({ ...draft, [k]: (e.target as HTMLInputElement).value });
      const save = () =>
        act(
          "books.rule",
          {
            pattern: draft.pattern.trim(),
            business: draft.business,
            ...(draft.vendor.trim() ? { vendor: draft.vendor.trim() } : {}),
            ...(draft.business === "part" ? { business_pct: Number(draft.pct) } : {}),
            ...(draft.what_for.trim() ? { what_for: draft.what_for.trim() } : {}),
            ...(draft.expense.trim() ? { expense: draft.expense.trim() } : {}),
            ...(draft.receipt.trim() ? { receipt: draft.receipt.trim() } : {}),
            ...(draft.hst !== "" ? { hst_pct: Number(draft.hst) } : {}),
          },
          "kept a vendor rule in the Books view",
          () => "Kept. Charges imported from now on that match it come pre-filled; those already in stay as they are.",
        );
      return html`<div>
        <h2>Vendor rules</h2>
        <p class="bk-lead">A rule finds a vendor's charges by words in their description and fills in its usual answer. “Ask each time” is for a vendor that sells you both business and personal things.</p>
        <table>
          <thead><tr><th>Finds</th><th>Vendor</th><th>Answer</th><th>What for</th><th>Kind</th><th>HST</th><th>Receipts</th><th></th></tr></thead>
          <tbody>
            ${rules.map(
              (r) => html`<tr key=${r.id}>
                <td><code>${s(r.fields.pattern)}</code></td>
                <td>${s(r.fields.vendor)}</td>
                <td>${r.fields.business === "part" ? `${n(r.fields.business_pct)}% business` : r.fields.business === "ask" ? "ask each time" : r.fields.business === "yes" ? "business" : "not business"}</td>
                <td>${s(r.fields.what_for)}</td>
                <td>${s(r.fields.expense)}</td>
                <td>${typeof r.fields.hst_pct === "number" ? `${r.fields.hst_pct}%` : "not sure"}</td>
                <td>${s(r.fields.receipt)}</td>
                <td><button class="bk-chip" onClick=${() => act("books.rule", { id: r.id, pattern: s(r.fields.pattern), business: s(r.fields.business) || "ask", ...(r.fields.business === "part" ? { business_pct: n(r.fields.business_pct) } : {}), retire: true }, "retired a vendor rule in the Books view", () => "Retired: it pre-fills nothing from now on.")}>Retire</button></td>
              </tr>`,
            )}
          </tbody>
        </table>
        <h2 style="margin-top:18px">Add or change a rule</h2>
        <div class="bk-form" style="padding-left:0; border:0">
          <input placeholder="Finds (words in the description)" value=${draft.pattern} onInput=${set("pattern")} />
          <input placeholder="Vendor name" value=${draft.vendor} onInput=${set("vendor")} />
          <select value=${draft.business} onChange=${set("business")}><option value="yes">business</option><option value="no">not business</option><option value="part">part business</option><option value="ask">ask each time</option></select>
          ${draft.business === "part" ? html`<label><input type="number" min="1" max="99" style="width:56px" value=${draft.pct} onInput=${set("pct")} />%</label>` : null}
          <input placeholder="What for" value=${draft.what_for} onInput=${set("what_for")} />
          <input placeholder="Kind of cost" size="12" value=${draft.expense} onInput=${set("expense")} />
          <input placeholder="Receipts are…" size="14" value=${draft.receipt} onInput=${set("receipt")} />
          <select value=${draft.hst} onChange=${set("hst")}>${HST_CHOICES.map(([v, l]) => html`<option value=${v}>${l}</option>`)}</select>
          <button class="go" disabled=${draft.pattern.trim().length < 2} onClick=${save}>Keep</button>
        </div>
      </div>`;
    };

    const Company = ({ data, st, act }: Props) => {
      const [inc, setInc] = useState(st.incorporated_on ?? "");
      const [reg, setReg] = useState(st.hst_registered_on ?? "");
      const [end, setEnd] = useState(s(data.settings?.fields.year_end) || "12-31");
      return html`<div>
        <h2>Company</h2>
        <p class="bk-lead">The dates the books need. A charge made before incorporation is flagged for the accountant; one made before the GST/HST registration has no HST claimed back. They are kept on the map, so changing them here changes the flags.</p>
        <div class="bk-field"><label>Incorporated on</label><input type="date" value=${inc} onInput=${(e: Event) => setInc((e.target as HTMLInputElement).value)} /></div>
        <div class="bk-field"><label>GST/HST registration took effect on</label><input type="date" value=${reg} onInput=${(e: Event) => setReg((e.target as HTMLInputElement).value)} /></div>
        <div class="bk-field"><label>Year end (MM-DD)</label><input value=${end} onInput=${(e: Event) => setEnd((e.target as HTMLInputElement).value)} /></div>
        <button class="go" disabled=${!inc || !reg} onClick=${() => act("books.setup", { incorporated_on: inc, hst_registered_on: reg, year_end: end }, "set the company's dates in the Books view", () => "Kept.")}>Keep</button>
      </div>`;
    };

    ctx.effect(() => {
      const style = document.createElement("style");
      style.textContent = STYLE;
      document.head.append(style);
      return () => style.remove();
    });
    ctx.get<SlotFill>("slot.fill").fill({ slot: "center", name: "books", title: "Books", view: View });
  },
};

export default books;
