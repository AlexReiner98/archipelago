/**
 * What each chart of the view Business shows, worked out from the books'
 * items: plain functions, items in, figures out, so the page and the tests
 * compute the same thing. Every figure keeps the ids of the items behind
 * it, so a click can list them. Amounts are cents.
 *
 * Read only: nothing here writes. The books' own rules (the company's
 * share of a charge, the HST in it) come from plugins/books/review.ts, so a
 * figure here and the books never disagree.
 */
import type { Id, Json } from "../../spec/common.ts";
import type { Item } from "../../spec/graph.ts";
import { entryFor, T, type Answer, type Settings } from "../books/review.ts";

const s = (v: Json | undefined) => (typeof v === "string" ? v : "");
const n = (v: Json | undefined) => (typeof v === "number" ? v : 0);

/** A month, `YYYY-MM`. */
export type Month = string;
export const monthOf = (day: string): Month => day.slice(0, 7);
/** The month after m. */
export function nextMonth(m: Month): Month {
  const [y, k] = m.split("-").map(Number) as [number, number];
  return k === 12 ? `${y + 1}-01` : `${y}-${String(k + 1).padStart(2, "0")}`;
}
/** Every month from a to b, both in. */
export function monthsFrom(a: Month, b: Month): Month[] {
  const out: Month[] = [];
  for (let m = a; m <= b && out.length < 600; m = nextMonth(m)) out.push(m);
  return out;
}

/** Which months the figures cover. */
export type Range = "year" | "twelve" | "all";
export const RANGES: [Range, string][] = [["year", "This year"], ["twelve", "Last 12 months"], ["all", "Everything"]];

/** The books, as the view reads them. */
export interface Books {
  settings?: Item;
  statements: Item[];
  charges: Item[];
  entries: Item[];
}

export const settingsOf = (i?: Item): Settings => ({ incorporated_on: s(i?.fields.incorporated_on) || undefined, hst_registered_on: s(i?.fields.hst_registered_on) || undefined });

/**
 * The months a range covers, ending with the newest month in the books.
 * "This year" is the company's year, from its year end (MM-DD, 12-31 when
 * not set): the year that holds the newest month.
 */
export function spanOf(b: Books, range: Range): { from: Month; to: Month } | undefined {
  const days = [...b.statements.map((x) => s(x.fields.period_to)), ...b.charges.map((c) => s(c.fields.as_of))].filter(Boolean).sort();
  if (!days.length) return undefined;
  const first = monthOf(days[0]!);
  const to = monthOf(days[days.length - 1]!);
  if (range === "all") return { from: first, to };
  if (range === "twelve") {
    const [y, k] = to.split("-").map(Number) as [number, number];
    const from = k === 12 ? `${y}-01` : `${y - 1}-${String(k + 1).padStart(2, "0")}`;
    return { from: from < first ? first : from, to };
  }
  const end = /^\d{2}-\d{2}$/.test(s(b.settings?.fields.year_end)) ? s(b.settings?.fields.year_end) : "12-31";
  const endMonth = Number(end.slice(0, 2));
  const [y, k] = to.split("-").map(Number) as [number, number];
  // The year ends in endMonth: of this calendar year if `to` is on or before it, else of the next.
  const endYear = k <= endMonth ? y : y + 1;
  const startMonth = endMonth === 12 ? 1 : endMonth + 1;
  const startYear = endMonth === 12 ? endYear : endYear - 1;
  const from = `${startYear}-${String(startMonth).padStart(2, "0")}`;
  return { from: from < first ? first : from, to };
}

const inWindow = (w: { from: Month; to: Month }) => (day: string) => {
  const m = monthOf(day);
  return m >= w.from && m <= w.to;
};

/** A figure and the items behind it. */
export interface Figure {
  /** Stable, for a conversation about it: `<chart>:<key>`. */
  key: string;
  /** What it is, in words: "March 2026", "Software". */
  label: string;
  value: number;
  ids: Id[];
}

/** Whether a charge is the company's account (a bank account) rather than the owner's own card. */
const company = (c: Item) => c.fields.paid_by === "company";
/** Not yet answered, or answered and not yet in the books. */
const open = (c: Item) => c.fields.review !== "confirmed" && c.fields.review !== "none";

/**
 * Cash in the bank at each month's end: the closing balance of each
 * company account's statement that ends in that month, added across
 * accounts. A month an account has no statement for is left out (`gap`),
 * never guessed.
 */
export function cash(b: Books, w: { from: Month; to: Month }): (Figure & { month: Month; gap: boolean })[] {
  const bank = b.statements.filter((x) => x.fields.paid_by === "company" && x.fields.status !== "superseded");
  const accounts = [...new Set(bank.map((x) => s(x.fields.account)))];
  return monthsFrom(w.from, w.to).map((m) => {
    let value = 0;
    const ids: Id[] = [];
    let have = 0;
    for (const a of accounts) {
      const last = bank
        .filter((x) => s(x.fields.account) === a && monthOf(s(x.fields.period_to)) === m)
        .sort((x, y) => s(x.fields.period_to).localeCompare(s(y.fields.period_to)))
        .pop();
      if (!last) continue;
      const st = last.fields.stated as Record<string, Json> | undefined;
      value += n(st?.closing);
      ids.push(last.id);
      have++;
    }
    return { key: `cash:${m}`, label: monthWords(m), month: m, value, ids, gap: have < accounts.length };
  });
}

/**
 * Money into and out of the company's bank accounts, month by month. A
 * month a bank statement is missing for is a gap: its figures are short.
 */
export function inOut(b: Books, w: { from: Month; to: Month }): { month: Month; in: Figure; out: Figure; gap: boolean }[] {
  const bank = new Set(b.statements.filter((x) => x.fields.paid_by === "company").map((x) => s(x.fields.account)));
  const short = new Set(missing(b).filter((g) => bank.has(g.account)).map((g) => g.month));
  const by = new Map<Month, { in: Figure; out: Figure }>();
  for (const m of monthsFrom(w.from, w.to)) by.set(m, { in: { key: `in:${m}`, label: monthWords(m), value: 0, ids: [] }, out: { key: `out:${m}`, label: monthWords(m), value: 0, ids: [] } });
  for (const c of b.charges) {
    if (!company(c)) continue;
    const m = by.get(monthOf(s(c.fields.as_of)));
    if (!m) continue;
    const amt = n(c.fields.amount);
    const f = amt < 0 ? m.in : m.out;
    f.value += Math.abs(amt);
    f.ids.push(c.id);
  }
  return [...by].map(([month, f]) => ({ month, ...f, gap: short.has(month) }));
}

/** A charge's answer, for the books' rules. */
const answerOf = (c: Item) => ({ on: s(c.fields.as_of), amount: n(c.fields.amount), business: (s(c.fields.business) || undefined) as Answer | undefined, business_pct: c.fields.business_pct as number | undefined, hst_pct: typeof c.fields.hst_pct === "number" ? c.fields.hst_pct : undefined });

/** The company's cost in a charge put in the books: its business share, less the tax it can claim back. */
export function costOf(c: Item, st: Settings): number {
  const e = entryFor(answerOf(c), st);
  return e.amount - e.hst;
}

/** The charges that count as the company's costs: in the books, a business share, money out. */
const costs = (b: Books, w: { from: Month; to: Month }) => b.charges.filter((c) => c.fields.review === "confirmed" && (c.fields.business === "yes" || c.fields.business === "part") && n(c.fields.amount) > 0 && inWindow(w)(s(c.fields.as_of)));

/** What a kind of cost is called when nobody said. */
export const UNSORTED = "Not sorted yet";

/**
 * Costs ranked: by kind of cost or by vendor, largest first. Past `top`,
 * the rest are one "Everything else" bar, so no list runs long.
 */
export function ranked(b: Books, w: { from: Month; to: Month }, by: "kind" | "vendor", top = 7): Figure[] {
  const st = settingsOf(b.settings);
  const sums = new Map<string, Figure>();
  for (const c of costs(b, w)) {
    const name = by === "kind" ? s(c.fields.expense) || UNSORTED : nameOf(s(c.fields.vendor) || s(c.fields.description));
    const f = sums.get(name) ?? { key: `${by}:${name}`, label: name, value: 0, ids: [] };
    f.value += costOf(c, st);
    f.ids.push(c.id);
    sums.set(name, f);
  }
  const all = [...sums.values()].sort((a, z) => z.value - a.value || a.label.localeCompare(z.label));
  if (all.length <= top + 1) return all;
  const rest = all.slice(top);
  return [...all.slice(0, top), { key: `${by}:*rest`, label: `Everything else (${rest.length})`, value: rest.reduce((a, f) => a + f.value, 0), ids: rest.flatMap((f) => f.ids) }];
}

/** The company's costs month by month. */
export function costsByMonth(b: Books, w: { from: Month; to: Month }): (Figure & { month: Month })[] {
  const st = settingsOf(b.settings);
  const by = new Map(monthsFrom(w.from, w.to).map((m) => [m, { key: `cost:${m}`, label: monthWords(m), month: m, value: 0, ids: [] as Id[] }]));
  for (const c of costs(b, w)) {
    const f = by.get(monthOf(s(c.fields.as_of)));
    if (!f) continue;
    f.value += costOf(c, st);
    f.ids.push(c.id);
  }
  return [...by.values()];
}

/**
 * What the company owes the owner at each month's end: every loan entry
 * up to it, reversals included, so the line ends at what is owed now.
 */
export function owed(b: Books, w: { from: Month; to: Month }): (Figure & { month: Month })[] {
  const es = [...b.entries].sort((a, z) => s(a.fields.as_of).localeCompare(s(z.fields.as_of)));
  let k = 0, total = 0;
  const before: Id[] = [];
  for (; k < es.length && monthOf(s(es[k]!.fields.as_of)) < w.from; k++) total += n(es[k]!.fields.amount), before.push(es[k]!.id);
  return monthsFrom(w.from, w.to).map((m) => {
    const ids: Id[] = [];
    for (; k < es.length && monthOf(s(es[k]!.fields.as_of)) <= m; k++) total += n(es[k]!.fields.amount), ids.push(es[k]!.id);
    return { key: `owed:${m}`, label: monthWords(m), month: m, value: total, ids };
  });
}

/** The headline figures. */
export interface Totals {
  cash?: Figure;
  costs: Figure;
  owed: Figure;
  taxBack: Figure;
  /** Charges in the range still to answer or to put in the books: the figures may change. */
  toAnswer: Figure;
}
export function totals(b: Books, w: { from: Month; to: Month }): Totals {
  const c = cash(b, w).filter((f) => f.ids.length);
  const months = costsByMonth(b, w);
  const o = owed(b, w);
  const es = b.entries.filter((e) => inWindow(w)(s(e.fields.as_of)));
  const pending = b.charges.filter((x) => open(x) && inWindow(w)(s(x.fields.as_of)));
  return {
    ...(c.length ? { cash: { ...c[c.length - 1]!, key: "total:cash" } } : {}),
    costs: { key: "total:costs", label: "Costs", value: months.reduce((a, f) => a + f.value, 0), ids: months.flatMap((f) => f.ids) },
    owed: { key: "total:owed", label: "Owed to you", value: o.length ? o[o.length - 1]!.value : 0, ids: b.entries.map((e) => e.id) },
    taxBack: { key: "total:tax", label: "Tax to claim back", value: es.reduce((a, e) => a + n(e.fields.hst), 0), ids: es.map((e) => e.id) },
    toAnswer: { key: "total:open", label: "Charges to answer", value: pending.length, ids: pending.map((x) => x.id) },
  };
}

/**
 * Months a statement is missing for, per account: between an account's
 * first and last statement, a month no statement's period touches. A
 * missing month reads as a cheap one, so the view says so.
 */
export function missing(b: Books): { account: string; month: Month }[] {
  const out: { account: string; month: Month }[] = [];
  const by = new Map<string, Item[]>();
  for (const x of b.statements) if (x.fields.status !== "superseded") by.set(s(x.fields.account), [...(by.get(s(x.fields.account)) ?? []), x]);
  for (const [account, xs] of [...by].sort(([a], [z]) => a.localeCompare(z))) {
    const spans = xs.map((x) => [monthOf(s(x.fields.period_from)), monthOf(s(x.fields.period_to))] as const).filter(([a, z]) => a && z);
    if (!spans.length) continue;
    const first = spans.map(([a]) => a).sort()[0]!;
    const last = spans.map(([, z]) => z).sort().pop()!;
    for (const m of monthsFrom(first, last)) if (!spans.some(([a, z]) => a <= m && m <= z)) out.push({ account, month: m });
  }
  return out;
}

/** "2026-03" → "March 2026". */
export function monthWords(m: Month, short = false): string {
  const [y, k] = m.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(y, k - 1, 15)).toLocaleDateString("en-CA", { month: short ? "short" : "long", year: "numeric", timeZone: "UTC" });
}

/** A statement's shouted vendor name, as a person writes it: "SAMPLE CLOUD HOSTING" → "Sample Cloud Hosting". */
export const nameOf = (v: string) => v.toLowerCase().replace(/(^|[\s\-/&(])([a-z])/g, (_, a: string, b: string) => a + b.toUpperCase());

/** Cents in dollars, as a person reads them: $1,234.56; `round` drops the cents: $1,235. */
export function dollars(c: number, round = false): string {
  const v = Math.abs(c) / 100;
  const t = v.toLocaleString("en-CA", { minimumFractionDigits: round ? 0 : 2, maximumFractionDigits: round ? 0 : 2 });
  return `${c < 0 ? "−" : ""}$${t}`;
}

/** Compact, for an axis: $900, $12K, $1.2M. */
export function compact(c: number): string {
  const v = Math.abs(c) / 100;
  const sign = c < 0 ? "−" : "";
  if (v >= 1e6) return `${sign}$${+(v / 1e6).toFixed(1)}M`;
  if (v >= 1e4) return `${sign}$${Math.round(v / 1e3)}K`;
  return `${sign}$${Math.round(v).toLocaleString("en-CA")}`;
}

/** Clean axis ticks from 0 (or below) to past the largest value. */
export function ticks(max: number, min = 0, count = 4): number[] {
  const span = Math.max(max - min, 1);
  const raw = span / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((k) => k * mag).find((k) => k >= raw)!;
  const lo = Math.floor(min / step) * step;
  const out: number[] = [];
  for (let v = lo; v < max + step && out.length < 12; v += step) out.push(v);
  return out;
}

export { T };

/** The dashboard's own flavours: a conversation about a figure, and a reply in it (index.ts defines them). */
export const TALK = "books_talk";
export const NOTE = "books_note";
