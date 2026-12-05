/**
 * Statement text in, transactions out, and the statement's own totals to
 * check them against. Pure: no map, no files. The text is what a PDF reader
 * gives for the statement (pypdf's `extract_text`, page after page).
 *
 * Two layouts:
 *
 * - `cibc_visa`, a credit card. A charge is a line `Jan 05 Jan 07 MERCHANT
 *   CITY ON` (the day it was made, the day it posted, where), then a line
 *   `Category 25.42`, then for a charge in another currency `5.65 USD @
 *   1.42`. A payment has its amount on its own line. The check: the charges
 *   add up to the statement's "Purchases", and its credits to its "Credits"
 *   when it states them.
 * - `rbc_chequing`, a bank account. A day starts with `05 Jan`; each
 *   transaction ends in its amount, and the last of a day in the balance
 *   after it too. Which way each one went is worked out from the balances;
 *   the check: the deposits and the withdrawals add up to the statement's
 *   totals, and opening + deposits − withdrawals = closing.
 *
 * Amounts are whole cents. A positive amount is money out of the account
 * (a charge, a withdrawal); a negative one is money in (a credit, a deposit).
 * A statement whose lines don't add up to its own totals is refused, never
 * guessed at: `problems` says why, and the import doesn't happen.
 */

export type Format = "cibc_visa" | "rbc_chequing";
export const FORMATS: Format[] = ["cibc_visa", "rbc_chequing"];
export const FORMAT_NAMES: Record<Format, string> = { cibc_visa: "CIBC Visa", rbc_chequing: "RBC chequing" };

export type Kind = "charge" | "credit" | "payment" | "deposit" | "withdrawal";

/** One transaction as the statement shows it. */
export interface Line {
  /** The day it was made, YYYY-MM-DD. */
  on: string;
  /** The day it posted, when the statement says. */
  posted?: string;
  /** What the statement calls it, as written. */
  description: string;
  /** Who was paid, for grouping: read from the description as written, before its spaces are evened out. */
  vendor: string;
  /** Cents; positive is money out. */
  amount: number;
  kind: Kind;
  /** The statement's own category, when it gives one. */
  category?: string;
  /** For a charge in another currency: its amount there (cents), the currency and the rate. */
  foreign?: { amount: number; currency: string; rate: number };
  /** The line of the text it starts on, from 1: where to look on the statement. */
  line: number;
}

/** What a statement says its totals are, and what its lines add up to: cents. */
export type Totals = Partial<Record<"purchases" | "credits" | "payments" | "deposits" | "withdrawals" | "opening" | "closing", number>>;

export interface Parsed {
  format: Format;
  period: { from: string; to: string };
  lines: Line[];
  /** The totals the statement states. */
  stated: Totals;
  /** The same totals, added up from the lines. */
  parsed: Totals;
  /** Why it can't be imported; empty when every total ties out. */
  problems: string[];
  /** What was not checked, said plainly. */
  notes: string[];
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MON = "(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)\\.?";
const MONEY = "-?\\$?\\s?\\d{1,3}(?:,\\d{3})*\\.\\d{2}-?";

/** "1,234.56", "$1,234.56", "-12.00", "12.00-" → cents. */
export function cents(s: string): number {
  const t = s.replace(/[$,\s]/g, "");
  const neg = t.startsWith("-") || t.endsWith("-");
  const [whole, frac = "00"] = t.replace(/-/g, "").split(".");
  const n = Number(whole) * 100 + Number(frac.padEnd(2, "0").slice(0, 2));
  return neg ? -n : n;
}

/** Cents → "1,234.56" (with "−" when negative). */
export function money(c: number): string {
  const s = (Math.abs(c) / 100).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return c < 0 ? `−${s}` : s;
}

const month = (m: string) => MONTHS.indexOf(m.slice(0, 3).toLowerCase()) + 1;
const pad = (n: number) => String(n).padStart(2, "0");
const iso = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;

/** "January 17, 2026" → "2026-01-17". */
function longDate(s: string): string | undefined {
  const m = /([A-Za-z]+)\.?\s+(\d{1,2}),?\s+(\d{4})/.exec(s);
  if (!m || month(m[1]!) < 1) return undefined;
  return iso(Number(m[3]), month(m[1]!), Number(m[2]));
}

/**
 * The statement's period, from its first "Month d, yyyy to Month d, yyyy",
 * or "Month d to Month d, yyyy" (a card's: the first year left out, so it
 * is the last's, or the year before when the period crosses New Year).
 */
export function findPeriod(text: string): { from: string; to: string } | undefined {
  const re = /([A-Z][a-z]+)\.? (\d{1,2})(?:,? (\d{4}))?\s*(?:to|-|–|—)\s*([A-Z][a-z]+)\.? (\d{1,2}),? (\d{4})/g;
  for (const m of text.matchAll(re)) {
    const m1 = month(m[1]!), m2 = month(m[4]!);
    if (m1 < 1 || m2 < 1) continue;
    const y2 = Number(m[6]);
    const y1 = m[3] ? Number(m[3]) : m1 > m2 ? y2 - 1 : y2;
    const from = iso(y1, m1, Number(m[2])), to = iso(y2, m2, Number(m[5]));
    if (from <= to) return { from, to };
  }
  return undefined;
}

/** The year a "Jan 05" in a statement for `period` falls in. */
function yearFor(m: number, period: { from: string; to: string }): number {
  const y1 = Number(period.from.slice(0, 4)), y2 = Number(period.to.slice(0, 4));
  if (y1 === y2) return y1;
  return m >= Number(period.from.slice(5, 7)) ? y1 : y2;
}

/** Which layout the text is, or undefined when it can't tell. */
export function detect(text: string): Format | undefined {
  if (/\bCIBC\b/i.test(text) && /visa/i.test(text)) return "cibc_visa";
  if (/\bRBC\b|Royal Bank/i.test(text)) return "rbc_chequing";
  return undefined;
}

/** The first amount after a label: "Purchases $1,234.56", "Total deposits into your account + 250.00". */
function figure(text: string, label: RegExp): number | undefined {
  const re = new RegExp(`${label.source}[^\\n\\d$-]*?(?:[A-Z][a-z]+ \\d{1,2},? \\d{4})?\\s*[=+]?\\s*(${MONEY})`, "i");
  const m = re.exec(text);
  return m ? Math.abs(cents(m[1]!)) : undefined;
}

const add = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

/** What a difference between the lines and the statement likely means. */
const gap = (over: number) =>
  over > 0 ? `$${money(over)} too much (a line read twice, or one that isn't a purchase).` : `$${money(-over)} short (a line I missed).`;

/**
 * Reads a statement's text. `format` "auto" (the default) tells the two
 * apart by the bank's name. `period` is needed only when the text doesn't
 * say it.
 */
export function parseStatement(text: string, format: Format | "auto" = "auto", period?: { from: string; to: string }): Parsed {
  const f = format === "auto" ? detect(text) : format;
  const empty = (problem: string): Parsed => ({ format: f ?? "cibc_visa", period: period ?? { from: "", to: "" }, lines: [], stated: {}, parsed: {}, problems: [problem], notes: [] });
  if (!text.trim()) return empty("The statement's text is empty.");
  if (!f) return empty("I can't tell which bank this statement is from. Choose CIBC Visa or RBC chequing.");
  const p = period ?? findPeriod(text);
  if (!p) return empty("I can't find the statement's period (like “December 18, 2025 to January 17, 2026”). Give the period's first and last day.");
  return f === "cibc_visa" ? cibc(text, p) : rbc(text, p);
}

function cibc(text: string, period: { from: string; to: string }): Parsed {
  const rows = text.split(/\r?\n/);
  const lines: Line[] = [];
  const problems: string[] = [];
  const notes: string[] = [];
  const head = new RegExp(`^\\s*${MON}\\s+(\\d{1,2})\\s+${MON}\\s+(\\d{1,2})\\s+(.+?)\\s*$`, "i");
  const tail = new RegExp(`^(.*?)\\s*(${MONEY})\\s*$`);
  const fx = /^\s*(\d{1,3}(?:,\d{3})*\.\d{2})\s+([A-Z]{3})\s*@\s*(\d+(?:\.\d+)?)\**\s*$/;
  let section: "charges" | "payments" | undefined;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    if (/your payments/i.test(row)) section = "payments";
    else if (/your new charges|new charges and credits/i.test(row)) section = "charges";
    const h = head.exec(row);
    if (!h) continue;
    const at = i + 1;
    const mo = month(h[1]!), po = month(h[3]!);
    const on = iso(yearFor(mo, period), mo, Number(h[2]));
    const posted = iso(yearFor(po, period), po, Number(h[4]));
    // A mark the card puts before some descriptions (a cash-back multiplier's `Ý`) isn't part of the name.
    let description = h[5]!.replace(/^[^\x00-\x7F]\s+/, "");
    let amount: number | undefined;
    let category: string | undefined;
    let foreign: Line["foreign"];
    const fxAt = (k: number) => {
      const f = fx.exec(rows[k] ?? "");
      if (f) foreign = { amount: cents(f[1]!), currency: f[2]!, rate: Number(f[3]) };
      return !!f;
    };
    const inline = tail.exec(description);
    if (inline && inline[1]!.trim()) {
      // A payment: its amount on its own line.
      description = inline[1]!.trim();
      amount = cents(inline[2]!);
    } else {
      // A charge: the next line is its category and amount, with another currency's amount just before it or just after.
      if (fxAt(i + 1)) i++;
      const t = tail.exec(rows[i + 1] ?? "");
      if (!t) {
        problems.push(`Line ${at}: a charge with no amount after it.`);
        continue;
      }
      category = t[1]!.trim() || undefined;
      amount = cents(t[2]!);
      i++;
    }
    const line: Line = { on, posted, description: description.replace(/\s+/g, " ").trim(), vendor: vendorOf(description), amount, kind: "charge", line: at, ...(category ? { category } : {}) };
    if (!foreign && fxAt(i + 1)) i++;
    if (foreign) line.foreign = foreign;
    const payment = section === "payments" || (/\bPAYMENT\b/i.test(line.description) && !category);
    line.kind = payment ? "payment" : amount < 0 ? "credit" : "charge";
    // A payment pays the card down: money into the card account.
    if (payment && line.amount > 0) line.amount = -line.amount;
    lines.push(line);
  }
  const stated: Totals = {};
  const purchases = figure(text, /Purchases(?:\s*(?:&|and)\s*other charges)?/);
  if (purchases !== undefined) stated.purchases = purchases;
  const credits = figure(text, /(?:Other )?credits(?! and)/);
  if (credits !== undefined) stated.credits = credits;
  const charges = lines.filter((l) => l.kind === "charge");
  const refunds = lines.filter((l) => l.kind === "credit");
  const parsed: Totals = { purchases: add(charges.map((l) => l.amount)), credits: -add(refunds.map((l) => l.amount)), payments: -add(lines.filter((l) => l.kind === "payment").map((l) => l.amount)) };
  if (stated.purchases === undefined) problems.push("I can't find the statement's “Purchases” total, so I can't check the charges against it.");
  else if (stated.purchases !== parsed.purchases)
    problems.push(`The charges I read add up to $${money(parsed.purchases!)}, but the statement's Purchases are $${money(stated.purchases)}: ${gap(parsed.purchases! - stated.purchases)} Nothing was imported.`);
  if (refunds.length) {
    if (stated.credits === undefined) notes.push(`${refunds.length} credit${refunds.length > 1 ? "s" : ""} ($${money(parsed.credits!)}) not checked: the statement states no credits total.`);
    else if (stated.credits !== parsed.credits) problems.push(`The credits I read add up to $${money(parsed.credits!)}, but the statement's are $${money(stated.credits)}. Nothing was imported.`);
  }
  if (!charges.length && !refunds.length && !problems.length) problems.push("I found no charges in this text.");
  return { format: "cibc_visa", period, lines, stated, parsed, problems, notes };
}

/** Words that say which way money went, for a day the balances can't settle alone. */
const IN = /deposit|autodeposit|received|refund|payroll|transfer from|credit memo|interest paid|reversal/i;
const OUT = /purchase|payment|fee|withdrawal|transfer to|sent|bill|cheque|debit memo|service charge/i;

/**
 * The signs (+1 out, −1 in) that take `start` to `end` over `amounts`. Every
 * assignment is tried for a day of up to 16; a hint breaks a tie. Undefined
 * when none fits or more than one is left.
 */
function signs(start: number, end: number, amounts: number[], hints: (1 | -1 | 0)[]): (1 | -1)[] | "none" | "many" {
  const n = amounts.length;
  if (n > 16) return "many";
  const fits: (1 | -1)[][] = [];
  for (let mask = 0; mask < 1 << n; mask++) {
    let bal = start;
    const s: (1 | -1)[] = [];
    for (let k = 0; k < n; k++) {
      const out = (mask >> k) & 1 ? 1 : -1;
      s.push(out);
      bal -= out * amounts[k]!;
    }
    if (bal === end) fits.push(s);
  }
  if (!fits.length) return "none";
  if (fits.length === 1) return fits[0]!;
  const agree = fits.filter((s) => s.every((x, k) => hints[k] === 0 || hints[k] === x));
  return agree.length === 1 ? agree[0]! : "many";
}

function rbc(text: string, period: { from: string; to: string }): Parsed {
  const rows = text.split(/\r?\n/);
  const problems: string[] = [];
  const notes: string[] = [];
  const stated: Totals = {};
  const opening = figure(text, /opening balance(?: on)?/);
  const closing = figure(text, /closing balance(?: on)?/);
  // "Total deposits into your account", or a business account's "Total deposits & credits (3)".
  const deposits = figure(text, /total deposits(?: into your account| & credits)?(?: \(\d+\))?/);
  const withdrawals = figure(text, /total (?:withdrawals(?: from your account)?|cheques & debits)(?: \(\d+\))?/);
  if (opening !== undefined) stated.opening = opening;
  if (closing !== undefined) stated.closing = closing;
  if (deposits !== undefined) stated.deposits = deposits;
  if (withdrawals !== undefined) stated.withdrawals = withdrawals;
  const day = new RegExp(`^\\s*(\\d{1,2})\\s+${MON}\\b\\s*(.*)$`, "i");
  const amountsAtEnd = new RegExp(`^(.*?)\\s+(${MONEY})(?:\\s+(${MONEY}))?\\s*$`);
  type Row = { on: string; description: string; amount: number; balance?: number; line: number };
  const txns: Row[] = [];
  let on: string | undefined;
  let pending: { words: string[]; line: number } | undefined;
  let inTable = false;
  for (let i = 0; i < rows.length; i++) {
    let row = rows[i]!;
    if (/details of your account activity|account activity details|^\s*date\s+description/i.test(row)) inTable = true;
    if (!inTable) continue;
    const d = day.exec(row);
    if (d) {
      const m = month(d[2]!);
      on = iso(yearFor(m, period), m, Number(d[1]));
      row = d[3]!;
      pending = undefined;
    }
    if (/closing balance/i.test(row)) {
      // The table ends here: what follows (the account's fees for the period) is a note, not a transaction.
      inTable = false;
      pending = undefined;
      continue;
    }
    if (!on || !row.trim()) continue;
    if (/opening balance|balance forward/i.test(row)) {
      pending = undefined;
      continue;
    }
    const a = amountsAtEnd.exec(row);
    if (!a) {
      // A description that goes on to the next line, where its amount is.
      if (/^\s*(date|description|withdrawals|deposits|balance)\b/i.test(row) || /page \d+ of \d+/i.test(row)) continue;
      pending = pending ? { words: [...pending.words, row.trim()], line: pending.line } : { words: [row.trim()], line: i + 1 };
      continue;
    }
    const words = [...(pending?.words ?? []), a[1]!.trim()].filter(Boolean).join(" ");
    txns.push({ on, description: words.replace(/\s+/g, " "), amount: Math.abs(cents(a[2]!)), ...(a[3] ? { balance: cents(a[3]) } : {}), line: pending?.line ?? i + 1 });
    pending = undefined;
  }
  if (opening === undefined) problems.push("I can't find the statement's opening balance, so I can't tell deposits from withdrawals.");
  const lines: Line[] = [];
  let start = opening ?? 0;
  let run: Row[] = [];
  const settle = (end: number) => {
    const hints = run.map((t) => (IN.test(t.description) && !OUT.test(t.description) ? -1 : OUT.test(t.description) && !IN.test(t.description) ? 1 : 0));
    const s = signs(start, end, run.map((t) => t.amount), hints);
    if (s === "none") problems.push(`Lines ${run[0]!.line}–${run.at(-1)!.line}: no mix of deposits and withdrawals gives the balance $${money(end)}.`);
    else if (s === "many") problems.push(`Lines ${run[0]!.line}–${run.at(-1)!.line}: I can't tell which of these are deposits and which are withdrawals.`);
    else run.forEach((t, k) => lines.push({ on: t.on, description: t.description, vendor: vendorOf(t.description), amount: s[k]! * t.amount, kind: s[k] === 1 ? "withdrawal" : "deposit", line: t.line }));
    start = end;
    run = [];
  };
  for (const t of txns) {
    run.push(t);
    if (t.balance !== undefined) settle(t.balance);
  }
  if (run.length) {
    if (closing === undefined) problems.push(`Lines ${run[0]!.line}–${run.at(-1)!.line} have no balance after them, and there is no closing balance to settle them with.`);
    else settle(closing);
  }
  const parsed: Totals = {
    deposits: -add(lines.filter((l) => l.kind === "deposit").map((l) => l.amount)),
    withdrawals: add(lines.filter((l) => l.kind === "withdrawal").map((l) => l.amount)),
  };
  if (opening !== undefined) parsed.opening = opening;
  if (opening !== undefined) parsed.closing = opening + parsed.deposits! - parsed.withdrawals!;
  if (!problems.length) {
    if (deposits === undefined || withdrawals === undefined) problems.push("I can't find the statement's total deposits and total withdrawals, so I can't check the lines against them.");
    else {
      if (deposits !== parsed.deposits) problems.push(`The deposits I read add up to $${money(parsed.deposits!)}, but the statement's total is $${money(deposits)}. Nothing was imported.`);
      if (withdrawals !== parsed.withdrawals) problems.push(`The withdrawals I read add up to $${money(parsed.withdrawals!)}, but the statement's total is $${money(withdrawals)}. Nothing was imported.`);
    }
    if (closing !== undefined && parsed.closing !== closing) problems.push(`Opening $${money(opening!)} + deposits − withdrawals is $${money(parsed.closing!)}, but the closing balance is $${money(closing)}.`);
    if (!lines.length) {
      // A month with nothing in it is still a statement, kept for the month's close, when its totals say so too.
      if (deposits === 0 && withdrawals === 0 && (closing === undefined || closing === opening)) notes.push("No activity in this period.");
      else problems.push("I found no transactions in this text.");
    }
  }
  return { format: "rbc_chequing", period, lines, stated, parsed, problems, notes };
}

/**
 * The vendor a description names, for grouping: the part before a run of
 * spaces or a `*` or `#`, without numbers or a trailing province or country.
 * "SOFTWAREVENDOR*SUB123  TORONTO  ON" → "SOFTWAREVENDOR".
 */
export function vendorOf(description: string): string {
  let s = description.split(/\s{2,}/)[0]!;
  s = s.split(/[*#/]/)[0]!;
  const words = s.split(/\s+/).filter((w) => w && !/\d/.test(w));
  while (words.length > 1 && /^[A-Z]{2,3}$/.test(words.at(-1)!) && /^(ON|QC|BC|AB|MB|SK|NS|NB|NL|PE|YT|NT|NU|CA|US|USA|GB|IE|NL)$/.test(words.at(-1)!)) words.pop();
  return (words.join(" ") || description.trim()).toUpperCase();
}
