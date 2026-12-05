import assert from "node:assert/strict";
import { test } from "node:test";
import type { ActionInvoke } from "../spec/action.ts";
import type { GraphRead, Item, Link } from "../spec/graph.ts";
import { Runtime, type Plugin } from "../runtime/core.ts";
import { Loader, type Entry } from "../runtime/loader.ts";
import action from "../plugins/action/index.ts";
import actor from "../plugins/actor/index.ts";
import graph from "../plugins/graph/index.ts";
import history from "../plugins/history/index.ts";
import items from "../plugins/items/index.ts";
import links from "../plugins/links/index.ts";
import question from "../plugins/question/index.ts";
import record from "../plugins/record/index.ts";
import schema from "../plugins/schema/index.ts";
import types from "../plugins/types/index.ts";
import work from "../plugins/work/index.ts";
import books, { invoiceOf, invoiceStand, T } from "../plugins/books/index.ts";
import { cents, findPeriod, parseStatement, vendorOf } from "../plugins/books/parse.ts";
import { entryFor, ruleFor, taxIn } from "../plugins/books/review.ts";

// Made-up statements in the layout a PDF reader gives: no real vendor, name or amount.
const CIBC = `CIBC Dividend Visa Card
Prepared for: PAT EXAMPLE
Statement period December 18, 2025 to January 17, 2026
Your account at a glance
Previous balance $40.00
Payments -$40.00
Other credits -$5.00
Purchases $163.98
Total balance $158.98
Your payments
Dec 20 Dec 20 PAYMENT THANK YOU/PAIEMENT MERCI 40.00
Your new charges and credits
Trans date Post date Description Spend Categories Amount($)
Dec 28 Dec 29 EXAMPLE SOFTWARE*PLAN  TORONTO  ON
Professional and Financial Services 22.60
Jan 03 Jan 05 SAMPLE CLOUD HOSTING  800-555-0100  CA
Foreign Currency Transactions 7.98
5.65 USD @ 1.412389
Jan 08 Jan 09 FICTIONAL GROCER #12  OTTAWA  ON
Retail and Grocery 120.00
Jan 10 Jan 11 EXAMPLE SOFTWARE*PLAN  TORONTO  ON
Professional and Financial Services -5.00
Jan 15 Jan 16 DEMO DOMAINS INC  TORONTO  ON
Professional and Financial Services 13.40
Total for 4500 XXXX XXXX 0000 $158.98`;

const RBC = `RBC Royal Bank
Business Account Statement
From January 1, 2026 to January 31, 2026
Your opening balance on January 1, 2026 $1,000.00
Total deposits into your account + 500.00
Total withdrawals from your account - 37.50
Your closing balance on January 31, 2026 = $1,462.50
Details of your account activity
Date Description Withdrawals ($) Deposits ($) Balance ($)
01 Jan Opening Balance 1,000.00
05 Jan e-Transfer - Autodeposit
EXAMPLE CUSTOMER LTD 250.00
Monthly fee 12.50 1,237.50
20 Jan Online Banking payment - 0000
SAMPLE PHONE CO 25.00
e-Transfer - Autodeposit
EXAMPLE CUSTOMER LTD 250.00 1,462.50
31 Jan Closing Balance 1,462.50`;

test("parse: a CIBC Visa statement's charges, foreign amount, credit and payment, checked against Purchases", () => {
  const p = parseStatement(CIBC);
  assert.deepEqual(p.problems, []);
  assert.equal(p.format, "cibc_visa");
  assert.deepEqual(p.period, { from: "2025-12-18", to: "2026-01-17" });
  assert.deepEqual(p.lines.map((l) => [l.on, l.kind, l.amount]), [
    ["2025-12-20", "payment", -4000],
    ["2025-12-28", "charge", 2260],
    ["2026-01-03", "charge", 798],
    ["2026-01-08", "charge", 12000],
    ["2026-01-10", "credit", -500],
    ["2026-01-15", "charge", 1340],
  ]);
  // The vendor is read before the spaces are evened out, so the city doesn't stick to it.
  assert.deepEqual(p.lines.map((l) => l.vendor), ["PAYMENT THANK YOU", "EXAMPLE SOFTWARE", "SAMPLE CLOUD HOSTING", "FICTIONAL GROCER", "EXAMPLE SOFTWARE", "DEMO DOMAINS INC"]);
  const cloud = p.lines[2]!;
  assert.deepEqual(cloud.foreign, { amount: 565, currency: "USD", rate: 1.412389 });
  assert.equal(cloud.category, "Foreign Currency Transactions");
  assert.equal(cloud.posted, "2026-01-05");
  assert.equal(cloud.line, 16, "the line the charge starts on, to find it on the statement");
  assert.deepEqual([p.stated.purchases, p.parsed.purchases, p.stated.credits, p.parsed.credits], [16398, 16398, 500, 500]);
});

test("parse: a CIBC statement whose charges don't add up to Purchases is refused, saying by how much", () => {
  const p = parseStatement(CIBC.replace("Retail and Grocery 120.00", "Retail and Grocery 12.00"));
  assert.equal(p.problems.length, 1);
  assert.match(p.problems[0]!, /add up to \$55\.98, but the statement's Purchases are \$163\.98: \$108\.00 short/);
  // A charge line with no amount after it is a problem too, never skipped quietly.
  const cut = parseStatement(CIBC.replace("Retail and Grocery 120.00\n", ""));
  assert.ok(cut.problems.some((x) => /a charge with no amount after it/.test(x)), cut.problems.join(" | "));
  // No Purchases figure: nothing to check against, so refused.
  assert.match(parseStatement(CIBC.replace("Purchases $163.98\n", "")).problems.join(" "), /can't find the statement's “Purchases”/);
});

test("parse: an RBC chequing statement's deposits and withdrawals, told apart by the balances", () => {
  const p = parseStatement(RBC);
  assert.deepEqual(p.problems, []);
  assert.equal(p.format, "rbc_chequing");
  assert.deepEqual(p.lines.map((l) => [l.on, l.kind, l.amount, l.description]), [
    ["2026-01-05", "deposit", -25000, "e-Transfer - Autodeposit EXAMPLE CUSTOMER LTD"],
    ["2026-01-05", "withdrawal", 1250, "Monthly fee"],
    ["2026-01-20", "withdrawal", 2500, "Online Banking payment - 0000 SAMPLE PHONE CO"],
    ["2026-01-20", "deposit", -25000, "e-Transfer - Autodeposit EXAMPLE CUSTOMER LTD"],
  ]);
  assert.deepEqual([p.parsed.deposits, p.parsed.withdrawals, p.parsed.closing], [50000, 3750, 146250]);
  const off = parseStatement(RBC.replace("- 37.50", "- 40.00"));
  assert.match(off.problems.join(" "), /withdrawals I read add up to \$37\.50, but the statement's total is \$40\.00/);
  const bad = parseStatement(RBC.replace("12.50 1,237.50", "12.50 1,240.00"));
  assert.match(bad.problems.join(" "), /no mix of deposits and withdrawals gives the balance \$1,240\.00/);
});

// The layouts as the real statements give them (made-up vendors and amounts): a CIBC card's text from pypdf, and an RBC business account's from `pdftotext -table`.
const CIBC_PYPDF = `Your account at a glance
Previous balance $50.00
Payments $50.00
Other credits 0.00
Total credits - $50.00
Purchases 56.55
Total balance = $56.55
PAT EXAMPLE
January statement period
December 7 to January 6, 2026
CIBC Dividend
Visa
Page 2 of 3
Transactions from December 7 to January 6, 2026
Your payments
Trans
date
Post
date Description Amount($)
Dec 16 Dec 17 SAMPLE BANK OF EXAMPLE     EXAMPLETOWN 50.00
Total payments $50.00
Your new charges and credits
Trans
date
Post
date Description Spend Categories Amount($)
Card number 4500 XXXX XXXX 0000
Dec 30 Dec 31 Ý EXAMPLE GROCER #12        TORONTO      ON
 Retail and Grocery 9.40
Jan 02 Jan 05 SAMPLE AI LABS             SAMPLEAI.COM CA
8.00  USD @ 1.3875**
Foreign Currency Transactions 11.10
Jan 04 Jan 05 Ý DEMO TRANSIT/Q7XYZ00      TORONTO      ON
 Transportation 36.05
If you find an error in this statement you must tell us within 30 days.`;

const RBC_TABLE = `RBC Royal Bank
Business Account Statement
March 2, 2026 to April 2, 2026
Account Summary for this Period
Opening balance on March 2, 2026                               $0.00
Total deposits & credits (1)                                   + 250.00
Total cheques & debits (3)                                     - 15.25
Closing balance on April 2, 2026                               = $234.75
Account Activity Details
Date    Description                                            Cheques & Debits ($)  Deposits & Credits ($)         Balance ($)
        Opening balance                                                                                             0.00
02 Mar  Monthly fee                                                       7.00                                      -7.00
31 Mar  e-Transfer - Request Money      PAT     X1Y2Z3                                   250.00                         243.00
01 Apr  e-Transfer - Request Money fee                                    1.25                                      241.75
        Monthly fee                                                       7.00                                      234.75
        Closing balance                                                                                             234.75
        Account Fees: $12.00
                                                                                                      1 of 1`;

test("parse: a CIBC statement as pypdf reads it: a period with one year, a mark before the name, the other currency before the category", () => {
  const p = parseStatement(CIBC_PYPDF);
  assert.deepEqual(p.problems, []);
  assert.deepEqual(p.period, { from: "2025-12-07", to: "2026-01-06" });
  assert.deepEqual(p.lines.map((l) => [l.on, l.kind, l.amount, l.vendor, l.category ?? null]), [
    ["2025-12-16", "payment", -5000, "SAMPLE BANK OF EXAMPLE", null],
    ["2025-12-30", "charge", 940, "EXAMPLE GROCER", "Retail and Grocery"],
    ["2026-01-02", "charge", 1110, "SAMPLE AI LABS", "Foreign Currency Transactions"],
    ["2026-01-04", "charge", 3605, "DEMO TRANSIT", "Transportation"],
  ]);
  assert.deepEqual(p.lines[2]!.foreign, { amount: 800, currency: "USD", rate: 1.3875 });
  assert.deepEqual([p.stated.purchases, p.parsed.purchases], [5655, 5655]);
});

test("parse: an RBC business statement as pdftotext -table reads it, and a month with no activity", () => {
  const p = parseStatement(RBC_TABLE);
  assert.deepEqual(p.problems, []);
  assert.deepEqual(p.lines.map((l) => [l.on, l.kind, l.amount]), [
    ["2026-03-02", "withdrawal", 700],
    ["2026-03-31", "deposit", -25000],
    ["2026-04-01", "withdrawal", 125],
    ["2026-04-01", "withdrawal", 700],
  ]);
  assert.deepEqual([p.stated.deposits, p.stated.withdrawals, p.parsed.closing], [25000, 1525, 23475]);
  const quiet = RBC_TABLE.replace(/Total deposits & credits \(1\)\s+\+ 250\.00/, "Total deposits & credits (0)   + 0.00")
    .replace(/Total cheques & debits \(3\)\s+- 15\.25/, "Total cheques & debits (0)   - 0.00")
    .replace("= $234.75", "= $0.00")
    .replace(/02 Mar[\s\S]*?234\.75\n(\s+Closing)/, "        No activity for this statement period.\n$1");
  const q = parseStatement(quiet);
  assert.deepEqual([q.problems, q.lines.length, q.notes], [[], 0, ["No activity in this period."]]);
});

test("parse: amounts, periods and vendors", () => {
  assert.deepEqual(["1,234.56", "$7.98", "-5.00", "5.00-", "0.07"].map(cents), [123456, 798, -500, -500, 7]);
  assert.deepEqual(findPeriod("Statement period January 18, 2026 to February 17, 2026"), { from: "2026-01-18", to: "2026-02-17" });
  assert.equal(findPeriod("no dates here"), undefined);
  assert.equal(vendorOf("EXAMPLE SOFTWARE*PLAN  TORONTO  ON"), "EXAMPLE SOFTWARE");
  assert.equal(vendorOf("FICTIONAL GROCER #12  OTTAWA  ON"), "FICTIONAL GROCER");
  assert.equal(vendorOf("SAMPLE CLOUD HOSTING 800-555-0100 CA"), "SAMPLE CLOUD HOSTING");
  assert.match(parseStatement("hello").problems[0]!, /can't tell which bank/);
  assert.match(parseStatement("CIBC Visa, no period").problems[0]!, /can't find the statement's period/);
});

test("review: the longest rule wins; shares, HST inside an amount and the flags from the company's dates", () => {
  const rules = [{ pattern: "example" }, { pattern: "Example Software" }];
  assert.equal(ruleFor(rules, "EXAMPLE SOFTWARE*PLAN TORONTO ON")!.pattern, "Example Software");
  assert.equal(ruleFor(rules, "DEMO DOMAINS"), undefined);
  assert.equal(taxIn(11300, 13), 1300);
  const s = { incorporated_on: "2026-01-01", hst_registered_on: "2026-01-10" };
  assert.deepEqual(entryFor({ on: "2026-01-15", amount: 2260, business: "yes", hst_pct: 13 }, s), { amount: 2260, hst: 260, net: 2000, hst_check: false, before_incorporation: false, before_hst: false });
  assert.deepEqual(entryFor({ on: "2026-01-05", amount: 2260, business: "part", business_pct: 50, hst_pct: 13 }, s), { amount: 1130, hst: 0, net: 1130, hst_check: false, before_incorporation: false, before_hst: true });
  assert.equal(entryFor({ on: "2025-12-28", amount: 2260, business: "yes" }, s).before_incorporation, true);
  assert.equal(entryFor({ on: "2026-01-15", amount: 798, business: "yes" }, s).hst_check, true, "the receipt's HST not known: none claimed, flagged");
});

const BASE = "mem:/plugins/";
const probe: Plugin = { id: "probe", inject: ["action.invoke", "graph.read"], apply() {} };
const modules: Record<string, Plugin> = { graph, action, types, work, question, record, actor, links, schema, history, items, books, probe };
const TREE: Entry[] = Object.keys(modules).map((id) => ({ id, plugin: `${id}.ts` }));

async function setup() {
  const rt = new Runtime();
  const errors: unknown[] = [];
  rt.onError = (_f, e) => errors.push(e);
  const loader = new Loader(rt, { base: BASE, import: async (url) => ({ default: modules[url.slice(BASE.length, -3)] }) });
  await loader.apply(TREE);
  await rt.settle();
  assert.deepEqual(errors, []);
  const ctx = () => loader.fiber("probe")!.ctx.intercept({ actor: { id: "person:pat", kind: "person" } });
  const invoke = (a: string, input: unknown) =>
    ctx().get<ActionInvoke>("action.invoke").invoke({ action: a, input: input as never, authority: { of: "human", basis: "test" }, reason: "test" });
  const ok = async (a: string, input: unknown) => {
    const r = await invoke(a, input);
    assert.ok(r.ok, JSON.stringify(r));
    return r as Extract<typeof r, { ok: true }>;
  };
  const no = async (a: string, input: unknown) => {
    const r = await invoke(a, input);
    assert.ok(!r.ok, `expected a refusal: ${JSON.stringify(r)}`);
    return r.refused;
  };
  const read = () => ctx().get<GraphRead>("graph.read");
  const of = async (type: string) => (await read().of(type, { limit: 500 })).items;
  const get = async (id: string) => (await read().get([id]))[0] as Item;
  return { invoke, ok, no, of, get, read, stop: () => loader.apply([]) };
}

const byVendor = (cs: Item[], v: string) => cs.filter((c) => c.fields.vendor === v);

test("books: import checks totals, refuses doubles; answers, rules pre-fill, confirm writes loan entries, reverse takes one back", async () => {
  const m = await setup();
  const src = { source: "records/statements/card-2026-01.pdf" };

  // A statement that doesn't add up is refused, and nothing is written.
  const refused = await m.no("books.import", { text: CIBC.replace("13.40", "13.41"), ...src });
  assert.equal(refused.code, "books.totals");
  assert.match(refused.message, /\$0\.01 too much/);
  assert.deepEqual(await m.of(T.charge), []);

  // A dry run checks without writing.
  const dry = (await m.ok("books.import", { text: CIBC, ...src, dry: true })).output as Record<string, unknown>;
  assert.deepEqual([dry.lines, dry.to_review], [6, 5]);
  assert.deepEqual(await m.of(T.charge), []);

  const imp = (await m.ok("books.import", { text: CIBC, ...src })).output as { statement: string; prefilled: number };
  const st = await m.get(imp.statement);
  assert.deepEqual([st.fields.paid_by, st.fields.source, st.fields.period_from], ["owner", src.source, "2025-12-18"]);
  let cs = await m.of(T.charge);
  assert.equal(cs.length, 6);
  assert.deepEqual(cs.map((c) => c.fields.review).sort(), ["new", "new", "new", "new", "new", "none"]);
  const parts = (await m.read().links(cs[0]!.id, { type: "part_of", dir: "out" }, { limit: 5 })).items as Link[];
  assert.equal(parts[0]!.to, imp.statement, "every charge points to its statement");

  // The same text again, or an overlapping period of the same account, is refused.
  assert.equal((await m.no("books.import", { text: CIBC, ...src })).code, "books.duplicate");
  assert.equal((await m.no("books.import", { text: CIBC.replace("Total balance", "Total  balance"), ...src })).code, "books.overlap");

  // Confirm needs the company's dates first.
  const software = byVendor(cs, "EXAMPLE SOFTWARE").map((c) => c.id);
  assert.equal(software.length, 2);
  assert.equal((await m.no("books.confirm", { charges: software })).code, "books.setup");
  await m.ok("books.setup", { incorporated_on: "2026-01-01", hst_registered_on: "2026-01-10" });

  // A business answer needs what it was for; remember keeps it as the vendor's rule.
  assert.equal((await m.no("books.answer", { charges: software, business: "yes" })).code, "books.what_for");
  const ans = (await m.ok("books.answer", { charges: software, business: "yes", what_for: "Design software", expense: "Software", hst_pct: 13, remember: true, receipt: "emailed invoice" })).output as { rule: string };
  const rule = await m.get(ans.rule);
  assert.deepEqual([rule.fields.pattern, rule.fields.business, rule.fields.hst_pct, rule.fields.receipt], ["EXAMPLE SOFTWARE", "yes", 13, "emailed invoice"]);
  await m.ok("books.answer", { charges: byVendor(cs, "FICTIONAL GROCER").map((c) => c.id), business: "no" });

  // Unanswered charges can't be confirmed, and then none of the set is.
  const hosting = byVendor(cs, "SAMPLE CLOUD HOSTING").map((c) => c.id);
  const notReady = await m.no("books.confirm", { charges: [...software, ...hosting] });
  assert.equal(notReady.code, "books.not_ready");
  assert.equal((await m.get(software[0]!)).fields.review, "answered");

  const grocer = byVendor(cs, "FICTIONAL GROCER").map((c) => c.id);
  const conf = (await m.ok("books.confirm", { charges: [...software, ...grocer] })).output as { entries: number; total: number; hst: number };
  // 22.60 on Dec 28 (before incorporation: no HST) and the −5.00 credit on Jan 10 (HST 13%: −0.58); the grocer is not business.
  assert.deepEqual(conf, { confirmed: 3, entries: 2, total: 2260 - 500, hst: -58 });
  let entries = await m.of(T.entry);
  const dec = entries.find((e) => e.fields.as_of === "2025-12-28")!;
  assert.deepEqual([dec.fields.before_incorporation, dec.fields.before_hst, dec.fields.hst, dec.fields.net], [true, true, 0, 2260]);
  const about = (await m.read().links(dec.id, { type: "about", dir: "out" }, { limit: 5 })).items as Link[];
  assert.equal(about[0]!.to, dec.fields.charge, "every entry points to its charge, and so to its statement");
  assert.equal((await m.get(grocer[0]!)).fields.review, "confirmed");
  assert.equal((await m.get(grocer[0]!)).fields.entry, undefined, "not business: confirmed, no entry");

  // A confirmed charge can't be answered again until its entry is reversed.
  assert.equal((await m.no("books.answer", { charges: [software[0]!], business: "no" })).code, "books.confirmed");
  assert.equal((await m.no("books.reverse", { entry: dec.id, why: " " })).code, "books.why");
  const rev = (await m.ok("books.reverse", { entry: dec.id, why: "Personal, not the company's" })).output as { id: string };
  const r = await m.get(rev.id);
  assert.deepEqual([r.fields.kind, r.fields.amount, r.fields.net], ["reversal", -2260, -2260]);
  assert.equal((await m.get(dec.id)).fields.reversed_by, rev.id);
  // Its charge needs a person again: its last answer is kept to change, but it can't be confirmed as it stands.
  assert.deepEqual([(await m.get(software[0]!)).fields.review, (await m.get(software[0]!)).fields.business], ["new", "yes"]);
  assert.equal((await m.no("books.confirm", { charges: [software[0]!] })).code, "books.not_ready");
  assert.equal((await m.no("books.reverse", { entry: dec.id, why: "again" })).code, "books.reversed");
  assert.equal((await m.no("books.reverse", { entry: rev.id, why: "back" })).code, "books.reversal");
  entries = await m.of(T.entry);
  assert.equal(entries.reduce((a, e) => a + Number(e.fields.amount), 0), -500, "owed: the credit only, once the Dec charge is reversed");

  // The next month's charges from a vendor with a rule come pre-filled.
  const next = CIBC.replace("December 18, 2025 to January 17, 2026", "January 18, 2026 to February 17, 2026")
    .replace(/^Jan (\d+) Jan (\d+)/gm, "Feb $1 Feb $2")
    .replace(/^Dec (\d+) Dec (\d+)/gm, "Jan $1 Jan $2")
    .replace("Payments -$40.00", "Payments -$41.00");
  const done = await m.ok("books.import", { text: next, source: "records/statements/card-2026-02.pdf" });
  const imp2 = done.output as { prefilled: number };
  assert.equal(imp2.prefilled, 2);
  cs = (await m.of(T.charge)).filter((c) => String(c.fields.as_of) >= "2026-01-20");
  const pre = byVendor(cs, "EXAMPLE SOFTWARE");
  assert.deepEqual(pre.map((c) => [c.fields.review, c.fields.business, c.fields.what_for, c.fields.hst_pct, c.fields.rule]), [
    ["prefilled", "yes", "Design software", 13, ans.rule],
    ["prefilled", "yes", "Design software", 13, ans.rule],
  ]);

  // Every write was an action, journaled: undo takes the whole import back, statement and charges.
  await m.ok("history.undo", { change: done.change });
  assert.equal((await m.of(T.charge)).length, 6);
  assert.equal((await m.of(T.statement)).length, 1);
  await m.stop();
});

test("books: a company account's charges are confirmed with no loan entry; rules are changed, not doubled", async () => {
  const m = await setup();
  await m.ok("books.setup", { incorporated_on: "2026-01-01", hst_registered_on: "2026-01-01" });
  await m.ok("books.import", { text: RBC, source: "records/bank/2026-01.pdf" });
  const cs = await m.of(T.charge);
  assert.deepEqual(cs.map((c) => [c.fields.txn, c.fields.review, c.fields.paid_by]).sort(), [
    ["deposit", "none", "company"],
    ["deposit", "none", "company"],
    ["withdrawal", "new", "company"],
    ["withdrawal", "new", "company"],
  ].sort());
  // The next statement starts on the day this one ends, as a bank's do: not an overlap.
  const after = RBC.replace("From January 1, 2026 to January 31, 2026", "From January 31, 2026 to February 28, 2026").replace(/(\d\d) Jan/g, "$1 Feb");
  await m.ok("books.import", { text: after, source: "records/bank/2026-02.pdf", dry: true });
  const fee = cs.find((c) => c.fields.description === "Monthly fee")!;
  await m.ok("books.answer", { charges: [fee.id], business: "yes", what_for: "Bank fee", hst_pct: 0 });
  assert.deepEqual((await m.ok("books.confirm", { charges: [fee.id] })).output, { confirmed: 1, entries: 0, total: 0, hst: 0 });
  assert.equal((await m.no("books.answer", { charges: [cs.find((c) => c.fields.txn === "deposit")!.id], business: "no" })).code, "books.nothing");

  const a = (await m.ok("books.rule", { pattern: "sample phone", business: "part", business_pct: 50, what_for: "Phone" })).output as { id: string };
  const b = (await m.ok("books.rule", { pattern: "Sample Phone", business: "part", business_pct: 60, what_for: "Phone" })).output as { id: string };
  assert.equal(a.id, b.id);
  assert.equal((await m.get(a.id)).fields.business_pct, 60);
  await m.ok("books.rule", { pattern: "Sample Phone", business: "part", business_pct: 60, retire: true });
  assert.equal((await m.get(a.id)).fields.status, "superseded");
  assert.equal((await m.no("books.setup", { incorporated_on: "2026-02-01", hst_registered_on: "2026-01-01" })).code, "books.date");
  await m.stop();
});

test("books: an answer can go in the books in the same change, with the receipt's tax; one undo takes both back", async () => {
  const m = await setup();
  await m.ok("books.setup", { incorporated_on: "2026-01-01", hst_registered_on: "2026-01-10" });
  await m.ok("books.import", { text: CIBC, source: "records/statements/card-2026-01.pdf" });
  const cs = await m.of(T.charge);
  const hosting = byVendor(cs, "SAMPLE CLOUD HOSTING").map((c) => c.id);
  const domains = byVendor(cs, "DEMO DOMAINS INC").map((c) => c.id);

  // After the HST registration, a business charge needs the tax its receipt shows: nothing is written without it.
  const noTax = await m.no("books.answer", { charges: domains, business: "yes", what_for: "Domain names", book: true });
  assert.equal(noTax.code, "books.not_ready");
  assert.match(noTax.message, /needs the tax its receipt shows/);
  assert.equal((await m.get(domains[0]!)).fields.review, "new");
  // books.confirm holds to the same: an answer with no tax can't be confirmed later either.
  await m.ok("books.answer", { charges: domains, business: "yes", what_for: "Domain names" });
  assert.equal((await m.no("books.confirm", { charges: domains })).code, "books.not_ready");
  // Before the registration there is no tax to claim, so none is asked for.
  const early = await m.ok("books.answer", { charges: hosting, business: "yes", what_for: "Website hosting", book: true });
  assert.deepEqual((early.output as { booked: unknown }).booked, { entries: 1, total: 798, hst: 0 });
  await m.ok("history.undo", { change: early.change });

  // With the tax, it is answered and in the books at once: the charge confirmed, its loan entry written.
  const done = await m.ok("books.answer", { charges: domains, business: "yes", what_for: "Domain names", hst_pct: 13, book: true });
  assert.deepEqual((done.output as { booked: unknown }).booked, { entries: 1, total: 1340, hst: 154 });
  const charge = await m.get(domains[0]!);
  assert.deepEqual([charge.fields.review, charge.fields.what_for, charge.fields.hst_pct], ["confirmed", "Domain names", 13]);
  assert.equal((await m.of(T.entry)).length, 1);

  // One undo takes the answer and the entry back together: the charge is as it was before (answered, no tax).
  await m.ok("history.undo", { change: done.change });
  assert.deepEqual([(await m.get(domains[0]!)).fields.review, (await m.get(domains[0]!)).fields.hst_pct], ["answered", undefined]);
  assert.equal((await m.of(T.entry)).length, 0);

  // Kept as the vendor's rule too, it is still one change, and one undo.
  const kept = await m.ok("books.answer", { charges: domains, business: "yes", what_for: "Domain names", hst_pct: 13, book: true, remember: true });
  await m.ok("history.undo", { change: kept.change });
  assert.equal((await m.get(domains[0]!)).fields.review, "answered");
  assert.equal((await m.of(T.rule)).length, 0);

  // Not business needs no tax, and writes no entry.
  const grocer = byVendor(cs, "FICTIONAL GROCER").map((c) => c.id);
  assert.deepEqual((await m.ok("books.answer", { charges: grocer, business: "no", book: true })).output, { answered: 1, booked: { entries: 0, total: 0, hst: 0 } });

  // Taken back out later: its entry is reversed, never deleted, and the answer is kept to change.
  await m.ok("books.answer", { charges: domains, business: "yes", what_for: "Domain names", hst_pct: 13, book: true });
  assert.equal((await m.no("books.unbook", { charges: [...domains, ...hosting], why: "Wrong vendor" })).code, "books.not_booked");
  const out = await m.ok("books.unbook", { charges: [...domains, ...grocer], why: "Answered the wrong vendor" });
  assert.deepEqual(out.output, { charges: 2, reversed: 1, total: 1340 });
  const back = await m.get(domains[0]!);
  assert.deepEqual([back.fields.review, back.fields.what_for, back.fields.entry], ["answered", "Domain names", undefined]);
  assert.equal((await m.get(grocer[0]!)).fields.review, "answered");
  const entries = await m.of(T.entry);
  assert.deepEqual(entries.map((e) => e.fields.amount).sort(), [-1340, 1340].sort());
  // Undo of the take-out puts it back in the books as it was.
  await m.ok("history.undo", { change: out.change });
  assert.equal((await m.get(domains[0]!)).fields.review, "confirmed");
  assert.equal((await m.of(T.entry)).length, 1);
  await m.stop();
});

test("books: sales invoices are made, matched to the deposits that paid them, part paid with a reason, written off, never deleted", async () => {
  const m = await setup();
  await m.ok("books.setup", { incorporated_on: "2025-12-01", hst_registered_on: "2026-01-01" });
  await m.ok("books.import", { text: RBC, source: "records/bank/2026-01.pdf" });
  const cs = await m.of(T.charge);
  const [dep1, dep2] = cs.filter((c) => c.fields.txn === "deposit").sort((a, b) => String(a.fields.as_of).localeCompare(String(b.fields.as_of)));
  const fee = cs.find((c) => c.fields.description === "Monthly fee")!;
  const base = { client: "Sample Studio Ltd.", what_for: "Design review", sent_on: "2026-01-02", due_on: "2026-01-31" };

  // What an invoice needs, and no HST on one sent before the registration.
  assert.equal((await m.no("books.invoice", { ...base, client: " ", amount: 100 })).code, "books.client");
  assert.equal((await m.no("books.invoice", { ...base, due_on: "2026-01-01", amount: 100 })).code, "books.date");
  assert.equal((await m.no("books.invoice", { ...base, sent_on: "2025-12-20", amount: 10000, hst: 1300 })).code, "books.hst");

  // $221.24 + $28.76 HST = $250.00, as the first deposit; and $400.00 + $52.00 HST.
  const a = (await m.ok("books.invoice", { ...base, number: "1001", amount: 22124, hst: 2876 })).output as { id: string; total: number; state: string };
  assert.deepEqual([a.total, a.state], [25000, "sent"]);
  const b = (await m.ok("books.invoice", { ...base, client: "Example Customer Ltd.", what_for: "Site plan drawings", amount: 40000, hst: 5200 })).output as { id: string };
  const inv = invoiceOf(await m.get(a.id));
  assert.deepEqual([inv.client, inv.number, inv.total, inv.paid, inv.owing, inv.state], ["Sample Studio Ltd.", "1001", 25000, 0, 25000, "sent"]);
  assert.equal(invoiceStand(inv, "2026-01-15"), "unpaid");
  assert.equal(invoiceStand(inv, "2026-02-01"), "overdue");

  // Matched to the deposit that paid it in full: paid, linked, and the deposit knows its invoice.
  assert.equal((await m.no("books.paid", { invoice: a.id, deposit: fee.id })).code, "books.not_deposit");
  const paid = await m.ok("books.paid", { invoice: a.id, deposit: dep1!.id });
  assert.deepEqual(paid.output, { invoice: a.id, paid: 25000, owing: 0, state: "paid" });
  assert.equal(invoiceStand(invoiceOf(await m.get(a.id)), "2026-03-01"), "paid");
  assert.equal((await m.get(dep1!.id)).fields.invoice, a.id);
  const by = (await m.read().links(a.id, { type: "paid_by", dir: "out" }, { limit: 5 })).items as Link[];
  assert.deepEqual(by.map((l) => l.to), [dep1!.id]);
  assert.equal((await m.no("books.paid", { invoice: b.id, deposit: dep1!.id })).code, "books.matched", "a deposit pays one invoice");
  assert.equal((await m.no("books.paid", { invoice: a.id, deposit: dep2!.id })).code, "books.paid");
  assert.equal((await m.no("books.invoice", { id: a.id, state: "written_off", why: "x" })).code, "books.paid");

  // A deposit that isn't what is owing needs a reason: a part payment.
  const short = await m.no("books.paid", { invoice: b.id, deposit: dep2!.id });
  assert.equal(short.code, "books.amount");
  assert.match(short.message, /deposit is \$250\.00, but \$452\.00 is owing/);
  const part = await m.ok("books.paid", { invoice: b.id, deposit: dep2!.id, why: "Part payment, the rest next month" });
  assert.deepEqual(part.output, { invoice: b.id, paid: 25000, owing: 20200, state: "sent" });
  assert.equal((await m.get(dep2!.id)).fields.match_why, "Part payment, the rest next month");
  assert.equal((await m.no("books.invoice", { id: b.id, amount: 30000 })).code, "books.matched", "amounts stay while a deposit is matched");

  // A match is taken back, and one undo puts it back.
  const back = await m.ok("books.unpaid", { invoice: b.id, deposit: dep2!.id, why: "Matched the wrong invoice" });
  assert.deepEqual(back.output, { invoice: b.id, paid: 0, owing: 45200 });
  assert.equal((await m.get(dep2!.id)).fields.invoice, undefined);
  assert.equal((await m.read().links(b.id, { type: "paid_by", dir: "out" }, { limit: 5 })).items.length, 0);
  await m.ok("history.undo", { change: back.change });
  assert.equal(invoiceOf(await m.get(b.id)).paid, 25000);
  assert.equal((await m.get(dep2!.id)).fields.invoice, b.id);

  // Written off, never deleted: nothing owing, no more deposits, and sent again brings it back.
  assert.equal((await m.no("books.invoice", { id: b.id, state: "written_off" })).code, "books.why");
  await m.ok("books.invoice", { id: b.id, state: "written_off", why: "Client closed; the rest won't come" });
  const off = invoiceOf(await m.get(b.id));
  assert.deepEqual([off.state, off.owing, off.paid, off.why], ["written_off", 0, 25000, "Client closed; the rest won't come"]);
  assert.equal(invoiceStand(off, "2026-03-01"), "written_off");
  assert.equal((await m.no("books.paid", { invoice: b.id, deposit: dep1!.id })).code, "books.written_off");
  await m.ok("books.invoice", { id: b.id, state: "sent" });
  assert.deepEqual([invoiceOf(await m.get(b.id)).state, invoiceOf(await m.get(b.id)).why], ["sent", undefined]);

  // Undo of a match: the invoice is owing again and the deposit is free.
  await m.ok("history.undo", { change: paid.change });
  assert.deepEqual([invoiceOf(await m.get(a.id)).state, invoiceOf(await m.get(a.id)).paid, (await m.get(dep1!.id)).fields.invoice], ["sent", 0, undefined]);
  assert.equal((await m.of(T.invoice)).length, 2);
  await m.stop();
});
