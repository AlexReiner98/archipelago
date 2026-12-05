/**
 * Page side of the books plugin: the view Books, in center. Tabs:
 *
 * - Review: a row per vendor, those that need you first, each with its
 *   status, what was chosen for it and what goes to the loan. A row opens
 *   to its charges and the answer (business yes, no or a part; what for;
 *   the receipt's tax), which can be kept as the vendor's rule. Saving puts
 *   it in the books in the same change (books.answer with book), and the
 *   foot offers Undo; later, books.unbook takes a vendor back out. Vendors a
 *   rule filled in are booked from the foot.
 *   Built from sdk/ui.ts, by guide/ui.md.
 * - Sales: the invoices sent, each matched to the deposit that paid it
 *   (sales.ts).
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
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import htm from "htm";
import { UNDO, type ActionInvoke } from "../../spec/action.ts";
import type { Json } from "../../spec/common.ts";
import type { GraphRead, GraphWatch, Item } from "../../spec/graph.ts";
import { LIMIT_MAX } from "../../spec/graph.ts";
import type { SlotFill } from "../../spec/slot.ts";
import { sheet } from "../../spec/style.ts";
import { addUi, Button, Choice, Field, Filter, Foot, Gauge, Notice, Page, Row, Status, Tabs, type Tone } from "../../sdk/ui.ts";
import type { Context, Plugin } from "../../runtime/core.ts";
import { FORMAT_NAMES, money, type Format } from "./parse.ts";
import { entryFor, flagsFor, T, type Answer, type Settings } from "./review.ts";
import { salesTab } from "./sales.ts";

const html: (s: TemplateStringsArray, ...v: unknown[]) => any = (htm as unknown as { bind(f: typeof h): any }).bind(h);

const STYLE = sheet(`
.bk h2 { font-size:calc(var(--text-l) + 6px); letter-spacing:-0.015em; font-weight:var(--bold); margin:var(--space-3) 0 var(--space-2); }
.bk-lead { color:var(--dim); margin:0 0 var(--space-5); max-width:65ch; line-height:var(--leading); text-wrap:pretty; }
.bk-flagline { color:var(--dim); font-size:var(--text-m); margin-top:var(--space-1); }
.bk-flagline.warn { color:var(--failed); }
.bk-note { color:var(--dim); margin:var(--space-3) 0; }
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
.bk-charges { border-collapse:collapse; width:100%; margin:0 0 var(--space-4); }
.bk-charges td { border:0; padding:var(--space-2) var(--space-3) var(--space-2) 0; color:var(--fg); }
.bk-charges tr.bk-in td { color:var(--dim); }
.bk-charges td:first-child { width:1.4rem; }
.bk-charges td:nth-child(2) { width:4.5rem; white-space:nowrap; }
.bk-struck { text-decoration:line-through; color:var(--dim); }
`);

type Tab = "review" | "sales" | "loan" | "statements" | "rules" | "company";
const TABS: [Tab, string][] = [["review", "Review"], ["sales", "Sales"], ["loan", "Shareholder loan"], ["statements", "Statements"], ["rules", "Vendor rules"], ["company", "Company"]];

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
  invoices: Item[];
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
  about: "Review card and bank charges, and see what the company owes you.",
  category: "apps",
  inject: ["graph.read", "graph.watch", "action.invoke", "slot.fill"],
  apply(ctx: Context) {
    const graph = ctx.get<GraphRead>("graph.read");
    const watch = ctx.get<GraphWatch>("graph.watch");
    const invoke = ctx.get<ActionInvoke>("action.invoke");

    const load = async (): Promise<Data> => {
      const [settings, statements, charges, rules, entries, invoices] = await Promise.all([graph.of(T.settings, { limit: 1 }).then((p) => p.items[0]), every(graph, T.statement), every(graph, T.charge), every(graph, T.rule), every(graph, T.entry), every(graph, T.invoice)]);
      const date = (i: Item) => s(i.fields.as_of);
      charges.sort((a, b) => date(a).localeCompare(date(b)) || n(a.fields.line) - n(b.fields.line));
      entries.sort((a, b) => date(a).localeCompare(date(b)));
      return { settings, statements, charges, rules, entries, invoices };
    };

    const Sales = salesTab(invoke);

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
      if (!data) return html`<${Page}><div class="bk">Reading the books…</div></${Page}>`;
      const st = settingsOf(data.settings);
      const ready = !!st.incorporated_on && !!st.hst_registered_on;
      const p = { data, st, act, setTab };
      return html`<${Page}><div class="bk">
        <${Tabs} items=${TABS} value=${tab} onPick=${(k: Tab) => (setTab(k), setSaid(undefined))} />
        ${!ready && tab !== "company" ? html`<${Notice} bad>First, set the company's dates under <a href="#" onClick=${(e: Event) => (e.preventDefault(), setTab("company"))}>Company</a>: the flags and the HST depend on them.</${Notice}>` : null}
        ${said ? html`<${Notice} bad=${said.bad} onClose=${() => setSaid(undefined)}>${said.text}</${Notice}>` : null}
        ${tab === "review" ? html`<${Review} ...${p} />` : tab === "sales" ? html`<${Sales} ...${p} />` : tab === "loan" ? html`<${Loan} ...${p} />` : tab === "statements" ? html`<${Statements} ...${p} />` : tab === "rules" ? html`<${Rules} ...${p} />` : html`<${Company} ...${p} />`}
      </div></${Page}>`;
    };

    type Props = { data: Data; st: Settings; act: (action: string, input: Record<string, Json>, reason: string, done?: (out: Json) => string) => Promise<Json | undefined>; setTab: (t: Tab) => void };

    /**
     * Where a vendor stands, from its charges not yet in the books: any that
     * need an answer (or a missing part of one) need you; filled in and
     * complete is to book; none left is in the books.
     */
    type Stand = "need" | "check" | "booked";
    const STAND: Record<Stand, [Tone, string]> = { need: ["todo", "Needs you"], check: ["check", "To book"], booked: ["done", "In the books"] };
    const ORDER: Stand[] = ["need", "check", "booked"];
    const pendingOf = (cs: Item[]) => cs.filter((c) => c.fields.review !== "confirmed" && c.fields.review !== "none");
    /** What a charge still lacks before it can go in the books, in words. */
    const missing = (c: Item, st: Settings): string[] => {
      const b = s(c.fields.business);
      if (c.fields.review === "new" || !b) return ["an answer"];
      const out: string[] = [];
      if (b !== "no" && !s(c.fields.what_for)) out.push("what it was for");
      if (entryFor(answerOf(c), st).hst_check) out.push("the receipt's tax");
      return out;
    };
    const standOf = (cs: Item[], st: Settings): Stand => {
      const p = pendingOf(cs);
      return !p.length ? "booked" : p.some((c) => missing(c, st).length) ? "need" : "check";
    };
    /** A statement's shouted vendor name, as a person writes it: "SAMPLE CLOUD HOSTING" → "Sample Cloud Hosting". */
    const nameOf = (v: string) => v.toLowerCase().replace(/(^|[\s\-/&(])([a-z])/g, (_, a: string, b: string) => a + b.toUpperCase());
    const day = (d: string) => (d ? new Date(`${d}T12:00`).toLocaleDateString(undefined, { month: "short", day: "numeric" }) : "");
    const plural = (k: number, one: string, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;

    /** One charge's answer in words, with what it still lacks marked. */
    const answerWords = (c: Item, st: Settings) => {
      const b = s(c.fields.business);
      if (!b || c.fields.review === "new") return null;
      const head = b === "yes" ? "Business" : b === "no" ? "Not business" : `${n(c.fields.business_pct)}% business`;
      const parts: unknown[] = [head];
      if (b !== "no") {
        parts.push(s(c.fields.what_for) || html`<span class="ui-missing">what for?</span>`);
        const f = flagsFor(s(c.fields.as_of), st);
        if (!f.before_hst && !f.before_incorporation) parts.push(typeof c.fields.hst_pct === "number" ? (c.fields.hst_pct ? `${c.fields.hst_pct}% tax` : "no tax") : html`<span class="ui-missing">tax?</span>`);
      }
      return parts.flatMap((p, i) => (i ? [" · ", p] : [p]));
    };

    /** What goes to the loan from these charges as answered, and the tax back. */
    const loanOf = (cs: Item[], st: Settings) =>
      cs.filter((c) => c.fields.business && c.fields.review !== "new" && c.fields.paid_by === "owner").reduce((a, c) => {
        const e = entryFor(answerOf(c), st);
        return { amount: a.amount + e.amount, hst: a.hst + e.hst };
      }, { amount: 0, hst: 0 });

    /** An answer being written, kept per vendor until it is saved, so a look elsewhere loses nothing. */
    interface Draft {
      business?: Answer;
      pct: number;
      whatFor: string;
      expense: string;
      hst: string;
      remember?: boolean;
      picked?: string[];
    }
    const draftOf = (c: Item): Draft => ({
      business: (s(c.fields.business) || undefined) as Answer | undefined,
      pct: n(c.fields.business_pct) || 50,
      whatFor: s(c.fields.what_for),
      expense: s(c.fields.expense),
      hst: typeof c.fields.hst_pct === "number" ? String(c.fields.hst_pct) : "",
    });

    type Show = "all" | Stand;
    interface Last { text: string; change?: string; vendor?: string; bad?: boolean; undone?: string }

    const Review = ({ data, st, setTab }: Props) => {
      const [filter, setFilter] = useState<Show>("all");
      const [opened, setOpened] = useState<string>();
      const [drafts, setDrafts] = useState<Record<string, Draft>>({});
      const [refused, setRefused] = useState<Record<string, string>>({});
      const [last, setLast] = useState<Last>();
      const [flash, setFlash] = useState<string>();
      const [focusing, setFocusing] = useState<string>();
      const reviewable = data.charges.filter((c) => c.fields.review !== "none");
      const vendors = useMemo(() => {
        const m = new Map<string, Item[]>();
        for (const c of reviewable) m.set(s(c.fields.vendor), [...(m.get(s(c.fields.vendor)) ?? []), c]);
        return [...m.entries()].map(([vendor, cs]) => ({ vendor, cs, stand: standOf(cs, st) })).sort((a, b) => ORDER.indexOf(a.stand) - ORDER.indexOf(b.stand) || a.vendor.localeCompare(b.vendor));
      }, [reviewable, st]);
      const count = (f: Show) => (f === "all" ? vendors.length : vendors.filter((v) => v.stand === f).length);
      const shown = vendors.filter((v) => filter === "all" || v.stand === filter);
      const toBook = vendors.filter((v) => v.stand === "check");
      const toBookCharges = toBook.flatMap((v) => pendingOf(v.cs));
      const toBookLoan = loanOf(toBookCharges, st);
      const openShown = !!opened && shown.some((v) => v.vendor === opened);

      /** Runs a books action as the person at the page; says what came of it at the foot, with Undo. */
      const run = async (action: string, input: Record<string, Json>, reason: string, vendor?: string): Promise<Json | undefined> => {
        const r = await invoke.invoke({ action, input, authority: { of: "human", basis: "the Books view" }, reason });
        if (!r.ok) {
          if (vendor) setRefused({ ...refused, [vendor]: r.refused.message });
          else setLast({ text: r.refused.message, bad: true });
          return undefined;
        }
        if (vendor) setRefused({ ...refused, [vendor]: "" });
        return { out: r.output, change: r.change ?? null } as Json;
      };
      const undo = async () => {
        if (!last?.change) return;
        const r = await invoke.invoke({ action: UNDO, input: { change: last.change }, authority: { of: "human", basis: "the Books view" }, reason: "undid it in the Books view" });
        setLast(r.ok ? { text: last.undone ?? "Undone." } : { text: r.refused.message, bad: true });
        if (r.ok && last.vendor) (setOpened(last.vendor), setFlash(last.vendor), setFocusing(last.vendor));
      };
      const saved = (vendor: string, booked: { entries: number; total: number; hst: number } | undefined, change: string | undefined) => {
        const owed = booked?.total ?? 0;
        setLast({ vendor, change, text: `${nameOf(vendor)} is in the books${owed ? `: ${$(owed)} owed to you${booked!.hst ? `, ${$(booked!.hst)} of HST back` : ""}` : ", not claimed"}.`, undone: `Undone: ${nameOf(vendor)} is out of the books again.` });
        setFlash(vendor);
        const rest = { ...drafts };
        delete rest[vendor];
        setDrafts(rest);
        const next = vendors.find((v) => v.stand === "need" && v.vendor !== vendor)?.vendor;
        setOpened(next);
        setFocusing(next);
      };
      const tookOut = (vendor: string, change: string | undefined, total: number) => {
        setLast({ vendor, change, text: `${nameOf(vendor)} is out of the books${total ? `: ${$(total)} reversed on the loan` : ""}. Its answer is kept, to change.`, undone: `Undone: ${nameOf(vendor)} is back in the books.` });
        setFlash(vendor);
        setFocusing(vendor);
      };
      const bookAll = async () => {
        const got = (await run("books.confirm", { charges: toBookCharges.map((c) => c.id) }, `put ${toBook.length} pre-filled vendors in the books in the Books view`)) as { out: { total: number; hst: number }; change: string } | undefined;
        if (got) setLast({ change: got.change, undone: "Undone: they are out of the books again.", text: `${plural(toBook.length, "vendor")} in the books${got.out.total ? `: ${$(got.out.total)} owed to you${got.out.hst ? `, ${$(got.out.hst)} of HST back` : ""}` : ", nothing to the loan"}.` });
      };

      if (!reviewable.length)
        return html`<div><h2>Review charges</h2><p class="bk-lead">No charges yet. Import a card or bank statement and its charges show up here.</p><${Button} primary onClick=${() => setTab("statements")}>Import a statement</${Button}></div>`;

      const booked = count("booked");
      const empty: Record<Show, string> = {
        all: "",
        need: toBook.length ? `Nothing needs you. ${plural(toBook.length, "vendor is", "vendors are")} filled in and ready to book.` : "Nothing needs you: every vendor is in the books.",
        check: "Nothing is waiting to be booked.",
        booked: "Nothing is in the books yet. Answer a vendor and it goes straight in.",
      };
      return html`<div>
        <h2>Review charges</h2>
        <p class="bk-lead">Say what each vendor's charges were for. Each answer goes straight into the books, and can be taken back out.</p>
        <${Gauge} done=${booked} check=${toBook.length} total=${vendors.length}>
          <b>${booked} of ${vendors.length}</b> vendors in the books${toBook.length ? ` · ${toBook.length} to book` : ""}${count("need") ? ` · ${count("need")} need you` : ""}
        </${Gauge}>
        <${Filter} label="Show" items=${[["all", "All", vendors.length], ["need", "Needs you", count("need")], ["check", "To book", toBook.length], ["booked", "In the books", booked]] as const} value=${filter} onPick=${setFilter} />
        ${shown.length ? null : html`<p class="bk-lead">${empty[filter]}</p>`}
        <div class="ui-list">
          ${shown.map(
            (v) => html`<${Vendor}
              key=${v.vendor}
              ...${v}
              st=${st}
              data=${data}
              open=${opened === v.vendor}
              flash=${flash === v.vendor}
              focus=${focusing === v.vendor}
              onToggle=${() => setOpened(opened === v.vendor ? undefined : v.vendor)}
              draft=${drafts[v.vendor]}
              setDraft=${(d: Draft) => setDrafts({ ...drafts, [v.vendor]: d })}
              refused=${refused[v.vendor]}
              run=${run}
              saved=${saved}
              tookOut=${tookOut}
              setTab=${setTab}
            />`,
          )}
        </div>
        <${Foot}>
          ${last
            ? html`<span class=${last.bad ? "ui-why bad" : "said"}>${last.text}</span>${last.change ? html`<${Button} link onClick=${undo}>Undo</${Button}>` : null}`
            : filter === "need"
              ? html`<span>${count("need") ? `${plural(count("need"), "vendor needs", "vendors need")} you.` : "Nothing needs you."}</span>`
              : toBook.length
                ? html`<span>${plural(toBook.length, "vendor is", "vendors are")} filled in and ready${toBookLoan.amount ? `: ${$(toBookLoan.amount)} to the loan, ${$(toBookLoan.hst)} of HST back` : ", nothing to the loan"}.</span>`
                : html`<span>In the books: ${$(loanOf(reviewable.filter((c) => c.fields.review === "confirmed"), st).amount)} owed to you.</span>`}
          ${toBook.length && filter !== "need" ? html`<${Button} primary=${!openShown} onClick=${bookAll}>Book ${plural(toBook.length, "vendor")}</${Button}>` : null}
        </${Foot}>
      </div>`;
    };

    const TAX: [string, string][] = [["", "Choose…"], ["13", "13% HST"], ["5", "5% GST"], ["0", "No tax on the receipt"]];
    const HST_CHOICES: [string, string][] = [["", "Not sure yet"], ["13", "13% HST"], ["5", "5% GST"], ["0", "No tax on the receipt"]];

    /** A charge's date flags, said in words. */
    const FlagWords = ({ c, st }: { c: Item; st: Settings }) => {
      const f = flagsFor(s(c.fields.as_of), st);
      return f.before_incorporation
        ? html`<div class="bk-flagline warn">Made before the company existed: the accountant decides how it counts.</div>`
        : f.before_hst
          ? html`<div class="bk-flagline">Made before your HST registration: no HST back on it.</div>`
          : null;
    };

    const Vendor = ({ vendor, cs, stand, data, st, open, flash, focus, onToggle, draft, setDraft, refused, run, saved, tookOut, setTab }: {
      vendor: string; cs: Item[]; stand: Stand; data: Data; st: Settings; open: boolean; flash: boolean; focus: boolean; onToggle: () => void;
      draft: Draft | undefined; setDraft: (d: Draft) => void; refused: string | undefined;
      run: (action: string, input: Record<string, Json>, reason: string, vendor?: string) => Promise<Json | undefined>;
      saved: (vendor: string, booked: { entries: number; total: number; hst: number } | undefined, change: string | undefined) => void;
      tookOut: (vendor: string, change: string | undefined, total: number) => void;
      setTab: (t: Tab) => void;
    }) => {
      const pending = pendingOf(cs);
      const first = pending[0] ?? cs[0]!;
      // An opened row is brought into view above the foot; one opened for the person (after a save) also takes the focus.
      const body = useRef<HTMLDivElement>(null);
      useEffect(() => {
        const el = body.current;
        if (!open || !el) return;
        const row = el.closest(".ui-row") as HTMLElement | null;
        row?.scrollIntoView({ block: "nearest" });
        el.querySelector(".ui-actions")?.scrollIntoView({ block: "nearest" });
        if (focus) ((el.querySelector('[role=radio][tabindex="0"]') ?? el.querySelector("button, input")) as HTMLElement | null)?.focus({ preventScroll: true });
      }, [open, focus, pending.length > 0]);
      const rule = data.rules.find((r) => r.id === first.fields.rule && r.fields.status === "current");
      const d = draft ?? draftOf(first);
      const set = (patch: Partial<Draft>) => setDraft({ ...d, ...patch });
      const picked = new Set(d.picked ?? pending.map((c) => c.id));
      const chosen = pending.filter((c) => picked.has(c.id));
      const gross = cs.reduce((a, c) => a + n(c.fields.amount), 0);
      const pickedGross = chosen.reduce((a, c) => a + n(c.fields.amount), 0);
      const dates = [...new Set(cs.map((c) => day(s(c.fields.as_of))))];
      const name = nameOf(vendor);
      const remember = d.remember ?? (d.business === "yes" && !rule);
      const needsTax = d.business !== undefined && d.business !== "no" && chosen.some((c) => { const f = flagsFor(s(c.fields.as_of), st); return !f.before_hst && !f.before_incorporation; });
      const why = !chosen.length ? "Pick at least one charge." : !d.business ? "Say whether it is the company's." : d.business !== "no" && !d.whatFor.trim() ? "Say what it was for." : needsTax && d.hst === "" ? "Choose the tax on the receipt." : "";
      const save = async () => {
        if (why) return;
        const got = (await run(
          "books.answer",
          {
            charges: chosen.map((c) => c.id),
            business: d.business!,
            ...(d.business === "part" ? { business_pct: d.pct } : {}),
            ...(d.business !== "no" && d.whatFor.trim() ? { what_for: d.whatFor.trim() } : {}),
            ...(d.business !== "no" && d.expense.trim() ? { expense: d.expense.trim() } : {}),
            ...(needsTax ? { hst_pct: Number(d.hst) } : {}),
            ...(remember ? { remember: true, vendor } : {}),
            book: true,
          },
          `answered ${plural(chosen.length, "charge")} from ${vendor} and put them in the books, in the Books view`,
          vendor,
        )) as { out: { booked?: { entries: number; total: number; hst: number } }; change: string } | undefined;
        if (got) saved(vendor, got.out.booked, got.change);
      };
      const takeOut = async () => {
        const inBooks = cs.filter((c) => c.fields.review === "confirmed");
        const got = (await run("books.unbook", { charges: inBooks.map((c) => c.id), why: "taken out of the books in the Books view, to answer again" }, `took ${vendor} out of the books in the Books view`, vendor)) as { out: { total: number }; change: string } | undefined;
        if (got) tookOut(vendor, got.change, got.out.total);
      };
      const keys = (e: KeyboardEvent) => {
        const t = e.target as HTMLElement;
        if (e.key === "Escape") return (e.preventDefault(), onToggle());
        if (e.target === e.currentTarget || t.getAttribute("role") === "button") { if (e.key === "Enter" || e.key === " ") return; }
        if (e.key === "Enter" && t.tagName === "INPUT" && (t as HTMLInputElement).type !== "checkbox") return (e.preventDefault(), save());
        if (/INPUT|SELECT|TEXTAREA/.test(t.tagName) || e.ctrlKey || e.metaKey || e.altKey) return;
        const k = ({ b: "yes", n: "no", p: "part" } as Record<string, Answer>)[e.key.toLowerCase()];
        if (k && pending.length) (e.preventDefault(), set({ business: k }));
      };

      // The row: what was chosen, and the figure that goes to the loan. While an answer is being written, the row shows it.
      const shown = cs.map((c) => !draft || !d.business || !picked.has(c.id) ? c : ({
        ...c,
        fields: {
          ...c.fields,
          review: "answered",
          business: d.business,
          business_pct: d.business === "part" ? d.pct : undefined,
          what_for: d.business === "no" ? undefined : d.whatFor.trim() || undefined,
          hst_pct: d.hst === "" ? undefined : Number(d.hst),
        },
      }) as Item);
      const answers = [...new Map(shown.filter((c) => answerWords(c, st)).map((c) => [JSON.stringify([c.fields.business, c.fields.business_pct, c.fields.what_for, c.fields.hst_pct]), c])).values()];
      const answer = answers.length > 1 ? `${answers.length} different answers` : answers[0] ? answerWords(answers[0], st) : null;
      const loan = loanOf(shown, st);
      const anyAnswered = shown.some((c) => c.fields.business && c.fields.review !== "new");
      const aside = !anyAnswered
        ? html`<b>${$(gross)}</b><small>on the card</small>`
        : shown.every((c) => c.fields.business === "no")
          ? html`<b class="bk-dim">${$(gross)}</b><small>not claimed</small>`
          : html`<b>${$(loan.amount)}</b><small>${loan.amount === gross ? "to the loan" : `to loan, of ${$(gross)}`}</small>`;
      const [tone, label] = STAND[stand];
      const outOf = (k: number) => (k === pending.length ? "" : ` (${k} of ${pending.length})`);

      return html`<${Row}
        status=${html`<${Status} tone=${tone}>${label}</${Status}>`}
        title=${name}
        detail=${`${plural(cs.length, "charge")} · ${dates.length > 2 ? `${dates[0]} – ${dates.at(-1)}` : dates.join(", ")}`}
        answer=${answer}
        aside=${aside}
        open=${open}
        flash=${flash}
        onToggle=${onToggle}
        onKeyDown=${keys}
      >
        <div ref=${body}>
          <table class="bk-charges">
            <tbody>
              ${cs.map((c) => {
                const inBooks = c.fields.review === "confirmed";
                return html`<tr key=${c.id} class=${inBooks ? "bk-in" : ""}>
                  <td>${inBooks || pending.length < 2
                    ? null
                    : html`<input type="checkbox" aria-label=${`Answer the ${day(s(c.fields.as_of))} charge`} checked=${picked.has(c.id)} onChange=${(e: Event) => {
                        const next = new Set(picked);
                        (e.target as HTMLInputElement).checked ? next.add(c.id) : next.delete(c.id);
                        set({ picked: [...next] });
                      }} />`}</td>
                  <td>${day(s(c.fields.as_of))}</td>
                  <td><span class="bk-desc" title=${`Statement line ${n(c.fields.line)}`}>${s(c.fields.description)}</span><${FlagWords} c=${c} st=${st} />${answers.length > 1 && answerWords(c, st) ? html`<div class="bk-flagline">${answerWords(c, st)}</div>` : null}</td>
                  <td class="n">${$(n(c.fields.amount))}${c.fields.foreign ? html`<div class="bk-dim">${money(n((c.fields.foreign as { amount: number }).amount))} ${(c.fields.foreign as { currency: string }).currency}</div>` : null}</td>
                  <td class="bk-dim">${inBooks ? "in the books" : ""}</td>
                </tr>`;
              })}
            </tbody>
          </table>
          ${!pending.length
            ? html`<p class="bk-note">In the books${loan.amount ? `: ${$(loan.amount)} owed to you, ${$(loan.hst)} of HST back` : ", not claimed"}. See it under <${Button} link onClick=${() => setTab("loan")}>Shareholder loan</${Button}>.</p>
                <div class="ui-actions">
                  <${Button} onClick=${takeOut}>Take out of the books</${Button}>
                  <span class="ui-why">Its loan lines are reversed. Your answer is kept, so you can change it.</span>
                </div>`
            : html`
                ${pending.some((c) => c.fields.review === "prefilled") ? html`<p class="bk-note">Filled in from your rule for ${name}. Check it, then book it.</p>` : null}
                <${Field} label="Is it the company's?" hint="Keys: B, N or P.">${(id: string) => html`<${Choice} id=${id} options=${[["yes", "Business"], ["no", "Not business"], ["part", "Partly"]] as const} value=${d.business} onPick=${(b: Answer) => set({ business: b })} />`}</${Field}>
                ${d.business === "part"
                  ? html`<${Field} label="Company's share" hint=${`${d.pct}% of ${$(pickedGross)} is ${$(Math.round((pickedGross * d.pct) / 100))} to the loan.`}>${(id: string) => html`<input id=${id} type="number" min="1" max="99" style="width:6rem" value=${d.pct} onInput=${(e: Event) => set({ pct: Number((e.target as HTMLInputElement).value) })} />`}</${Field}>`
                  : null}
                ${d.business && d.business !== "no"
                  ? html`
                      <${Field} label="What for?">${(id: string) => html`<input id=${id} placeholder="e.g. design software" value=${d.whatFor} onInput=${(e: Event) => set({ whatFor: (e.target as HTMLInputElement).value })} />`}</${Field}>
                      <${Field} label="Kind of cost" hint="Optional: how the accountant groups it.">${(id: string) => html`<input id=${id} placeholder="e.g. Software" value=${d.expense} onInput=${(e: Event) => set({ expense: (e.target as HTMLInputElement).value })} />`}</${Field}>
                      ${needsTax
                        ? html`<${Field} label="Tax on the receipt" hint="Not sure? Find the receipt first: no HST can be claimed back without it.">${(id: string) => html`<select id=${id} value=${d.hst} onChange=${(e: Event) => set({ hst: (e.target as HTMLSelectElement).value })}>${TAX.map(([v, l]) => html`<option value=${v} disabled=${v === ""}>${l}</option>`)}</select>`}</${Field}>`
                        : html`<${Field} label="Tax on the receipt">${() => html`<span class="bk-dim">None to claim: made before your HST registration.</span>`}</${Field}>`}`
                  : null}
                ${d.business
                  ? html`<${Field} label="Next time">${(id: string) => html`<label><input id=${id} type="checkbox" checked=${remember} onChange=${(e: Event) => set({ remember: (e.target as HTMLInputElement).checked })} /> Fill this in for ${name}'s next charges</label>`}</${Field}>`
                  : null}
                <div class="ui-actions">
                  <${Button} primary disabled=${!!why} onClick=${save}>Put in the books${outOf(chosen.length)}</${Button}>
                  ${refused ? html`<span class="ui-why bad" role="alert">${refused}</span>` : why ? html`<span class="ui-why">${why}</span>` : null}
                </div>`}
        </div>
      </${Row}>`;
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
        <p class="bk-lead" title="HST claimed back is an input tax credit. A wrong line is reversed by a new one, never deleted.">What the company owes you for business costs you paid yourself. No interest, and you can be repaid at any time. The company claims back the HST on costs made after it registered.</p>
        <div class="bk-tot">
          <span><b>${$(owed)}</b><span class="bk-dim">owed to you</span></span>
          <span><b>${$(hst)}</b><span class="bk-dim">HST to claim back</span></span>
          <span><b class=${check.ok ? "bk-ok" : "bk-bad"}>${check.ok ? "✓ ties out" : "✗ doesn't tie out"}</b><span class="bk-dim">${check.ok ? "the loan matches the confirmed charges" : `loan ${$(check.entries)}, confirmed charges ${$(check.charges)}`}</span></span>
          ${toCheck ? html`<span><b class="bk-bad">${toCheck}</b><span class="bk-dim">receipts with HST not known yet. None is claimed on them.</span></span>` : null}
        </div>
        ${!data.entries.length ? html`<p class="bk-dim">Nothing owed yet. Confirm charges under Review.</p>` : null}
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
                    ? html`<span><input placeholder="Why?" value=${why[e.id] ?? ""} onInput=${(ev: Event) => setWhy({ ...why, [e.id]: (ev.target as HTMLInputElement).value })} /> <button class="go" disabled=${!(why[e.id] ?? "").trim()} onClick=${async () => (await act("books.reverse", { entry: e.id, why: why[e.id]!.trim() }, `reversed a loan line in the Books view: ${why[e.id]!.trim()}`, () => "Reversed. Its charge is back under Review, in Needs you: answer it again and confirm it.")) && setAsking(undefined)}>Reverse</button></span>`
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
        <p class="bk-lead">Import a statement's text. If its lines don't add up to the statement's totals, nothing is imported, and you see by how much.</p>
        <details class="bk-dim"><summary>How to get the text from a PDF</summary><code>python -c "import pypdf,sys; print('\\n'.join(p.extract_text() for p in pypdf.PdfReader(sys.argv[1]).pages))" statement.pdf > statement.txt</code></details>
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
          () => "Kept. New charges that match it come filled in. Charges already in stay as they are.",
        );
      return html`<div>
        <h2>Vendor rules</h2>
        <p class="bk-lead">A rule finds a vendor's charges by words in their description, and fills in your usual answer. Pick “Ask each time” for a vendor that sells you both business and personal things.</p>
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
                <td><button class="bk-chip" onClick=${() => act("books.rule", { id: r.id, pattern: s(r.fields.pattern), business: s(r.fields.business) || "ask", ...(r.fields.business === "part" ? { business_pct: n(r.fields.business_pct) } : {}), retire: true }, "retired a vendor rule in the Books view", () => "Retired. It fills in nothing from now on.")}>Retire</button></td>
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
        <p class="bk-lead">The dates the books need. Charges from before incorporation are flagged for the accountant. Charges from before the GST/HST registration claim no HST back.</p>
        <div class="bk-field"><label>Incorporated on</label><input type="date" value=${inc} onInput=${(e: Event) => setInc((e.target as HTMLInputElement).value)} /></div>
        <div class="bk-field"><label>GST/HST registration took effect on</label><input type="date" value=${reg} onInput=${(e: Event) => setReg((e.target as HTMLInputElement).value)} /></div>
        <div class="bk-field"><label>Year end (MM-DD)</label><input value=${end} onInput=${(e: Event) => setEnd((e.target as HTMLInputElement).value)} /></div>
        <button class="go" disabled=${!inc || !reg} onClick=${() => act("books.setup", { incorporated_on: inc, hst_registered_on: reg, year_end: end }, "set the company's dates in the Books view", () => "Kept.")}>Keep</button>
      </div>`;
    };

    addUi(ctx);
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
