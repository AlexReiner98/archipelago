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
} as const;
/** The books' one kind of link: from an entry to the entry it takes back. */
export const REVERSES = "reverses";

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
