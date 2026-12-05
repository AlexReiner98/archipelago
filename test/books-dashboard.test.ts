import assert from "node:assert/strict";
import { test } from "node:test";
import type { ActionInvoke } from "../spec/action.ts";
import type { GraphRead, Item } from "../spec/graph.ts";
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
import books from "../plugins/books/index.ts";
import dashboard, { NOTE, TALK, titleOf } from "../plugins/books-dashboard/index.ts";
import { cash, compact, costsByMonth, dollars, inOut, missing, monthsFrom, owed, ranked, spanOf, ticks, totals, UNSORTED, type Books } from "../plugins/books-dashboard/figures.ts";

// A made-up business: no real vendor, name or amount.
let k = 0;
const item = (type: string, fields: Item["fields"]): Item => ({ id: `t${++k}`, type, fields: { status: "current", ...fields } });
const settings = item("books_settings", { incorporated_on: "2026-01-01", hst_registered_on: "2026-01-01", year_end: "12-31" });
const chqJan = item("books_statement", { account: "Chequing", paid_by: "company", period_from: "2026-01-01", period_to: "2026-01-31", stated: { opening: 0, closing: 288700 } });
const chqMar = item("books_statement", { account: "Chequing", paid_by: "company", period_from: "2026-03-01", period_to: "2026-03-31", stated: { opening: 288700, closing: 250000 } });
const card = item("books_statement", { account: "Card", paid_by: "owner", period_from: "2026-01-01", period_to: "2026-03-31", stated: {} });
const deposit = item("books_charge", { as_of: "2026-01-10", amount: -300000, paid_by: "company", txn: "deposit", review: "none", description: "e-Transfer EXAMPLE CUSTOMER LTD" });
const software = item("books_charge", { as_of: "2026-01-15", amount: 11300, paid_by: "company", txn: "withdrawal", review: "confirmed", business: "yes", hst_pct: 13, expense: "Software", vendor: "EXAMPLE SOFTWARE" });
const hosting = item("books_charge", { as_of: "2026-03-05", amount: 20000, paid_by: "owner", txn: "charge", review: "confirmed", business: "part", business_pct: 50, hst_pct: 13, expense: "Hosting", vendor: "SAMPLE CLOUD HOSTING" });
const unanswered = item("books_charge", { as_of: "2026-03-06", amount: 5000, paid_by: "owner", txn: "charge", review: "new", vendor: "DEMO DOMAINS INC" });
const personal = item("books_charge", { as_of: "2026-03-07", amount: 4000, paid_by: "owner", txn: "charge", review: "confirmed", business: "no", vendor: "FICTIONAL GROCER" });
const plain = item("books_charge", { as_of: "2026-03-09", amount: 2260, paid_by: "owner", txn: "charge", review: "confirmed", business: "yes", hst_pct: 13, vendor: "SAMPLE PHONE CO" });
const hostingEntry = item("books_entry", { kind: "owed", as_of: "2026-03-05", amount: 10000, hst: 1150, net: 8850, charge: hosting.id });
const phoneEntry = item("books_entry", { kind: "owed", as_of: "2026-03-09", amount: 2260, hst: 260, net: 2000, charge: plain.id });
const B: Books = { settings, statements: [chqJan, chqMar, card], charges: [deposit, software, hosting, unanswered, personal, plain], entries: [hostingEntry, phoneEntry] };

test("figures: the months a range covers, from the company's year end", () => {
  assert.deepEqual(spanOf(B, "all"), { from: "2026-01", to: "2026-03" });
  assert.deepEqual(spanOf(B, "year"), { from: "2026-01", to: "2026-03" });
  // A June year end: March 2026 is in the year that started July 2025, cut at the first month in the books.
  assert.deepEqual(spanOf({ ...B, settings: item("books_settings", { year_end: "06-30" }) }, "year"), { from: "2026-01", to: "2026-03" });
  const later = { ...B, charges: [...B.charges, item("books_charge", { as_of: "2026-08-02", amount: 100, paid_by: "owner", review: "new" })] };
  assert.deepEqual(spanOf({ ...later, settings: item("books_settings", { year_end: "06-30" }) }, "year"), { from: "2026-07", to: "2026-08" });
  assert.deepEqual(spanOf(later, "twelve"), { from: "2026-01", to: "2026-08" });
  assert.equal(spanOf({ statements: [], charges: [], entries: [] }, "year"), undefined);
  assert.deepEqual(monthsFrom("2025-11", "2026-02"), ["2025-11", "2025-12", "2026-01", "2026-02"]);
});

test("figures: cash at each month's end, from the bank statements; a month with none is a gap, never guessed", () => {
  const w = spanOf(B, "all")!;
  const c = cash(B, w);
  assert.deepEqual(c.map((f) => [f.month, f.value, f.gap, f.ids]), [
    ["2026-01", 288700, false, [chqJan.id]],
    ["2026-02", 0, true, []],
    ["2026-03", 250000, false, [chqMar.id]],
  ]);
  // The card is the owner's: its statement is no cash of the company's.
  assert.ok(!c.some((f) => f.ids.includes(card.id)));
});

test("figures: money in and out of the bank, month by month, each back to its charges", () => {
  const io = inOut(B, spanOf(B, "all")!);
  assert.deepEqual(io.map((m) => [m.month, m.in.value, m.out.value]), [["2026-01", 300000, 11300], ["2026-02", 0, 0], ["2026-03", 0, 0]]);
  assert.deepEqual(io[0]!.in.ids, [deposit.id]);
  // February has no chequing statement: its figures are short, and say so.
  assert.deepEqual(io.map((m) => m.gap), [false, true, false]);
  assert.equal(io[0]!.out.key, "out:2026-01");
});

test("figures: costs are the company's share of charges in the books, less the tax back; personal and unanswered ones aren't", () => {
  const w = spanOf(B, "all")!;
  // Software 113.00 at 13% → 100.00; half of hosting 200.00 → 100.00, less 11.50 → 88.50; the phone 22.60 → 20.00.
  assert.deepEqual(costsByMonth(B, w).map((f) => [f.month, f.value]), [["2026-01", 10000], ["2026-02", 0], ["2026-03", 10850]]);
  assert.deepEqual(ranked(B, w, "kind").map((f) => [f.label, f.value, f.ids.length]), [["Software", 10000, 1], ["Hosting", 8850, 1], [UNSORTED, 2000, 1]]);
  assert.deepEqual(ranked(B, w, "vendor").map((f) => f.label), ["Example Software", "Sample Cloud Hosting", "Sample Phone Co"]);
  // Past `top`, the rest are one bar that keeps every id.
  const two = ranked(B, w, "vendor", 1);
  assert.deepEqual(two.map((f) => [f.label, f.value, f.ids.length]), [["Example Software", 10000, 1], ["Everything else (2)", 10850, 2]]);
});

test("figures: what is owed to the owner, a running total that ends at what is owed now", () => {
  const w = spanOf(B, "all")!;
  assert.deepEqual(owed(B, w).map((f) => [f.month, f.value]), [["2026-01", 0], ["2026-02", 0], ["2026-03", 12260]]);
  // An entry before the range counts toward the level, but isn't listed behind a month in it.
  const early = item("books_entry", { as_of: "2025-12-20", amount: 500, hst: 0 });
  const o = owed({ ...B, entries: [...B.entries, early] }, w);
  assert.equal(o[0]!.value, 500);
  assert.ok(!o.some((f) => f.ids.includes(early.id)));
  // A reversal takes it back down.
  const back = item("books_entry", { kind: "reversal", as_of: "2026-03-20", amount: -2260, hst: -260 });
  assert.equal(owed({ ...B, entries: [...B.entries, back] }, w).pop()!.value, 10000);
});

test("figures: the headline totals, and how many charges may still change them", () => {
  const t = totals(B, spanOf(B, "all")!);
  assert.equal(t.cash?.value, 250000);
  assert.equal(t.costs.value, 20850);
  assert.equal(t.owed.value, 12260);
  assert.equal(t.taxBack.value, 1410);
  assert.deepEqual([t.toAnswer.value, t.toAnswer.ids], [1, [unanswered.id]]);
  assert.equal(totals({ ...B, statements: [card] }, spanOf(B, "all")!).cash, undefined);
});

test("figures: months a statement is missing for, per account", () => {
  assert.deepEqual(missing(B), [{ account: "Chequing", month: "2026-02" }]);
  const gone = { ...chqMar, fields: { ...chqMar.fields, status: "superseded" } };
  assert.deepEqual(missing({ ...B, statements: [chqJan, gone, card] }), []);
});

test("figures: amounts in words and on an axis", () => {
  assert.equal(dollars(123456), "$1,234.56");
  assert.equal(dollars(-500), "−$5.00");
  assert.equal(dollars(123456, true), "$1,235");
  assert.deepEqual([compact(90000), compact(1234500), compact(250000000)], ["$900", "$12K", "$2.5M"]);
  assert.deepEqual(ticks(288700), [0, 100000, 200000, 300000]);
  assert.deepEqual(ticks(100, -50).slice(0, 2), [-50, 0]);
});

// The conversations, through the actions, on a map in memory.
const BASE = "mem:/plugins/";
const probe: Plugin = { id: "probe", inject: ["action.invoke", "graph.read"], apply() {} };
const modules: Record<string, Plugin> = { graph, action, types, work, question, record, actor, links, schema, history, items, books, "books-dashboard": dashboard, probe };
const TREE: Entry[] = Object.keys(modules).map((id) => ({ id, plugin: `${id}.ts` }));

async function setup() {
  const rt = new Runtime();
  const errors: unknown[] = [];
  rt.onError = (_f, e) => errors.push(e);
  const loader = new Loader(rt, { base: BASE, import: async (url) => ({ default: modules[url.slice(BASE.length, -3)] }) });
  await loader.apply(TREE);
  await rt.settle();
  assert.deepEqual(errors, []);
  const as = (who: string) => loader.fiber("probe")!.ctx.intercept({ actor: { id: who, kind: "person" } });
  const invoke = (a: string, input: unknown, who = "person:pat@example.org") =>
    as(who).get<ActionInvoke>("action.invoke").invoke({ action: a, input: input as never, authority: { of: "human", basis: "test" }, reason: "test" });
  const ok = async (a: string, input: unknown, who?: string) => {
    const r = await invoke(a, input, who);
    assert.ok(r.ok, JSON.stringify(r));
    return r as Extract<typeof r, { ok: true }>;
  };
  const no = async (a: string, input: unknown) => {
    const r = await invoke(a, input);
    assert.ok(!r.ok, `expected a refusal: ${JSON.stringify(r)}`);
    return r.refused;
  };
  const read = () => as("person:pat@example.org").get<GraphRead>("graph.read");
  const get = async (id: string) => (await read().get([id]))[0] as Item;
  return { ok, no, read, get, stop: () => loader.apply([]) };
}

test("talk: a question about a figure, linked about the items behind it, keeping what it read", async () => {
  const m = await setup();
  try {
    const a = (await m.ok("items.create", { type: "record", title: "A made-up charge" })).output as { id: string };
    const r = await m.ok("books-dashboard.ask", { figure: "out:2026-03", shown: "$4,210.00 · money out · March 2026", ask: "Why is March so much higher than February?\nThe hosting plan, maybe?", about: [a.id] });
    const { talk } = r.output as { talk: string };
    const t = await m.get(talk);
    assert.equal(t.type, TALK);
    assert.equal(t.fields.title, "Why is March so much higher than February?");
    assert.equal(t.fields.asked, "Why is March so much higher than February?\nThe hosting plan, maybe?");
    assert.deepEqual([t.fields.status, t.fields.figure, t.fields.shown, t.fields.by], ["open", "out:2026-03", "$4,210.00 · money out · March 2026", "person:pat@example.org"]);
    const about = (await m.read().links(talk, { type: "about", dir: "out" })).items;
    assert.deepEqual(about.map((l) => l.to), [a.id]);

    assert.equal((await m.no("books-dashboard.ask", { figure: "out:2026-03", shown: "x", ask: "   " })).code, "books-dashboard.empty");
    assert.equal((await m.no("books-dashboard.ask", { figure: "nonsense", shown: "x", ask: "Why?" })).code, "books-dashboard.figure");
    assert.equal((await m.no("books-dashboard.ask", { figure: "out:2026-03", shown: "x", ask: "Why?", about: ["i_none"] })).code, "books-dashboard.missing");
    assert.equal((await m.no("books-dashboard.ask", { figure: "out:2026-03", shown: "x", ask: "Why?", about: Array.from({ length: 51 }, (_, i) => `i${i}`) })).code, "books-dashboard.too_many");
  } finally {
    await m.stop();
  }
});

test("talk: replies from two people, settled with an outcome, opened again by a later reply; each undone alone", async () => {
  const m = await setup();
  try {
    const { talk } = (await m.ok("books-dashboard.ask", { figure: "kind:Hosting", shown: "$88.50 · costs · Hosting", ask: "Is hosting a yearly plan?" })).output as { talk: string };
    const r1 = await m.ok("books-dashboard.reply", { talk, say: "Yes: it renews every March." }, "person:sam@example.org");
    const { note } = r1.output as { note: string };
    const n1 = await m.get(note);
    assert.deepEqual([n1.type, n1.fields.text, n1.fields.talk, n1.fields.by], [NOTE, "Yes: it renews every March.", talk, "person:sam@example.org"]);
    assert.deepEqual((await m.read().links(note, { type: "part_of", dir: "out" })).items.map((l) => l.to), [talk]);

    const s = await m.ok("books-dashboard.settle", { talk, outcome: "A one-off each year: no change needed." });
    let t = await m.get(talk);
    assert.deepEqual([t.fields.status, t.fields.outcome], ["decided", "A one-off each year: no change needed."]);
    assert.match(String(t.fields.decided_on), /^\d{4}-\d{2}-\d{2}$/);

    const r2 = await m.ok("books-dashboard.reply", { talk, say: "It went up this year, though." });
    assert.equal((r2.output as { reopened: boolean }).reopened, true);
    t = await m.get(talk);
    assert.equal(t.fields.status, "open");
    assert.equal(t.fields.outcome, undefined);

    // Undo takes back the reply that opened it: settled again, as it was.
    await m.ok("history.undo", { change: r2.change });
    t = await m.get(talk);
    assert.deepEqual([t.fields.status, t.fields.outcome], ["decided", "A one-off each year: no change needed."]);
    await m.ok("history.undo", { change: s.change });
    assert.equal((await m.get(talk)).fields.status, "open");

    assert.equal((await m.no("books-dashboard.reply", { talk: "i_none", say: "Hello" })).code, "books-dashboard.missing");
    assert.equal((await m.no("books-dashboard.settle", { talk: note, outcome: "x" })).code, "books-dashboard.missing");
  } finally {
    await m.stop();
  }
});

test("talk: a title is the first line, cut at a word", () => {
  assert.equal(titleOf("  Short one  "), "Short one");
  const long = "Why did the money going out of the bank account in March come to so much more than in any other month this year";
  const t = titleOf(long);
  assert.ok(t.length <= 81 && t.endsWith("…") && !t.includes("  "), t);
});
