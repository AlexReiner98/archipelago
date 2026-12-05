/**
 * The books plugin, server side: a company's bookkeeping kept on the map.
 * Its first piece is the review of card and bank charges: a statement's
 * text is read and checked against the statement's own totals, each charge
 * is answered (business or not, what for), and confirmed charges paid on the
 * owner's own card become entries in the shareholder loan, what the company
 * owes the owner, with the HST that can be claimed back split out.
 *
 * Everything is a record (spec/types.md, "Fitting a new idea"), in six
 * flavours on trial: `books_settings` (the company's dates), `books_statement`
 * (a statement, its stated and parsed totals, where the document is kept),
 * `books_charge` (a line of it, `part_of` its statement), `books_rule` (a
 * vendor's usual answer), `books_entry` (a shareholder-loan entry, `about`
 * its charge) and `books_invoice` (a sales invoice, `paid_by` the deposits
 * that paid it). Two kinds of link of its own: `reverses`, from an entry to
 * the entry it takes back, and `paid_by`. Nothing is deleted: a wrong entry
 * is reversed by a new one, and the charge can then be answered again; a
 * wrong invoice is written off.
 *
 * Actions: books.setup, books.import, books.answer, books.rule,
 * books.confirm, books.reverse, books.unbook, books.invoice, books.paid,
 * books.unpaid. Every read is a page or ids.
 */
import { createHash } from "node:crypto";
import type { ActionContext, ActionRegister } from "../../spec/action.ts";
import type { Fact } from "../../spec/changeset.ts";
import type { Id, Json } from "../../spec/common.ts";
import { Refused } from "../../spec/common.ts";
import type { GraphRead, Item } from "../../spec/graph.ts";
import { LIMIT_MAX } from "../../spec/graph.ts";
import type { FieldDef, TypesDefine } from "../../spec/types.ts";
import type { Context, Plugin } from "../../runtime/core.ts";
import { newId } from "../items/index.ts";
import { FORMAT_NAMES, FORMATS, money, parseStatement, vendorOf, type Format, type Line, type Parsed } from "./parse.ts";
import { entryFor, flagsFor, invoiceOf, PAID_BY_LINK, REVERSES, ruleFor, T, type Answer, type Invoice, type InvoiceState, type Rule, type Settings } from "./review.ts";

export { REVERSES, PAID_BY_LINK, T, invoiceOf, type Invoice };
export { INVOICE_STATES, invoiceStand, type InvoiceStand, type InvoiceState } from "./review.ts";

/** Where a charge is in its review. `none`: nothing to answer (a payment to the card, a deposit). */
export const REVIEW = ["new", "prefilled", "answered", "confirmed", "none"] as const;
export type Review = (typeof REVIEW)[number];

const text = (doc: string): FieldDef => ({ kind: "text", doc });
const num = (doc: string): FieldDef => ({ kind: "number", doc });
const date = (doc: string): FieldDef => ({ kind: "date", doc });
const bool = (doc: string): FieldDef => ({ kind: "boolean", doc });
const id = (doc: string): FieldDef => ({ kind: "id", doc });
const ANSWER: FieldDef = { kind: "choice", values: ["yes", "no", "part"], doc: "Whether it is the company's: all of it, none, or a part (business_pct)." };
const PAID_BY: FieldDef = { kind: "choice", values: ["owner", "company"], doc: "Whose account paid: the owner's own card (owed to them as a shareholder loan) or the company's." };

export const FLAVOURS = [
  {
    name: T.settings,
    base: "record",
    doc: "The company's dates the books need. One per map.",
    fields: {
      incorporated_on: date("The day the company was incorporated."),
      hst_registered_on: date("The day its GST/HST registration took effect."),
      year_end: text("Its year end, MM-DD (12-31)."),
    },
  },
  {
    name: T.statement,
    base: "record",
    doc: "A bank or card statement, read and checked against its own totals.",
    fields: {
      account: text("Which account, as the person calls it."),
      format: { kind: "choice", values: [...FORMATS], doc: "Which layout it was read as." } as FieldDef,
      paid_by: PAID_BY,
      period_from: date("The statement period's first day."),
      period_to: date("The statement period's last day."),
      stated: { kind: "json", doc: "The totals the statement states, in cents: { purchases, credits, deposits, withdrawals, opening, closing }." },
      parsed: { kind: "json", doc: "The same totals added up from its lines, in cents." },
      source: text("Where the statement document is kept: a path or a name to find it by."),
      digest: text("SHA-256 of the text it was read from: the same text is never imported twice."),
      lines: num("How many transactions it has."),
    },
  },
  {
    name: T.charge,
    base: "record",
    doc: "One transaction on a statement, and its review. as_of is the day it was made.",
    fields: {
      posted: date("The day it posted."),
      description: text("What the statement calls it, as written."),
      vendor: text("Who it was paid to, for grouping."),
      amount: num("Cents; positive is money out (a charge), negative is money in (a credit, a deposit)."),
      foreign: { kind: "json", doc: "For another currency: { amount (cents), currency, rate }." },
      category: text("The statement's own category."),
      line: num("The line of the statement's text it starts on."),
      // A charge's sort is `txn`: `kind` is the record base's own field.
      txn: { kind: "choice", values: ["charge", "credit", "payment", "deposit", "withdrawal"], doc: "What sort of transaction." },
      paid_by: PAID_BY,
      statement: id("The statement it is on (also its part_of link)."),
      review: { kind: "choice", values: [...REVIEW], doc: "new: needs a person; prefilled: a vendor rule answered it, to check; answered; confirmed: in the books; none: nothing to answer." },
      business: ANSWER,
      business_pct: num("For business part: the company's percent."),
      what_for: text("What the company used it for."),
      expense: text("What kind of cost (Software, Hosting)."),
      hst_pct: num("The GST/HST its receipt shows, percent (13, 5, 0). Absent: not known."),
      rule: id("The vendor rule that pre-filled it."),
      entry: id("Its shareholder-loan entry, once confirmed."),
      invoice: id("For a deposit: the invoice it paid (also the invoice's paid_by link)."),
      match_why: text("For a deposit matched to an invoice it doesn't equal: why (a part payment)."),
    },
  },
  {
    name: T.rule,
    base: "record",
    doc: "A vendor's usual answer, so its next charges are pre-filled. Retired by status superseded.",
    fields: {
      pattern: text("Found, case ignored, anywhere in a charge's description."),
      vendor: text("The name its charges are grouped under."),
      expense: text("What kind of cost."),
      business: { kind: "choice", values: ["yes", "no", "part", "ask"], doc: "Its usual answer; ask: a person answers each charge." },
      business_pct: num("For part: the company's percent."),
      what_for: text("What the company uses it for."),
      receipt: text("Where its receipts are found."),
      hst_pct: num("The GST/HST its receipts show, percent."),
    },
  },
  {
    name: T.entry,
    base: "record",
    doc: "A shareholder-loan entry: what the company owes the owner for a charge on their own card. as_of is the charge's day; kind is owed or reversal.",
    fields: {
      amount: num("Cents owed to the owner, tax included; negative for a reversal."),
      hst: num("Cents of GST/HST in it that can be claimed back."),
      net: num("amount − hst."),
      vendor: text("Who was paid."),
      expense: text("What kind of cost."),
      what_for: text("What the company used it for."),
      charge: id("The charge it is for (also its about link)."),
      statement: id("The statement the charge is on."),
      before_incorporation: bool("The charge came before the company was incorporated."),
      before_hst: bool("The charge came before the GST/HST registration: no HST claimed."),
      hst_check: bool("The receipt's GST/HST isn't known yet: none claimed until it is."),
      reversed_by: id("The entry that reversed this one."),
      why: text("For a reversal: why."),
    },
  },
  {
    name: T.invoice,
    base: "record",
    doc: "A sales invoice: who it was sent to, what for, when, and what is owed. as_of is the day it was sent. Linked paid_by to the deposits that paid it.",
    fields: {
      client: text("Who it was sent to."),
      what_for: text("What it is for."),
      number: text("The number on the invoice."),
      sent_on: date("The day it was sent."),
      due_on: date("The day it is due."),
      amount: num("Cents before tax."),
      hst: num("Cents of GST/HST charged on it."),
      total: num("amount + hst: what the client owes."),
      paid: num("Cents that have come in for it, from the deposits matched to it."),
      paid_on: date("The day the last deposit for it came in."),
      state: { kind: "choice", values: ["sent", "paid", "written_off"], doc: "sent: not paid in full yet; paid; written_off: not to be collected (sent by mistake, or never paid)." },
      why: text("For a write-off: why."),
    },
  },
];

const refuse = (code: string, message: string, detail?: Json): never => {
  throw new Refused({ code: `books.${code}`, message, by: { plugin: "books" }, ...(detail !== undefined ? { detail } : {}) });
};

/** A new item's facts. */
function make(type: string, title: string, fields: Record<string, Json | undefined>): { id: Id; facts: Fact[] } {
  const id = newId();
  // Each field once: a status given in fields replaces the default, or undo would retract it twice.
  const all: Record<string, Json | undefined> = { type, title, status: "current", ...fields };
  const facts: Fact[] = [];
  for (const [k, v] of Object.entries(all)) if (v !== undefined && v !== null) facts.push(["+", id, k, v]);
  return { id, facts };
}
/** A link's facts. */
function link(kind: string, from: Id, to: Id): Fact[] {
  const id = newId();
  return [["+", id, "type", kind], ["+", id, "from", from], ["+", id, "to", to]];
}
/** Facts that set fields on an item as it is now; `null` clears. */
function set(item: Item, fields: Record<string, Json | undefined>): Fact[] {
  const facts: Fact[] = [];
  for (const [k, v] of Object.entries(fields)) {
    if (v === undefined) continue;
    const old = item.fields[k];
    if (JSON.stringify(old) === JSON.stringify(v ?? undefined)) continue;
    if (old !== undefined) facts.push(["-", item.id, k, old]);
    if (v !== null) facts.push(["+", item.id, k, v]);
    if (v === null) delete item.fields[k];
    else item.fields[k] = v;
  }
  return facts;
}

const str = (v: Json | undefined) => (typeof v === "string" ? v : undefined);
const numOf = (v: Json | undefined) => (typeof v === "number" ? v : undefined);
const isDate = (s: unknown) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));

/** Reads every item of a type, a bounded page at a time, up to `most`. */
export async function every(graph: GraphRead, type: string, most = 20_000): Promise<Item[]> {
  const out: Item[] = [];
  let after: string | undefined;
  do {
    const page = await graph.of(type, { limit: LIMIT_MAX, ...(after ? { after } : {}) });
    out.push(...page.items);
    after = page.next;
  } while (after && out.length < most);
  return out;
}

/** A rule item's fields as a Rule. */
export function ruleOf(i: Item): Rule {
  const f = i.fields;
  return {
    id: i.id,
    pattern: str(f.pattern) ?? "",
    vendor: str(f.vendor),
    expense: str(f.expense),
    business: (str(f.business) as Rule["business"]) ?? "ask",
    business_pct: numOf(f.business_pct),
    what_for: str(f.what_for),
    receipt: str(f.receipt),
    hst_pct: numOf(f.hst_pct),
  };
}

/** What a charge's review answer is now. */
const answerOf = (c: Item) => ({
  on: str(c.fields.as_of) ?? "",
  amount: numOf(c.fields.amount) ?? 0,
  business: str(c.fields.business) as Answer | undefined,
  business_pct: numOf(c.fields.business_pct),
  hst_pct: numOf(c.fields.hst_pct),
});

/** The charge fields a rule fills in, and the review it leaves. */
export function prefill(r: Rule | undefined): Record<string, Json | undefined> {
  if (!r) return { review: "new" };
  const base = { rule: r.id, expense: r.expense, hst_pct: r.hst_pct, ...(r.vendor ? { vendor: r.vendor } : {}) };
  if (r.business === "ask") return { ...base, review: "new" };
  return { ...base, review: "prefilled", business: r.business, business_pct: r.business === "part" ? r.business_pct : undefined, what_for: r.what_for };
}

/** Why a charge can't go in the books as it stands: none when it can. */
function notReady(c: Item, s: Settings): string[] {
  const r = c.fields.review;
  if (r === "confirmed") return [`“${c.fields.title}” is in the books already.`];
  if (r === "none") return [`“${c.fields.title}” has nothing to confirm.`];
  if (r === "new" || !c.fields.business) return [`“${c.fields.title}” isn't answered yet.`];
  if (c.fields.business !== "no" && !str(c.fields.what_for)) return [`“${c.fields.title}” needs what it was for.`];
  if (entryFor(answerOf(c), s).hst_check) return [`“${c.fields.title}” needs the tax its receipt shows (0 if none).`];
  return [];
}

export interface Booked {
  entries: number;
  total: number;
  hst: number;
}

/** The charge as it will be with `also` set on it. */
function withFields(c: Item, also: Record<string, Json | undefined>): Item {
  const fields = { ...c.fields };
  for (const [k, v] of Object.entries(also)) if (v === null) delete fields[k]; else if (v !== undefined) fields[k] = v;
  return { ...c, fields };
}

/** Puts charges (as they are stored) in the books: a shareholder-loan entry for each business share paid on the owner's card. `also` is written with them, an answer given in the same change. */
function bookAll(stored: Item[], s: Settings, call: ActionContext, also: Record<string, Json | undefined> = {}): Booked {
  let total = 0, hst = 0, entries = 0;
  for (const c0 of stored) {
    const c = withFields(c0, also);
    const a = entryFor(answerOf(c), s);
    if (c.fields.paid_by !== "owner" || a.amount === 0) {
      call.write(set(c0, { ...also, review: "confirmed" }));
      continue;
    }
    const vendor = str(c.fields.vendor) ?? "";
    const e = make(T.entry, `${answerOf(c).on} ${vendor} $${money(a.amount)}`, {
      kind: "owed",
      as_of: answerOf(c).on,
      amount: a.amount,
      hst: a.hst,
      net: a.net,
      vendor,
      expense: str(c.fields.expense),
      what_for: str(c.fields.what_for),
      charge: c.id,
      statement: str(c.fields.statement),
      before_incorporation: a.before_incorporation,
      before_hst: a.before_hst,
      hst_check: a.hst_check,
    });
    call.write([...e.facts, ...link("about", e.id, c.id), ...set(c0, { ...also, review: "confirmed", entry: e.id })]);
    total += a.amount;
    hst += a.hst;
    entries++;
  }
  return { entries, total, hst };
}

const ANSWERABLE: Kind[] = ["charge", "credit", "withdrawal"];
type Kind = Line["kind"];

export interface ImportInput {
  text: string;
  /** Where the statement document is kept. */
  source: string;
  format?: Format | "auto";
  account?: string;
  paid_by?: "owner" | "company";
  period?: { from: string; to: string };
  /** Read and check only; write nothing. */
  dry?: boolean;
}

/** What an import found, for the page to show before and after. */
export function summary(p: Parsed): Json {
  const answerable = p.lines.filter((l) => ANSWERABLE.includes(l.kind));
  return {
    format: p.format,
    name: FORMAT_NAMES[p.format],
    period: p.period,
    lines: p.lines.length,
    to_review: answerable.length,
    stated: p.stated as Json,
    parsed: p.parsed as Json,
    problems: p.problems,
    notes: p.notes,
  };
}

const books: Plugin = {
  id: "books",
  about: "Bookkeeping for a small company: charges, receipts and the shareholder loan.",
  category: "apps",
  inject: ["action.register", "graph.read", "types.define"],
  apply(ctx: Context) {
    const register = ctx.get<ActionRegister>("action.register");
    const graph = ctx.get<GraphRead>("graph.read");
    const define = ctx.get<TypesDefine>("types.define");
    for (const f of FLAVOURS) define.flavour(f as never);
    define.link({ name: REVERSES, doc: "A books entry that takes back the one it points to.", from: ["record"], to: ["record"] });
    define.link({ name: PAID_BY_LINK, doc: "An invoice, to a deposit that paid it.", from: ["record"], to: ["record"] });

    const settingsItem = async () => (await graph.of(T.settings, { limit: 1 })).items[0];
    const settings = async (): Promise<Settings> => {
      const s = await settingsItem();
      return { incorporated_on: str(s?.fields.incorporated_on), hst_registered_on: str(s?.fields.hst_registered_on) };
    };
    const rules = async () => (await every(graph, T.rule)).filter((r) => r.fields.status === "current").map(ruleOf);
    const charges = async (ids: Id[]): Promise<Item[]> => {
      if (!ids.length) refuse("none", "Name at least one charge.");
      if (ids.length > LIMIT_MAX) refuse("too_many", `At most ${LIMIT_MAX} charges at a time.`);
      const got = await graph.get(ids);
      return got.map((c, k) => (c && c.type === T.charge ? c : refuse("missing", `There is no charge ${ids[k]}.`)));
    };
    const ids = { type: "array", items: { type: "string" }, minItems: 1, maxItems: LIMIT_MAX };

    register.register({
      name: "books.setup",
      title: "Set the company's dates for the books",
      doc: "The day the company was incorporated and the day its GST/HST registration took effect. Charges before them are flagged. Kept as one settings item; a second call changes it.",
      input: {
        type: "object",
        properties: { incorporated_on: { type: "string", format: "date" }, hst_registered_on: { type: "string", format: "date" }, year_end: { type: "string", pattern: "^\\d{2}-\\d{2}$" } },
        required: ["incorporated_on", "hst_registered_on"],
        additionalProperties: false,
      },
      async run(input: { incorporated_on: string; hst_registered_on: string; year_end?: string }, call: ActionContext) {
        if (!isDate(input.incorporated_on) || !isDate(input.hst_registered_on)) refuse("date", "Give both dates as YYYY-MM-DD.");
        if (input.hst_registered_on < input.incorporated_on) refuse("date", "The HST registration can't come before the company was incorporated.");
        const fields = { incorporated_on: input.incorporated_on, hst_registered_on: input.hst_registered_on, year_end: input.year_end ?? "12-31" };
        const now = await settingsItem();
        if (now) {
          call.write(set(now, fields));
          return { id: now.id };
        }
        const made = make(T.settings, "Company dates for the books", fields);
        call.write(made.facts);
        return { id: made.id };
      },
    });

    register.register({
      name: "books.import",
      title: "Import a statement's transactions, checked against its totals",
      doc: "Reads a statement's text (CIBC Visa or RBC chequing), checks its lines add up to the statement's own totals, and makes a charge for each line, part_of the statement. Refused, with what doesn't add up, when they don't; refused when the same text or an overlapping period of the same account is in already. dry: true checks only.",
      input: {
        type: "object",
        properties: {
          text: { type: "string", minLength: 1, description: "The statement's text, as a PDF reader gives it." },
          source: { type: "string", minLength: 1, description: "Where the statement document is kept: a path or a name to find it by." },
          format: { type: "string", enum: ["auto", ...FORMATS] },
          account: { type: "string" },
          paid_by: { type: "string", enum: ["owner", "company"], description: "Default: owner for a card, company for a bank account." },
          period: { type: "object", properties: { from: { type: "string" }, to: { type: "string" } }, required: ["from", "to"], additionalProperties: false },
          dry: { type: "boolean" },
        },
        required: ["text", "source"],
        additionalProperties: false,
      },
      async run(input: ImportInput, call: ActionContext) {
        if (input.period && (!isDate(input.period.from) || !isDate(input.period.to) || input.period.from > input.period.to)) refuse("period", "Give the period as two dates, YYYY-MM-DD, the first no later than the last.");
        const p = parseStatement(input.text, input.format ?? "auto", input.period);
        if (p.problems.length) refuse("totals", p.problems.join(" "), summary(p));
        const digest = createHash("sha256").update(input.text.replace(/\r\n/g, "\n").trim()).digest("hex");
        const account = input.account?.trim() || FORMAT_NAMES[p.format];
        for (const s of await every(graph, T.statement)) {
          if (s.fields.status !== "current") continue;
          if (s.fields.digest === digest) refuse("duplicate", `This statement is in already: “${s.fields.title}”.`, { statement: s.id });
          // A bank's statements share their boundary day (March 2 to April 2, then April 2 to May 1): only more than that is an overlap.
          const overlaps = s.fields.account === account && String(s.fields.period_from) < p.period.to && p.period.from < String(s.fields.period_to);
          if (overlaps) refuse("overlap", `“${s.fields.title}” already covers ${s.fields.period_from} to ${s.fields.period_to} of ${account}; this one is ${p.period.from} to ${p.period.to}.`, { statement: s.id });
        }
        if (input.dry) return summary(p) as Json;
        const paid_by = input.paid_by ?? (p.format === "cibc_visa" ? "owner" : "company");
        const known = await rules();
        const st = make(T.statement, `${account} · ${p.period.from} to ${p.period.to}`, {
          account,
          format: p.format,
          paid_by,
          period_from: p.period.from,
          period_to: p.period.to,
          stated: p.stated as Json,
          parsed: p.parsed as Json,
          source: input.source.trim(),
          digest,
          lines: p.lines.length,
          as_of: p.period.to,
        });
        call.write(st.facts);
        let prefilled = 0;
        for (const l of p.lines) {
          const answerable = ANSWERABLE.includes(l.kind);
          const r = answerable ? ruleFor(known, l.description) : undefined;
          const fill = answerable ? prefill(r) : { review: "none" };
          if (fill.review === "prefilled") prefilled++;
          const vendor = str(fill.vendor as Json) ?? l.vendor;
          const c = make(T.charge, `${l.on} ${vendor} $${money(l.amount)}`, {
            as_of: l.on,
            posted: l.posted,
            description: l.description,
            amount: l.amount,
            foreign: l.foreign as Json | undefined,
            category: l.category,
            line: l.line,
            txn: l.kind,
            paid_by,
            statement: st.id,
            ...fill,
            vendor,
          });
          call.write([...c.facts, ...link("part_of", c.id, st.id)]);
        }
        return { ...(summary(p) as Record<string, Json>), statement: st.id, prefilled };
      },
    });

    const answerInput = {
      type: "object",
      properties: {
        charges: ids,
        business: { type: "string", enum: ["yes", "no", "part"] },
        business_pct: { type: "number", minimum: 1, maximum: 99 },
        what_for: { type: "string" },
        expense: { type: "string" },
        hst_pct: { type: ["number", "null"], minimum: 0, maximum: 15, description: "The GST/HST the receipt shows, percent; null: not known." },
        remember: { type: "boolean", description: "Keep this as the vendor's rule, so its next charges are pre-filled." },
        pattern: { type: "string", description: "With remember: the words that find the vendor's charges. Default: the vendor's name." },
        vendor: { type: "string", description: "With remember: the name to group them under." },
        receipt: { type: "string", description: "With remember: where the vendor's receipts are found." },
        book: { type: "boolean", description: "Put them in the books in the same change, as books.confirm does: one undo takes both back." },
      },
      required: ["charges", "business"],
      additionalProperties: false,
    };
    register.register({
      name: "books.answer",
      title: "Answer charges: business or not, and what for",
      doc: "Sets the answer on each charge: business yes, no, or part with its percent, and what the company used it for (needed unless no). remember keeps it as the vendor's rule. book: true also puts them in the books, in the same change set, under books.confirm's rules (the receipt's tax is needed). A confirmed charge is refused: reverse its entry first.",
      input: answerInput,
      async run(input: { charges: Id[]; business: Answer; business_pct?: number; what_for?: string; expense?: string; hst_pct?: number | null; remember?: boolean; pattern?: string; vendor?: string; receipt?: string; book?: boolean }, call: ActionContext) {
        const what = input.what_for?.trim();
        if (input.business === "part" && !input.business_pct) refuse("pct", "Say what percent is the company's (1 to 99).");
        if (input.business !== "no" && !what) refuse("what_for", "Say what the company used it for: the accountant needs it for every business cost.");
        const cs = await charges(input.charges);
        for (const c of cs) {
          if (c.fields.review === "confirmed") refuse("confirmed", `“${c.fields.title}” is confirmed. Reverse its entry first, then answer it again.`, { charge: c.id });
          if (c.fields.review === "none") refuse("nothing", `“${c.fields.title}” is a ${c.fields.txn}: there is nothing to answer.`, { charge: c.id });
        }
        const fields: Record<string, Json | undefined> = {
          review: "answered",
          business: input.business,
          business_pct: input.business === "part" ? input.business_pct! : null,
          what_for: what || null,
          ...(input.expense !== undefined ? { expense: input.expense.trim() || null } : {}),
          ...(input.hst_pct !== undefined ? { hst_pct: input.hst_pct } : {}),
        };
        let booked: Booked | undefined;
        if (input.book) {
          const s = await settings();
          if (!s.incorporated_on || !s.hst_registered_on) refuse("setup", "Set the company's dates first (books.setup): the incorporation day and the HST registration day.");
          const problems = cs.flatMap((c) => notReady(withFields(c, fields), s));
          if (problems.length) refuse("not_ready", `Nothing was put in the books. ${problems.slice(0, 5).join(" ")}${problems.length > 5 ? ` And ${problems.length - 5} more.` : ""}`);
          booked = bookAll(cs, s, call, fields);
        } else for (const c of cs) call.write(set(c, fields));
        let rule: Id | undefined;
        if (input.remember) {
          const vendor = input.vendor?.trim() || str(cs[0]!.fields.vendor) || vendorOf(String(cs[0]!.fields.description));
          const pattern = input.pattern?.trim() || vendor;
          const out = await call.call<{ id: Id }>("books.rule", {
            pattern,
            vendor,
            business: input.business,
            ...(input.business === "part" ? { business_pct: input.business_pct! } : {}),
            ...(what ? { what_for: what } : {}),
            ...(input.expense?.trim() ? { expense: input.expense.trim() } : {}),
            ...(typeof input.hst_pct === "number" ? { hst_pct: input.hst_pct } : {}),
            ...(input.receipt?.trim() ? { receipt: input.receipt.trim() } : {}),
          });
          rule = out.id;
          for (const c of cs) call.write(set(c, { rule }));
        }
        return { answered: cs.length, ...(rule ? { rule } : {}), ...(booked ? { booked } : {}) };
      },
    });

    register.register({
      name: "books.rule",
      title: "Keep a vendor rule: its charges' usual answer",
      doc: "Makes or changes the rule for a pattern (found, case ignored, in a charge's description): what kind of cost, business yes, no, part (with percent) or ask, what for, where receipts are, the GST/HST its receipts show. A rule with the same pattern is changed, not doubled. retire: true stops it pre-filling. Charges already in are left as they are.",
      input: {
        type: "object",
        properties: {
          id: { type: "string" },
          pattern: { type: "string", minLength: 2 },
          vendor: { type: "string" },
          expense: { type: "string" },
          business: { type: "string", enum: ["yes", "no", "part", "ask"] },
          business_pct: { type: "number", minimum: 1, maximum: 99 },
          what_for: { type: "string" },
          receipt: { type: "string" },
          hst_pct: { type: ["number", "null"], minimum: 0, maximum: 15 },
          retire: { type: "boolean" },
        },
        required: ["pattern", "business"],
        additionalProperties: false,
      },
      async run(input: Rule & { id?: Id; retire?: boolean; hst_pct?: number | null }, call: ActionContext) {
        const pattern = input.pattern.trim();
        if (pattern.length < 2) refuse("pattern", "A pattern needs at least two letters.");
        if (input.business === "part" && !input.business_pct) refuse("pct", "Say what percent is the company's (1 to 99).");
        const all = await every(graph, T.rule);
        const now = input.id ? all.find((r) => r.id === input.id) ?? refuse("missing", `There is no rule ${input.id}.`) : all.find((r) => r.fields.status === "current" && String(r.fields.pattern).toLowerCase() === pattern.toLowerCase());
        const fields: Record<string, Json | undefined> = {
          pattern,
          vendor: input.vendor?.trim() || null,
          expense: input.expense?.trim() || null,
          business: input.business,
          business_pct: input.business === "part" ? input.business_pct! : null,
          what_for: input.what_for?.trim() || null,
          receipt: input.receipt?.trim() || null,
          ...(input.hst_pct !== undefined ? { hst_pct: input.hst_pct } : {}),
          status: input.retire ? "superseded" : "current",
        };
        const title = `Rule: ${input.vendor?.trim() || pattern}`;
        if (now) {
          call.write(set(now, { ...fields, title }));
          return { id: now.id };
        }
        if (input.retire) refuse("missing", "There is no rule to retire for that pattern.");
        const made = make(T.rule, title, fields);
        call.write(made.facts);
        return { id: made.id };
      },
    });

    register.register({
      name: "books.confirm",
      title: "Confirm answered charges into the books",
      doc: "Each charge must be answered (or pre-filled by a rule), and a business charge made once the company was registered for HST needs the tax its receipt shows (0 when none). A business charge paid on the owner's own card becomes a shareholder-loan entry, about the charge: the business share, tax included, with the GST/HST that can be claimed split out, flagged when it came before incorporation or the HST registration. Every charge named is confirmed, or none is.",
      input: { type: "object", properties: { charges: ids }, required: ["charges"], additionalProperties: false },
      async run(input: { charges: Id[] }, call: ActionContext) {
        const s = await settings();
        if (!s.incorporated_on || !s.hst_registered_on) refuse("setup", "Set the company's dates first (books.setup): the incorporation day and the HST registration day.");
        const cs = await charges(input.charges);
        const problems = cs.flatMap((c) => notReady(c, s));
        if (problems.length) refuse("not_ready", `Nothing was confirmed. ${problems.slice(0, 5).join(" ")}${problems.length > 5 ? ` And ${problems.length - 5} more.` : ""}`);
        const { entries, total, hst } = bookAll(cs, s, call);
        return { confirmed: cs.length, entries, total, hst };
      },
    });

    register.register({
      name: "books.reverse",
      title: "Reverse a shareholder-loan entry",
      doc: "Nothing in the books is deleted: a wrong entry is taken back by a new one with the opposite amounts, linked reverses, and its charge goes back to new (its last answer kept, to change), so it needs a person again before it is confirmed.",
      input: { type: "object", properties: { entry: { type: "string" }, why: { type: "string", minLength: 1 } }, required: ["entry", "why"], additionalProperties: false },
      async run(input: { entry: Id; why: string }, call: ActionContext) {
        const why = input.why.trim();
        if (!why) refuse("why", "Say why it is reversed: the accountant reads it.");
        const [e] = await graph.get([input.entry]);
        if (!e || e.type !== T.entry) return refuse("missing", `There is no entry ${input.entry}.`);
        if (e.fields.kind === "reversal") refuse("reversal", "This entry is a reversal itself; it can't be reversed.");
        if (e.fields.reversed_by) refuse("reversed", "This entry is reversed already.", { by: e.fields.reversed_by });
        const r = reversal(e, why);
        call.write(r.facts);
        const cid = str(e.fields.charge);
        const [c] = cid ? await graph.get([cid]) : [null];
        if (c && c.fields.entry === e.id) call.write(set(c, { review: "new", entry: null }));
        return { id: r.id };
      },
    });

    register.register({
      name: "books.unbook",
      title: "Take charges back out of the books",
      doc: "For a charge put in the books by mistake: its entry, if it has one, is reversed (a new entry of opposite amounts, as books.reverse does), and the charge goes back to answered with its answer kept, to change and book again. Every charge named must be in the books, or none is taken out.",
      input: { type: "object", properties: { charges: ids, why: { type: "string", minLength: 1 } }, required: ["charges", "why"], additionalProperties: false },
      async run(input: { charges: Id[]; why: string }, call: ActionContext) {
        const why = input.why.trim();
        if (!why) refuse("why", "Say why it comes out: the accountant reads it.");
        const cs = await charges(input.charges);
        const out = cs.filter((c) => c.fields.review !== "confirmed");
        if (out.length) refuse("not_booked", `Nothing was taken out. ${out.slice(0, 5).map((c) => `“${c.fields.title}” isn't in the books.`).join(" ")}`);
        const ids = cs.map((c) => str(c.fields.entry)).filter((x): x is Id => !!x);
        const entries = new Map((ids.length ? await graph.get(ids) : []).filter((e): e is Item => !!e).map((e) => [e.id, e]));
        let reversed = 0, total = 0;
        for (const c of cs) {
          const e = entries.get(str(c.fields.entry) ?? "");
          if (e && !e.fields.reversed_by) {
            call.write(reversal(e, why).facts);
            reversed++;
            total += numOf(e.fields.amount) ?? 0;
          }
          call.write(set(c, { review: "answered", entry: c.fields.entry ? null : undefined }));
        }
        return { charges: cs.length, reversed, total };
      },
    });

    const invoiceItem = async (id: Id): Promise<Item> => {
      const [v] = await graph.get([id]);
      return v && v.type === T.invoice ? v : refuse("missing", `There is no invoice ${id}.`);
    };
    const cents = { type: "integer" };
    register.register({
      name: "books.invoice",
      title: "Make or change a sales invoice",
      doc: "Makes an invoice (client, what for, the day sent and the day due, the amount before tax and the GST/HST charged, in cents) or, with id, changes one. Nothing is deleted: a wrong invoice is written off (state written_off, with why), and state sent brings it back. Its amounts can't change once a deposit is matched to it (books.unpaid first). No HST is charged on an invoice sent before the HST registration.",
      input: {
        type: "object",
        properties: {
          id: { type: "string" },
          client: { type: "string" },
          what_for: { type: "string" },
          number: { type: "string" },
          sent_on: { type: "string", format: "date" },
          due_on: { type: "string", format: "date" },
          amount: { ...cents, minimum: 1, description: "Cents before tax." },
          hst: { ...cents, minimum: 0, description: "Cents of GST/HST charged. Default 0." },
          state: { type: "string", enum: ["sent", "written_off"] },
          why: { type: "string", description: "With written_off: why." },
        },
        additionalProperties: false,
      },
      async run(input: { id?: Id; client?: string; what_for?: string; number?: string; sent_on?: string; due_on?: string; amount?: number; hst?: number; state?: "sent" | "written_off"; why?: string }, call: ActionContext) {
        const now = input.id ? await invoiceItem(input.id) : undefined;
        const was = now ? invoiceOf(now) : undefined;
        const client = input.client !== undefined ? input.client.trim() : was?.client ?? "";
        const what_for = input.what_for !== undefined ? input.what_for.trim() : was?.what_for ?? "";
        const sent_on = input.sent_on ?? was?.sent_on ?? "";
        const due_on = input.due_on ?? was?.due_on ?? "";
        const amount = input.amount ?? was?.amount ?? 0;
        const hst = input.hst ?? was?.hst ?? 0;
        if (!client) refuse("client", "Say who the invoice is for.");
        if (!what_for) refuse("what_for", "Say what the invoice is for: the accountant needs it.");
        if (!isDate(sent_on) || !isDate(due_on)) refuse("date", "Give the day it was sent and the day it is due, as YYYY-MM-DD.");
        if (due_on < sent_on) refuse("date", "It can't be due before it was sent.");
        if (!Number.isInteger(amount) || amount <= 0) refuse("amount", "Give the amount before tax, in cents, more than 0.");
        if (!Number.isInteger(hst) || hst < 0) refuse("amount", "Give the HST charged in cents, 0 or more.");
        if (hst > 0) {
          const s = await settings();
          const f = flagsFor(sent_on, s);
          if (f.before_hst || f.before_incorporation) refuse("hst", `No HST can be charged on an invoice sent on ${sent_on}: it is before the company's HST registration (${s.hst_registered_on}).`);
        }
        const total = amount + hst;
        if (was && was.paid && (amount !== was.amount || hst !== was.hst)) refuse("matched", "A deposit is matched to this invoice: take the match back (books.unpaid) before changing its amounts.", { invoice: was.id });
        const why = input.why?.trim();
        let state: InvoiceState = was?.state ?? "sent";
        if (input.state === "written_off") {
          if (!why) refuse("why", "Say why it is written off: the accountant reads it.");
          if (was?.state === "paid") refuse("paid", "It is paid in full: there is nothing to write off.");
          state = "written_off";
        } else if (input.state === "sent" || state !== "written_off") state = was && was.paid >= total ? "paid" : "sent";
        const fields: Record<string, Json | undefined> = {
          client,
          what_for,
          number: input.number !== undefined ? input.number.trim() || null : undefined,
          sent_on,
          due_on,
          as_of: sent_on,
          amount,
          hst,
          total,
          state,
          why: state === "written_off" ? why ?? was?.why ?? null : null,
        };
        const number = input.number !== undefined ? input.number.trim() : was?.number ?? "";
        const title = `${number ? `Invoice ${number} · ` : ""}${client} $${money(total)}`;
        if (now) {
          call.write(set(now, { ...fields, title }));
          return { id: now.id, total, state };
        }
        const made = make(T.invoice, title, { ...fields, paid: 0 });
        call.write(made.facts);
        return { id: made.id, total, state };
      },
    });

    const depositItem = async (id: Id): Promise<Item> => {
      const [d] = await graph.get([id]);
      if (!d || d.type !== T.charge) return refuse("missing", `There is no deposit ${id}.`);
      if (d.fields.txn !== "deposit") refuse("not_deposit", `“${d.fields.title}” is a ${d.fields.txn}, not a deposit.`, { charge: d.id });
      return d;
    };
    register.register({
      name: "books.paid",
      title: "Match a sales invoice to the deposit that paid it",
      doc: "Links the invoice paid_by the deposit (a bank statement's deposit charge) and adds what came in to the invoice; once it is all in, the invoice is paid. A deposit matched already is refused. A deposit that isn't what the invoice still has owing is refused unless why says why (a part payment, a fee taken off). A written-off or paid invoice is refused.",
      input: { type: "object", properties: { invoice: { type: "string" }, deposit: { type: "string" }, why: { type: "string" } }, required: ["invoice", "deposit"], additionalProperties: false },
      async run(input: { invoice: Id; deposit: Id; why?: string }, call: ActionContext) {
        const item = await invoiceItem(input.invoice);
        const v = invoiceOf(item);
        if (v.state === "written_off") refuse("written_off", `“${item.fields.title}” is written off. Bring it back first (books.invoice with state sent).`);
        if (v.state === "paid") refuse("paid", `“${item.fields.title}” is paid in full already.`);
        const d = await depositItem(input.deposit);
        if (d.fields.invoice) refuse("matched", `“${d.fields.title}” is matched to another invoice already.`, { invoice: d.fields.invoice });
        const received = -(numOf(d.fields.amount) ?? 0);
        const why = input.why?.trim();
        if (received !== v.owing && !why) refuse("amount", `The deposit is $${money(received)}, but $${money(v.owing)} is owing on the invoice. Say why they differ (a part payment) to match it anyway.`, { deposit: received, owing: v.owing });
        const paid = v.paid + received;
        const on = str(d.fields.as_of) ?? "";
        const state: InvoiceState = paid >= v.total ? "paid" : "sent";
        call.write([
          ...link(PAID_BY_LINK, item.id, d.id),
          ...set(d, { invoice: item.id, ...(why ? { match_why: why } : {}) }),
          ...set(item, { paid, state, paid_on: !v.paid_on || on > v.paid_on ? on : v.paid_on }),
        ]);
        return { invoice: item.id, paid, owing: Math.max(0, v.total - paid), state };
      },
    });

    register.register({
      name: "books.unpaid",
      title: "Take back a deposit matched to a sales invoice",
      doc: "For a deposit matched to the wrong invoice: the paid_by link goes, the deposit is free to match again, and what it brought in comes off the invoice (a paid invoice is sent again).",
      input: { type: "object", properties: { invoice: { type: "string" }, deposit: { type: "string" }, why: { type: "string", minLength: 1 } }, required: ["invoice", "deposit", "why"], additionalProperties: false },
      async run(input: { invoice: Id; deposit: Id; why: string }, call: ActionContext) {
        if (!input.why.trim()) refuse("why", "Say why the match is taken back.");
        const item = await invoiceItem(input.invoice);
        const d = await depositItem(input.deposit);
        if (d.fields.invoice !== item.id) refuse("not_matched", `“${d.fields.title}” isn't matched to this invoice.`);
        const ls = (await graph.links(item.id, { type: PAID_BY_LINK, dir: "out" }, { limit: LIMIT_MAX })).items.filter((l) => l.to === d.id);
        const v = invoiceOf(item);
        const paid = v.paid + (numOf(d.fields.amount) ?? 0);
        const facts: Fact[] = ls.flatMap((l) => [["-", l.id, "type", PAID_BY_LINK], ["-", l.id, "from", l.from], ["-", l.id, "to", l.to]] as Fact[]);
        call.write([...facts, ...set(d, { invoice: null, match_why: null }), ...set(item, { paid, state: v.state === "written_off" ? "written_off" : paid >= v.total ? "paid" : "sent" })]);
        return { invoice: item.id, paid, owing: Math.max(0, v.total - paid) };
      },
    });
  },
};

/** A reversing entry for e: opposite amounts, linked reverses, and e marked reversed. */
function reversal(e: Item, why: string): { id: Id; facts: Fact[] } {
  const neg = (k: string) => -(numOf(e.fields[k]) ?? 0);
  const r = make(T.entry, `Reversal of ${e.fields.title}`, {
    kind: "reversal",
    as_of: str(e.fields.as_of),
    amount: neg("amount"),
    hst: neg("hst"),
    net: neg("net"),
    vendor: str(e.fields.vendor),
    expense: str(e.fields.expense),
    what_for: str(e.fields.what_for),
    charge: str(e.fields.charge),
    statement: str(e.fields.statement),
    before_incorporation: e.fields.before_incorporation === true,
    before_hst: e.fields.before_hst === true,
    why,
  });
  return { id: r.id, facts: [...r.facts, ...link(REVERSES, r.id, e.id), ...set(e, { reversed_by: r.id })] };
}

export default books;
