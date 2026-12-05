/**
 * The books' rules, pure, so the server's actions and the page's view work
 * them out the same way: which vendor rule a charge falls under, the
 * business share of a charge, the HST in it that can be claimed back, and
 * the flags its date gets from the company's dates. No dates or rates are
 * written here: they are the map's (the settings item).
 */

/** The books' flavours of record, by what each is. */
export const T = {
  settings: "books_settings",
  statement: "books_statement",
  charge: "books_charge",
  rule: "books_rule",
  entry: "books_entry",
  invoice: "books_invoice",
} as const;
/** The books' kinds of link: from an entry to the entry it takes back, and from an invoice to a deposit that paid it. */
export const REVERSES = "reverses";
export const PAID_BY_LINK = "paid_by";

/** Where an invoice stands: sent (and not paid in full), paid, or written off. */
export const INVOICE_STATES = ["sent", "paid", "written_off"] as const;
export type InvoiceState = (typeof INVOICE_STATES)[number];

/** An invoice as a reader needs it. Amounts are cents. */
export interface Invoice {
  id: string;
  /** Who it was sent to. */
  client: string;
  /** What it is for. */
  what_for: string;
  /** The number on the invoice, if it has one. */
  number?: string;
  /** The day it was sent, YYYY-MM-DD. */
  sent_on: string;
  /** The day it is due, YYYY-MM-DD. */
  due_on: string;
  /** Before tax. */
  amount: number;
  /** The GST/HST charged on it. */
  hst: number;
  /** amount + hst: what the client owes. */
  total: number;
  /** What has come in for it so far, from the deposits matched to it. */
  paid: number;
  /** total − paid, or 0 once written off. */
  owing: number;
  state: InvoiceState;
  /** The last day a deposit for it came in. */
  paid_on?: string;
  /** For a write-off: why. */
  why?: string;
}

/** An invoice item's fields as an Invoice (any object with an id and fields will do). */
export function invoiceOf(i: { id: string; fields: Record<string, unknown> }): Invoice {
  const f = i.fields;
  const t = (v: unknown) => (typeof v === "string" ? v : "");
  const c = (v: unknown) => (typeof v === "number" ? v : 0);
  const state = (INVOICE_STATES as readonly string[]).includes(t(f.state)) ? (t(f.state) as InvoiceState) : "sent";
  const amount = c(f.amount), hst = c(f.hst);
  const total = typeof f.total === "number" ? f.total : amount + hst;
  const paid = c(f.paid);
  return {
    id: i.id,
    client: t(f.client),
    what_for: t(f.what_for),
    ...(t(f.number) ? { number: t(f.number) } : {}),
    sent_on: t(f.sent_on),
    due_on: t(f.due_on),
    amount,
    hst,
    total,
    paid,
    owing: state === "written_off" ? 0 : Math.max(0, total - paid),
    state,
    ...(t(f.paid_on) ? { paid_on: t(f.paid_on) } : {}),
    ...(t(f.why) ? { why: t(f.why) } : {}),
  };
}

/** Where an invoice stands on `today` (YYYY-MM-DD), for a person: not paid, overdue (past its due day), paid, or written off. */
export type InvoiceStand = "overdue" | "unpaid" | "paid" | "written_off";
export function invoiceStand(v: Invoice, today: string): InvoiceStand {
  if (v.state === "paid" || v.state === "written_off") return v.state;
  return v.due_on && v.due_on < today ? "overdue" : "unpaid";
}

/** The company's dates and rate, as the settings item holds them. */
export interface Settings {
  /** The day the company was incorporated, YYYY-MM-DD. */
  incorporated_on?: string;
  /** The day its GST/HST registration took effect, YYYY-MM-DD. */
  hst_registered_on?: string;
}

/** A vendor rule's fields. */
export interface Rule {
  id?: string;
  /** Matched, case ignored, anywhere in a charge's description. */
  pattern: string;
  /** The name the charges are grouped under. */
  vendor?: string;
  /** What kind of cost (Software, Hosting, Domains). */
  expense?: string;
  /** `ask`: the vendor's charges need a person each time (a shop that sells everything). */
  business: "yes" | "no" | "part" | "ask";
  business_pct?: number;
  what_for?: string;
  /** Where its receipts are found. */
  receipt?: string;
  /** The GST/HST its receipts show, percent: 13, 5, 0. Absent: not known yet. */
  hst_pct?: number;
}

export type Answer = "yes" | "no" | "part";

/** The rule a description falls under: the longest pattern found in it, so a narrower rule wins. */
export function ruleFor<R extends Pick<Rule, "pattern">>(rules: R[], description: string): R | undefined {
  const d = description.toLowerCase();
  let best: R | undefined;
  for (const r of rules) {
    const p = r.pattern.trim().toLowerCase();
    if (p && d.includes(p) && (!best || p.length > best.pattern.trim().length)) best = r;
  }
  return best;
}

/** The percent of a charge that is the company's. */
export function pctOf(business: Answer | undefined, pct?: number): number {
  return business === "yes" ? 100 : business === "part" ? Math.max(0, Math.min(100, pct ?? 0)) : 0;
}

/** The business share of `amount` cents, to the cent. */
export function shareOf(amount: number, business: Answer | undefined, pct?: number): number {
  return Math.round((amount * pctOf(business, pct)) / 100);
}

/** The GST/HST inside a tax-included amount at `rate` percent: 113.00 at 13 → 13.00. */
export function taxIn(gross: number, rate: number): number {
  return rate > 0 ? Math.round((gross * rate) / (100 + rate)) : 0;
}

export interface Flags {
  before_incorporation: boolean;
  before_hst: boolean;
}

/** Whether a charge made on `on` came before the company, or before its HST registration. */
export function flagsFor(on: string, s: Settings): Flags {
  return {
    before_incorporation: !!s.incorporated_on && on < s.incorporated_on,
    before_hst: !!s.hst_registered_on && on < s.hst_registered_on,
  };
}

/** What a confirmed charge owes the owner, and the HST in it that can be claimed. */
export interface EntryAmounts extends Flags {
  /** The business share, tax included: what the company owes the owner. */
  amount: number;
  /** The GST/HST in it that can be claimed back (an input tax credit). */
  hst: number;
  /** amount − hst: the cost itself. */
  net: number;
  /** The receipt's tax isn't known: nothing claimed until it is. */
  hst_check: boolean;
}

/**
 * The entry for a charge. HST is claimed only on a charge made on or after
 * the registration, by the company, from a vendor whose receipts show it.
 */
export function entryFor(c: { on: string; amount: number; business?: Answer; business_pct?: number; hst_pct?: number }, s: Settings): EntryAmounts {
  const flags = flagsFor(c.on, s);
  const amount = shareOf(c.amount, c.business, c.business_pct);
  const known = typeof c.hst_pct === "number";
  const may = !flags.before_hst && !flags.before_incorporation;
  const hst = known && may ? taxIn(amount, c.hst_pct!) : 0;
  return { amount, hst, net: amount - hst, hst_check: !known && may && amount !== 0, ...flags };
}
