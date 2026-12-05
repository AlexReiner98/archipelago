/**
 * The Books view's Sales tab: one row per invoice, those overdue or not
 * paid first, each with its status in words, who it is for and what, and
 * the figure. A row not paid opens to the deposits not yet matched (the one
 * that equals what is owing first) and matches one (books.paid); a deposit
 * that differs asks why (a part payment). A paid row shows its deposits, each
 * of which can be taken back (books.unpaid). Write off and bring back are
 * books.invoice. A form at the top adds an invoice. Built from sdk/ui.ts, by
 * guide/ui.md; the foot says what came of the last action, with Undo.
 */
import { h } from "preact";
import { useState } from "preact/hooks";
import htm from "htm";
import { UNDO, type ActionInvoke } from "../../spec/action.ts";
import type { Json } from "../../spec/common.ts";
import type { Item } from "../../spec/graph.ts";
import { Button, Choice, Field, Filter, Foot, Gauge, Row, Status, type Tone } from "../../sdk/ui.ts";
import { cents, money } from "./parse.ts";
import { flagsFor, invoiceOf, invoiceStand, type Invoice, type InvoiceStand, type Settings } from "./review.ts";

const html: (s: TemplateStringsArray, ...v: unknown[]) => any = (htm as unknown as { bind(f: typeof h): any }).bind(h);

const $ = (c: number) => (c < 0 ? `−$${money(-c)}` : `$${money(c)}`);
const s = (v: Json | undefined) => (typeof v === "string" ? v : "");
const n = (v: Json | undefined) => (typeof v === "number" ? v : 0);
const day = (d: string) => (d ? new Date(`${d}T12:00`).toLocaleDateString(undefined, { month: "short", day: "numeric" }) : "");
const plural = (k: number, one: string, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;
/** Today, YYYY-MM-DD, in the person's own time zone. */
const isoDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const plusDays = (iso: string, k: number) => isoDay(new Date(new Date(`${iso}T12:00`).getTime() + k * 86_400_000));

const STAND: Record<InvoiceStand, [Tone, string]> = { overdue: ["bad", "Overdue"], unpaid: ["todo", "Not paid"], paid: ["done", "Paid"], written_off: ["off", "Written off"] };
const ORDER: InvoiceStand[] = ["overdue", "unpaid", "paid", "written_off"];
type Show = "all" | "overdue" | "unpaid" | "paid";
/** The tax a person picks for an invoice, percent. */
const RATES: [string, string][] = [["13", "13% HST"], ["5", "5% GST"], ["0", "None"]];
const AMOUNT = /^\s*\$?\s*\d[\d,]*(\.\d{0,2})?\s*$/;

export interface SalesData {
  invoices: Item[];
  charges: Item[];
}
interface Last { text: string; change?: string; bad?: boolean; undone?: string }
type Run = (action: string, input: Record<string, Json>, reason: string) => Promise<{ out: any; change?: string } | { refused: string }>;

/** The Sales tab, for a view that can invoke actions. */
export function salesTab(invoke: ActionInvoke) {
  const run: Run = async (action, input, reason) => {
    const r = await invoke.invoke({ action, input, authority: { of: "human", basis: "the Books view" }, reason });
    return r.ok ? { out: r.output, ...(r.change ? { change: r.change } : {}) } : { refused: r.refused.message };
  };

  /** The form that adds an invoice; kept while the person looks elsewhere. */
  interface Draft { client: string; whatFor: string; number: string; sent: string; due: string; amount: string; rate: string }
  const blank = (): Draft => {
    const today = isoDay(new Date());
    return { client: "", whatFor: "", number: "", sent: today, due: plusDays(today, 30), amount: "", rate: "13" };
  };

  const Add = ({ st, draft, setDraft, onAdded, onCancel }: { st: Settings; draft: Draft; setDraft: (d: Draft) => void; onAdded: (l: Last, id: string) => void; onCancel: () => void }) => {
    const [refused, setRefused] = useState("");
    const set = (k: keyof Draft) => (e: Event) => setDraft({ ...draft, [k]: (e.target as HTMLInputElement).value });
    const f = flagsFor(draft.sent, st);
    const noTax = f.before_hst || f.before_incorporation;
    const amount = AMOUNT.test(draft.amount) ? cents(draft.amount.replace(/\$/g, "")) : NaN;
    const hst = noTax || !(amount > 0) ? 0 : Math.round((amount * Number(draft.rate)) / 100);
    const why = !draft.client.trim() ? "Say who it is for." : !draft.whatFor.trim() ? "Say what it is for." : !draft.sent || !draft.due ? "Give both days." : draft.due < draft.sent ? "It can't be due before it was sent." : !(amount > 0) ? "Give the amount before tax." : "";
    const save = async () => {
      if (why) return;
      const got = await run("books.invoice", { client: draft.client.trim(), what_for: draft.whatFor.trim(), ...(draft.number.trim() ? { number: draft.number.trim() } : {}), sent_on: draft.sent, due_on: draft.due, amount, hst }, `added an invoice to ${draft.client.trim()} in the Books view`);
      if ("refused" in got) return setRefused(got.refused);
      onAdded({ text: `Invoice to ${draft.client.trim()} added: ${$(amount + hst)}, due ${day(draft.due)}.`, change: got.change, undone: "Undone: the invoice is gone again." }, (got.out as { id: string }).id);
    };
    return html`<div class="ui-row open"><div class="ui-row-body" onKeyDown=${(e: KeyboardEvent) => (e.key === "Enter" && (e.target as HTMLElement).tagName === "INPUT" ? (e.preventDefault(), save()) : e.key === "Escape" ? onCancel() : null)}>
      <${Field} label="Who is it for?">${(id: string) => html`<input id=${id} placeholder="e.g. Sample Studio Ltd." value=${draft.client} onInput=${set("client")} />`}</${Field}>
      <${Field} label="What for?">${(id: string) => html`<input id=${id} placeholder="e.g. design review, March" value=${draft.whatFor} onInput=${set("whatFor")} />`}</${Field}>
      <${Field} label="Invoice number" hint="Optional.">${(id: string) => html`<input id=${id} style="width:8rem" value=${draft.number} onInput=${set("number")} />`}</${Field}>
      <${Field} label="Sent on">${(id: string) => html`<input id=${id} type="date" value=${draft.sent} onInput=${set("sent")} />`}</${Field}>
      <${Field} label="Due on">${(id: string) => html`<input id=${id} type="date" value=${draft.due} onInput=${set("due")} />`}</${Field}>
      <${Field} label="Amount before tax">${(id: string) => html`<input id=${id} inputmode="decimal" placeholder="0.00" style="width:8rem" value=${draft.amount} onInput=${set("amount")} />`}</${Field}>
      ${noTax
        ? html`<${Field} label="Tax charged">${() => html`<span class="bk-dim">None: sent before your HST registration.</span>`}</${Field}>`
        : html`<${Field} label="Tax charged" hint=${amount > 0 ? `${$(hst)} tax, ${$(amount + hst)} in all.` : undefined}>${(id: string) => html`<${Choice} id=${id} options=${RATES} value=${draft.rate} onPick=${(r: string) => setDraft({ ...draft, rate: r })} />`}</${Field}>`}
      <div class="ui-actions">
        <${Button} primary disabled=${!!why} onClick=${save}>Add invoice</${Button}>
        <${Button} link onClick=${onCancel}>Cancel</${Button}>
        ${refused ? html`<span class="ui-why bad" role="alert">${refused}</span>` : why ? html`<span class="ui-why">${why}</span>` : null}
      </div>
    </div></div>`;
  };

  const Sale = ({ v, stand, wide, deposits, matched, open, flash, primary, onToggle, done, setTab }: {
    v: Invoice; stand: InvoiceStand; wide: boolean; deposits: Item[]; matched: Item[]; open: boolean; flash: boolean; primary: boolean; onToggle: () => void;
    done: (l: Last, next?: boolean) => void; setTab: (t: string) => void;
  }) => {
    // The deposit that equals what is owing comes first, then the nearest after the invoice was sent.
    const offered = [...deposits].sort((a, b) => Number(-n(b.fields.amount) === v.owing) - Number(-n(a.fields.amount) === v.owing) || Number(s(a.fields.as_of) < v.sent_on) - Number(s(b.fields.as_of) < v.sent_on) || s(a.fields.as_of).localeCompare(s(b.fields.as_of)));
    const [pick, setPick] = useState<string>();
    const [why, setWhy] = useState("");
    const [writing, setWriting] = useState(false);
    const [offWhy, setOffWhy] = useState("");
    const [refused, setRefused] = useState("");
    const dep = offered.find((d) => d.id === pick) ?? offered[0];
    const got = dep ? -n(dep.fields.amount) : 0;
    const differs = !!dep && got !== v.owing;
    const blocked = !dep ? "No deposit to match yet." : differs && !why.trim() ? "Say why the deposit differs." : "";
    const name = v.client;
    const act = async (action: string, input: Record<string, Json>, reason: string, text: string, undone: string, next = false) => {
      const r = await run(action, input, reason);
      if ("refused" in r) return setRefused(r.refused);
      setRefused("");
      done({ text, change: r.change, undone }, next);
    };
    const match = () =>
      !blocked &&
      act("books.paid", { invoice: v.id, deposit: dep!.id, ...(differs ? { why: why.trim() } : {}) }, `matched a deposit to the invoice to ${name} in the Books view`,
        got >= v.owing ? `${name} has paid: ${$(got)} on ${day(s(dep!.fields.as_of))}.` : `${$(got)} in from ${name}. ${$(v.owing - got)} still to come.`,
        "Undone: the deposit is free to match again.", true);

    const answer = stand === "written_off"
      ? v.why ?? null
      : v.paid && v.owing
        ? html`${$(v.paid)} in · <span class="ui-missing">${$(v.owing)} to come</span>`
        : v.paid_on && stand === "paid" ? `Paid ${day(v.paid_on)}` : null;
    const [tone, label] = STAND[stand];
    const dueWords = stand === "overdue" ? `was due ${day(v.due_on)}` : stand === "unpaid" ? `due ${day(v.due_on)}` : `sent ${day(v.sent_on)}`;
    return html`<${Row}
      status=${html`<${Status} tone=${tone}>${label}</${Status}>`}
      title=${name}
      detail=${`${v.what_for}${v.number ? ` · no. ${v.number}` : ""} · ${dueWords}`}
      answer=${answer}
      wide=${wide}
      aside=${html`<b class=${stand === "written_off" ? "bk-dim" : ""}>${$(v.total)}</b><small>${v.hst ? `with ${$(v.hst)} tax` : "no tax"}</small>`}
      open=${open}
      flash=${flash}
      onToggle=${onToggle}
      onKeyDown=${(e: KeyboardEvent) => e.key === "Escape" && (e.preventDefault(), onToggle())}
    >
      ${matched.length
        ? html`<table class="bk-charges"><tbody>${matched.map((d) => html`<tr key=${d.id}>
            <td></td><td>${day(s(d.fields.as_of))}</td>
            <td><span class="bk-desc">${s(d.fields.description)}</span>${d.fields.match_why ? html`<div class="bk-flagline">${s(d.fields.match_why)}</div>` : null}</td>
            <td class="n">${$(-n(d.fields.amount))}</td>
            <td><${Button} link onClick=${() => act("books.unpaid", { invoice: v.id, deposit: d.id, why: "taken back in the Books view" }, `took a deposit back off the invoice to ${name} in the Books view`, `The ${day(s(d.fields.as_of))} deposit is off the invoice to ${name}, free to match again.`, `Undone: the deposit is back on the invoice to ${name}.`)}>Take back</${Button}></td>
          </tr>`)}</tbody></table>`
        : null}
      ${stand === "written_off"
        ? html`<div class="ui-actions"><${Button} onClick=${() => act("books.invoice", { id: v.id, state: "sent" }, `brought back the invoice to ${name} in the Books view`, `The invoice to ${name} is owing again.`, `Undone: it is written off again.`)}>Bring back</${Button}><span class="ui-why">It counts as owing again.</span></div>`
        : stand === "paid"
          ? null
          : html`
              ${offered.length
                ? html`
                    <${Field} label="Paid by which deposit?" hint=${differs ? `${$(got)} in, ${$(v.owing)} owing.` : got ? "It matches what is owing." : undefined}>${(id: string) => html`<select id=${id} value=${dep?.id} onChange=${(e: Event) => setPick((e.target as HTMLSelectElement).value)}>${offered.map((d) => html`<option value=${d.id}>${day(s(d.fields.as_of))} · ${$(-n(d.fields.amount))} · ${s(d.fields.description)}</option>`)}</select>`}</${Field}>
                    ${differs ? html`<${Field} label="Why does it differ?" hint="For example, a part payment, or a fee taken off.">${(id: string) => html`<input id=${id} value=${why} onInput=${(e: Event) => setWhy((e.target as HTMLInputElement).value)} />`}</${Field}>` : null}`
                : html`<p class="bk-note">No deposit is free to match. When it comes in, import that bank statement under <${Button} link onClick=${() => setTab("statements")}>Statements</${Button}>.</p>`}
              ${writing
                ? html`<${Field} label="Why write it off?" hint="It stops counting as owed. You can bring it back.">${(id: string) => html`<input id=${id} value=${offWhy} onInput=${(e: Event) => setOffWhy((e.target as HTMLInputElement).value)} />`}</${Field}>`
                : null}
              <div class="ui-actions">
                ${offered.length ? html`<${Button} primary=${primary} disabled=${!!blocked} onClick=${match}>Mark paid</${Button}>` : null}
                ${writing
                  ? html`<${Button} disabled=${!offWhy.trim()} onClick=${() => act("books.invoice", { id: v.id, state: "written_off", why: offWhy.trim() }, `wrote off the invoice to ${name} in the Books view`, `The invoice to ${name} is written off.`, "Undone: it is owing again.")}>Write off</${Button}>`
                  : html`<${Button} link onClick=${() => setWriting(true)}>Write off…</${Button}>`}
                ${refused ? html`<span class="ui-why bad" role="alert">${refused}</span>` : blocked && offered.length ? html`<span class="ui-why">${blocked}</span>` : null}
              </div>`}
    </${Row}>`;
  };

  return function Sales({ data, st, setTab }: { data: SalesData; st: Settings; setTab: (t: string) => void }) {
    const [filter, setFilter] = useState<Show>("all");
    const [opened, setOpened] = useState<string>();
    const [adding, setAdding] = useState(false);
    const [draft, setDraft] = useState<Draft>(blank);
    const [last, setLast] = useState<Last>();
    const [flash, setFlash] = useState<string>();
    const today = isoDay(new Date());
    const rows = data.invoices
      .map((item) => {
        const v = invoiceOf(item);
        return { item, v, stand: invoiceStand(v, today) };
      })
      .sort((a, b) => ORDER.indexOf(a.stand) - ORDER.indexOf(b.stand) || a.v.due_on.localeCompare(b.v.due_on));
    const free = data.charges.filter((c) => c.fields.txn === "deposit" && !c.fields.invoice);
    const byInvoice = new Map<string, Item[]>();
    for (const c of data.charges) if (c.fields.invoice) byInvoice.set(s(c.fields.invoice), [...(byInvoice.get(s(c.fields.invoice)) ?? []), c]);
    const count = (f: Show) => (f === "all" ? rows.length : rows.filter((r) => r.stand === f).length);
    const shown = rows.filter((r) => filter === "all" || r.stand === filter);
    const owed = rows.reduce((a, r) => a + r.v.owing, 0);
    const late = rows.filter((r) => r.stand === "overdue").reduce((a, r) => a + r.v.owing, 0);
    const paid = count("paid");
    const live = rows.filter((r) => r.stand !== "written_off").length;
    // With no invoice part paid, paid or written off, the answer column goes to the detail.
    const wide = !rows.some((r) => r.v.paid || r.stand === "written_off");
    const openRow = rows.find((r) => r.v.id === opened);
    const rowPrimary = !adding && !!openRow && (openRow.stand === "overdue" || openRow.stand === "unpaid") && free.length > 0;

    const undo = async () => {
      if (!last?.change) return;
      const r = await invoke.invoke({ action: UNDO, input: { change: last.change }, authority: { of: "human", basis: "the Books view" }, reason: "undid it in the Books view" });
      setLast(r.ok ? { text: last.undone ?? "Undone." } : { text: r.refused.message, bad: true });
    };
    /** A name that ends a sentence ("Sample Studio Ltd.") takes no second full stop. */
    const tidy = (l: Last): Last => ({ ...l, text: l.text.replace(/\.\./g, "."), ...(l.undone ? { undone: l.undone.replace(/\.\./g, ".") } : {}) });
    const done = (id: string) => (l: Last, next?: boolean) => {
      setLast(tidy(l));
      setFlash(id);
      if (next) setOpened(rows.find((r) => r.v.id !== id && (r.stand === "overdue" || r.stand === "unpaid") && free.length > 1)?.v.id);
    };
    const add = html`<${Add} st=${st} draft=${draft} setDraft=${setDraft} onCancel=${() => setAdding(false)} onAdded=${(l: Last, id: string) => (setLast(tidy(l)), setAdding(false), setDraft(blank()), setFlash(id), setFilter("all"))} />`;

    if (!rows.length)
      return html`<div>
        <h2>Sales</h2>
        <p class="bk-lead">No invoices yet. Add the ones you've sent, and match each to the deposit it came in on.</p>
        ${adding ? add : html`<${Button} primary onClick=${() => setAdding(true)}>Add an invoice</${Button}>`}
        ${last ? html`<${Foot}><span class=${last.bad ? "ui-why bad" : "said"}>${last.text}</span>${last.change ? html`<${Button} link onClick=${undo}>Undo</${Button}>` : null}</${Foot}>` : null}
      </div>`;

    const empty: Record<Show, string> = { all: "", overdue: "Nothing is overdue.", unpaid: "Every invoice is paid or overdue.", paid: "No invoice is paid yet. Open one to match its deposit." };
    return html`<div>
      <h2>Sales</h2>
      <p class="bk-lead">Your invoices, and whether they're paid. Open one to match it to the deposit it came in on.</p>
      ${adding ? add : null}
      <${Gauge} done=${paid} total=${live}>
        <b>${paid} of ${live}</b> invoices paid${owed ? ` · ${$(owed)} owed to you` : ""}${late ? (late === owed ? " · all of it overdue" : ` · ${$(late)} of it overdue`) : ""}
      </${Gauge}>
      <${Filter} label="Show" items=${[["all", "All", rows.length], ["overdue", "Overdue", count("overdue")], ["unpaid", "Not paid", count("unpaid")], ["paid", "Paid", paid]] as const} value=${filter} onPick=${setFilter} />
      ${shown.length ? null : html`<p class="bk-lead">${empty[filter]}</p>`}
      <div class="ui-list">
        ${shown.map((r) => html`<${Sale}
          key=${r.v.id}
          v=${r.v}
          stand=${r.stand}
          wide=${wide}
          deposits=${free}
          matched=${byInvoice.get(r.v.id) ?? []}
          open=${opened === r.v.id}
          flash=${flash === r.v.id}
          primary=${rowPrimary}
          onToggle=${() => setOpened(opened === r.v.id ? undefined : r.v.id)}
          done=${done(r.v.id)}
          setTab=${setTab}
        />`)}
      </div>
      <${Foot}>
        ${last
          ? html`<span class=${last.bad ? "ui-why bad" : "said"}>${last.text}</span>${last.change ? html`<${Button} link onClick=${undo}>Undo</${Button}>` : null}`
          : html`<span>${free.length ? `${plural(free.length, "deposit")} not matched to an invoice yet.` : owed ? "Every deposit is matched. Import the next bank statement when it comes." : "Every invoice is paid."}</span>`}
        ${adding ? null : html`<${Button} primary=${!rowPrimary} onClick=${() => (setAdding(true), setOpened(undefined))}>New invoice</${Button}>`}
      </${Foot}>
    </div>`;
  };
}
