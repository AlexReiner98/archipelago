/**
 * The share plugin (spec/share.md): the Northwind example of issue #99,
 * read and written as each person. Olive owns the map; Ari is an advisor;
 * Sam, Tess and Uma hold shares, each seeing their own holding and the
 * valuation; Sam's agent works with Sam's rights. All made-up data.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ActionInvoke, ActionMay, ActionRefusals, Outcome } from "../spec/action.ts";
import type { Committed, Fact, HeaderFor } from "../spec/changeset.ts";
import type { Actor, Json } from "../spec/common.ts";
import type { GraphRead, GraphWatch, Item } from "../spec/graph.ts";
import type { ShareCan, ShareCondition } from "../spec/share.ts";
import { Runtime, type Plugin } from "../runtime/core.ts";
import { Loader, type Entry } from "../runtime/loader.ts";
import action from "../plugins/action/index.ts";
import actor from "../plugins/actor/index.ts";
import graph from "../plugins/graph/index.ts";
import history from "../plugins/history/index.ts";
import items from "../plugins/items/index.ts";
import links from "../plugins/links/index.ts";
import record from "../plugins/record/index.ts";
import role, { ADMIN } from "../plugins/role/index.ts";
import rule from "../plugins/rule/index.ts";
import share from "../plugins/share/index.ts";
import { holds, sayWhen } from "../plugins/share/when.ts";
import { sayRole, sayWho } from "../plugins/share/view.ts";
import { sayAgent, type Agents } from "../plugins/share/agents-view.ts";
import { sayMembers, whenOf } from "../plugins/role/view.ts";
import { sightOf } from "../plugins/share/sight-view.ts";
import type { PluginDoc } from "../plugins/docs/read.ts";
import types from "../plugins/types/index.ts";
import work from "../plugins/work/index.ts";

const BASE = "mem:/plugins/";
const OLIVE = "person:olive@example.org";
const ARI = "person:ari@example.org";
const LEE = "person:lee@example.org";
const SAM = "person:sam@example.org";
const TESS = "person:tess@example.org";
const UMA = "person:uma@example.org";
const HELPER = "agent:sam-helper";

/** A person is `person:<email>`; anything else here is an agent: `agent:<name>`, or a person's AI client `<client>:<email>`. */
const person = (id: string): Actor => ({ id, kind: id.startsWith("person:") ? "person" : "agent" });

/** The plugins, with share's owners as given; a probe that writes raw facts as whoever it is told. */
async function setup(owners: string[] | null = [OLIVE], agents?: Record<string, string>) {
  const probe: Plugin = {
    id: "probe",
    inject: ["action.invoke", "action.register", "action.refusals", "action.may", "graph.read", "graph.watch", "types.define"],
    apply(ctx) {
      // Northwind's invoices: a kind of work with an amount and a client.
      ctx.get<{ flavour(d: unknown): void }>("types.define").flavour({ name: "invoice", base: "work", doc: "A bill.", fields: { amount: { kind: "number" }, client: { kind: "text" } } });
      // Books, as a plugin of its own would have them: approving an invoice and paying it, and a condition in code.
      const register = ctx.get<{ register(d: unknown): void }>("action.register");
      const graphRead = ctx.get<GraphRead>("graph.read");
      register.register({
        name: "probe.approve",
        title: "Approve an invoice",
        input: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
        async run(input: { id: string }, call: { caller: { actor?: { id: string } }; write(f: Fact[]): void }) {
          const [it] = await graphRead.get([input.id]);
          if (!it) throw new Error(`${input.id} isn't there`);
          call.write(link(`ap_${input.id}_${(call.caller.actor?.id ?? "x").replace(/\W/g, "")}`, "approved_by", input.id, call.caller.actor?.id ?? "plugin:probe"));
          return null;
        },
      });
      register.register({
        name: "probe.pay",
        title: "Pay an invoice",
        input: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
        async run(input: { id: string }, call: { write(f: Fact[]): void }) {
          call.write([["+", input.id, "paid", true]]);
          return null;
        },
      });
      ctx.get<{ register(d: unknown): void }>("action.register").register({
        name: "probe.facts",
        title: "Write facts",
        input: { type: "object" },
        async run(input: { facts: Fact[] }, call: { write(f: Fact[]): void }) {
          call.write(input.facts);
          return null;
        },
      });
    },
  };
  // Asks share what people may do, and registers a condition in code, as a plugin like Books would.
  const asks: Plugin = {
    id: "asks",
    inject: ["share.can", "share.condition"],
    apply(ctx) {
      ctx.get<ShareCondition>("share.condition").register({
        name: "asks.within_limit",
        title: "within their approval limit",
        test: ({ item, my }) => typeof item?.fields.amount === "number" && my.some((m) => typeof m.limit === "number" && (item.fields.amount as number) <= m.limit),
      });
      ctx.get<ShareCondition>("share.condition").register({
        name: "asks.over_limit",
        title: "over their approval limit",
        test: ({ item, my }) => typeof item?.fields.amount === "number" && !my.some((m) => typeof m.limit === "number" && (item.fields.amount as number) <= m.limit),
      });
    },
  };
  const modules: Record<string, Plugin> = { graph, action, types, work, record, actor, links, items, share, role, rule, history, probe, asks };
  const ids0 = ["graph", "action", "types", "work", "record", "actor", "links", "items", "share", "role", "rule", "history", "probe", "asks"];
  const tree: Entry[] = ids0.map((id) => ({
    id,
    plugin: `${id}.ts`,
    ...(id === "share" && owners ? { config: { owners, ...(agents ? { agents } : {}) } } : {}),
    ...(id === "role" && owners ? { config: { admin: true } } : {}),
  }));
  const rt = new Runtime();
  const errors: unknown[] = [];
  rt.onError = (_f, e) => errors.push(e);
  const loader = new Loader(rt, { base: BASE, import: async (url) => ({ default: modules[url.slice(BASE.length, -3)] }) });
  await loader.apply(tree);
  await rt.settle();
  assert.deepEqual(errors, []);
  assert.deepEqual(loader.status().filter((s) => s.state !== "active"), []);
  const as = (id: string) => loader.fiber("probe")!.ctx.intercept({ actor: person(id) });
  /** An agent acting for a person in this call alone (box, edition 24): a plugin's agent used from its view. */
  const asFor = (agent: string, forWhom: string) => loader.fiber("probe")!.ctx.intercept({ actor: person(agent), for: person(forWhom) });
  const invoke = (id: string, a: string, input: unknown): Promise<Outcome> =>
    as(id).get<ActionInvoke>("action.invoke").invoke({ action: a, input: input as Json, authority: { of: id.startsWith("person:") ? "human" : "agent", basis: "test" }, reason: `test: ${a}` });
  const ok = async (id: string, a: string, input: unknown) => {
    const r = await invoke(id, a, input);
    assert.ok(r.ok, JSON.stringify(r));
    return (r as Extract<Outcome, { ok: true }>).output as Record<string, unknown>;
  };
  const refused = async (id: string, a: string, input: unknown) => {
    const r = await invoke(id, a, input);
    return r.ok ? "ok" : r.refused.code;
  };
  const read = (id: string) => as(id).get<GraphRead>("graph.read");
  /** Whether a person may run actions, before any input (action.may). */
  const may = (id: string, names: string[]) => as(id).get<ActionMay>("action.may").may(names);
  /** What a person's watch hears, from now on. */
  const hears = (id: string) => {
    const heard: Committed[] = [];
    const stop = as(id).get<GraphWatch>("graph.watch").watch({}, (c) => void heard.push(c));
    return { heard, stop };
  };
  const ids = (list: (Item | null)[]) => list.map((i) => i?.id ?? null);
  const can = (who: string, ids: string[]) => loader.fiber("asks")!.ctx.intercept({ actor: person(who) }).get<ShareCan>("share.can").can(ids);
  /** The same tree without share, and what asks it. */
  const unshare = () => loader.apply(tree.filter((e) => e.id !== "share" && e.id !== "role" && e.id !== "rule" && e.id !== "asks"));
  return { as, asFor, invoke, ok, refused, read, may, hears, ids, can, unshare, errors, stop: () => loader.apply([]) };
}

const node = (id: string, type: string, title: string, more: Record<string, Json> = {}): Fact[] => [
  ["+", id, "type", type],
  ["+", id, "title", title],
  ...Object.entries(more).map(([k, v]) => ["+", id, k, v] as Fact),
];
const link = (id: string, type: string, from: string, to: string, more: Record<string, Json> = {}): Fact[] => [
  ["+", id, "type", type],
  ["+", id, "from", from],
  ["+", id, "to", to],
  ...Object.entries(more).map(([k, v]) => ["+", id, k, v] as Fact),
];

/** Northwind, as Olive makes it. */
async function northwind(m: Awaited<ReturnType<typeof setup>>) {
  const facts: Fact[] = [
    ...[OLIVE, ARI, LEE, SAM, TESS, UMA].flatMap((p) => node(p, "actor", p.slice(7, p.indexOf("@")), { kind: "person", status: "active" })),
    ...node(HELPER, "actor", "Sam's agent", { kind: "agent", status: "active" }),
    ...node("g_adv", "group", "Advisors", { status: "active" }),
    ...node("g_sh", "group", "Shareholders", { status: "active" }),
    ...node("w_books", "work", "Company books"),
    ...node("w_inv7", "work", "Invoice 7", { amount: 4200 }),
    ...node("r_room", "record", "Shareholders' room"),
    ...node("r_val", "record", "Valuation, Dec 2026", { value: 12_000_000 }),
    ...node("r_h_sam", "record", "Sam's holding", { value: 30 }),
    ...node("r_h_tess", "record", "Tess's holding", { value: 25 }),
    ...node("r_h_uma", "record", "Uma's holding", { value: 10 }),
    ...node("w_plan", "work", "Olive's exit plan"),
    ...link("m_ari", "member_of", ARI, "g_adv"),
    ...link("m_lee", "member_of", LEE, "g_adv"),
    ...link("m_sam", "member_of", SAM, "g_sh"),
    ...link("m_tess", "member_of", TESS, "g_sh"),
    ...link("m_uma", "member_of", UMA, "g_sh"),
    ...link("a_helper", "acts_for", HELPER, SAM),
    ...link("s_books", "shared_with", "w_books", "g_adv", { can: "edit" }),
    ...link("s_room_sh", "shared_with", "r_room", "g_sh", { can: "see" }),
    ...link("s_room_adv", "shared_with", "r_room", "g_adv", { can: "edit" }),
    ...link("p_inv7", "part_of", "w_inv7", "w_books"),
    ...link("p_val", "part_of", "r_val", "r_room"),
    ...link("p_h_sam", "part_of", "r_h_sam", "w_books"),
    ...link("p_h_tess", "part_of", "r_h_tess", "w_books"),
    ...link("p_h_uma", "part_of", "r_h_uma", "w_books"),
    ...link("s_h_sam", "shared_with", "r_h_sam", SAM, { can: "see" }),
    ...link("s_h_tess", "shared_with", "r_h_tess", TESS, { can: "see" }),
    ...link("s_h_uma", "shared_with", "r_h_uma", UMA, { can: "see" }),
    ...link("ab_sam", "about", "r_h_sam", "r_val"),
    ...link("ab_tess", "about", "r_h_tess", "r_val"),
    ...link("ab_uma", "about", "r_h_uma", "r_val"),
  ];
  await m.ok(OLIVE, "probe.facts", { facts });
}

const FOUR = ["r_val", "r_h_sam", "r_h_tess", "w_plan"];

test("Northwind: each person gets only what is shared with them, and what it holds; Sam's agent reads as Sam", async () => {
  const m = await setup();
  try {
    await northwind(m);
    assert.deepEqual(m.ids(await m.read(OLIVE).get(FOUR)), FOUR);
    assert.deepEqual(m.ids(await m.read(ARI).get(FOUR)), ["r_val", "r_h_sam", "r_h_tess", null]);
    assert.deepEqual(m.ids(await m.read(SAM).get(FOUR)), ["r_val", "r_h_sam", null, null]);
    assert.deepEqual(m.ids(await m.read(HELPER).get(FOUR)), ["r_val", "r_h_sam", null, null]);
    // By type: Sam's records are the room, the valuation and his own holding.
    const records = async (who: string) => (await m.read(who).of("record")).items.map((i) => i.id);
    assert.deepEqual(await records(OLIVE), ["r_room", "r_val", "r_h_sam", "r_h_tess", "r_h_uma"]);
    assert.deepEqual(await records(ARI), ["r_room", "r_val", "r_h_sam", "r_h_tess", "r_h_uma"]);
    assert.deepEqual(await records(SAM), ["r_room", "r_val", "r_h_sam"]);
    // Links: one end hidden hides the link. Sam sees his holding is about the valuation, and nothing of the others'.
    const about = async (who: string) => (await m.read(who).links("r_val", { type: "about", dir: "in" })).items.map((l) => l.id);
    assert.deepEqual(await about(OLIVE), ["ab_sam", "ab_tess", "ab_uma"]);
    assert.deepEqual(await about(SAM), ["ab_sam"]);
    assert.deepEqual((await m.read(SAM).links("r_h_sam", { type: "part_of", dir: "out" })).items, [], "w_books is hidden, so the part_of is");
    // Access links: the one that names Sam, and the room's share with his group; not who else is in it.
    assert.deepEqual((await m.read(SAM).links("r_h_sam", { type: "shared_with", dir: "out" })).items.map((l) => l.id), ["s_h_sam"]);
    assert.deepEqual((await m.read(SAM).links("g_sh", { type: "member_of", dir: "in" })).items.map((l) => l.id), ["m_sam"]);
    assert.deepEqual((await m.read(ARI).links("r_h_sam", { type: "shared_with", dir: "out" })).items, [], "Ari may edit the holding through the books, not share it: who has it is hidden");
    // share.can: what each may do.
    const can = (who: string) => m.can(who, ["r_val", "r_h_sam", "w_books", "w_plan"]);
    assert.deepEqual(await can(OLIVE), ["share", "share", "share", "share"]);
    assert.deepEqual(await can(ARI), ["edit", "edit", "edit", null]);
    assert.deepEqual(await can(SAM), ["see", "see", null, null]);
    assert.deepEqual(m.errors, []);
  } finally {
    await m.stop();
  }
});

test("Northwind writes: edit needs edit, a new part needs add, a share needs share; makers edit what they made; refusals say why", async () => {
  const m = await setup();
  try {
    await northwind(m);
    const set = (who: string, id: string, value: number) => m.refused(who, "items.set", { id, fields: { value } });
    assert.equal(await set(ARI, "r_val", 13_000_000), "ok", "Ari edits through the room");
    assert.equal(await set(SAM, "r_val", 1), "share.denied");
    const r = await m.invoke(SAM, "items.set", { id: "r_val", fields: { value: 1 } });
    assert.ok(!r.ok && /needs edit, and you may only see it/.test(r.refused.message), JSON.stringify(r));
    // Hidden: as if it weren't there.
    assert.equal(await m.refused(SAM, "items.set", { id: "r_h_tess", fields: { value: 99 } }), "items.missing");
    // A note about his holding: his to make, and to edit after.
    const note = (await m.ok(SAM, "items.create", { type: "work", title: "Ask about dividends" })).id as string;
    assert.equal(await m.refused(SAM, "items.link", { type: "about", from: note, to: "r_h_sam" }), "ok");
    assert.equal(await m.refused(SAM, "items.set", { id: note, fields: { title: "Ask about the dividend" } }), "ok");
    assert.equal((await m.read(SAM).get([note]))[0]?.fields.title, "Ask about the dividend");
    assert.equal((await m.read(TESS).get([note]))[0], null, "not shared with Tess");
    // A part of the room: Sam may only see it, so not add to it.
    assert.equal(await m.refused(SAM, "items.link", { type: "part_of", from: note, to: "r_room" }), "share.denied");
    // Sharing needs share: Olive may, Ari and Sam may not.
    assert.equal(await m.refused(ARI, "share.grant", { item: "r_h_sam", to: TESS, can: "see" }), "share.denied");
    assert.equal(await m.refused(SAM, "share.grant", { item: "r_h_sam", to: TESS, can: "see" }), "share.denied");
    assert.equal(await m.refused(SAM, "share.grant", { item: "r_h_tess", to: SAM, can: "see" }), "share.unknown");
    assert.equal(await m.refused(OLIVE, "share.grant", { item: "r_h_tess", to: "w_plan", can: "see" }), "share.not_an_actor");
    // Sam's agent is Sam, never more.
    assert.equal(await m.refused(HELPER, "items.set", { id: "r_val", fields: { value: 2 } }), "share.denied");
    assert.deepEqual(m.errors, []);
  } finally {
    await m.stop();
  }
});

test("a plugin's agent used for a person has their sight and rights in that call, and none of its own: the change is its, made for them", async () => {
  const m = await setup();
  const BOOKS = "agent:plugin/acme/books";
  try {
    await northwind(m);
    const read = (forWhom: string) => m.asFor(BOOKS, forWhom).get<GraphRead>("graph.read");
    const act = (forWhom: string, a: string, input: unknown) =>
      m.asFor(BOOKS, forWhom).get<ActionInvoke>("action.invoke").invoke({ action: a, input: input as Json, authority: { of: "agent", basis: "its view" }, reason: `test: ${a}` });
    // On its own the plugin's agent is no one the map knows: it sees nothing.
    assert.deepEqual(m.ids(await m.read(BOOKS).get(FOUR)), [null, null, null, null]);
    // For Olive, an owner, everything; for Sam, what Sam sees; for Ari, what Ari sees.
    assert.deepEqual(m.ids(await read(OLIVE).get(FOUR)), FOUR);
    assert.deepEqual(m.ids(await read(SAM).get(FOUR)), ["r_val", "r_h_sam", null, null]);
    assert.deepEqual(m.ids(await read(ARI).get(FOUR)), ["r_val", "r_h_sam", "r_h_tess", null]);
    // Writes are checked against the person: Ari may edit the valuation, Sam may not.
    const edited = await act(ARI, "items.set", { id: "r_val", fields: { value: 13_500_000 } });
    assert.ok(edited.ok, JSON.stringify(edited));
    assert.deepEqual([edited.committed!.header.actor, (edited.committed!.header as HeaderFor).for], [person(BOOKS), person(ARI)]);
    const no = await act(SAM, "items.set", { id: "r_val", fields: { value: 1 } });
    assert.equal(no.ok ? "ok" : no.refused.code, "share.denied");
    // What it makes for Sam is Sam's: he sees it and edits it after, and Tess doesn't see it.
    const made = await act(SAM, "items.create", { type: "work", title: "Dividend question" });
    assert.ok(made.ok, JSON.stringify(made));
    const note = (made.output as { id: string }).id;
    assert.equal(await m.refused(SAM, "items.set", { id: note, fields: { title: "The dividend" } }), "ok");
    assert.equal((await m.read(TESS).get([note]))[0], null);
    assert.deepEqual(m.errors, []);
  } finally {
    await m.stop();
  }
});

test("share.grant, share.who and share.revoke: a share given is seen at once, its level changed in place, and taken back", async () => {
  const m = await setup();
  try {
    await northwind(m);
    assert.equal((await m.read(TESS).get(["w_plan"]))[0], null);
    const given = await m.ok(OLIVE, "share.grant", { item: "w_plan", to: TESS, can: "see" });
    assert.equal((await m.read(TESS).get(["w_plan"]))[0]?.id, "w_plan");
    // Again at another level: the same link, its level changed.
    const again = await m.ok(OLIVE, "share.grant", { item: "w_plan", to: TESS, can: "edit" });
    assert.equal(again.link, given.link);
    assert.equal(await m.refused(TESS, "items.set", { id: "w_plan", fields: { title: "Exit plan, draft 2" } }), "ok");
    // Who: Olive sees everyone it is shared with and who it could be; Tess sees what she has.
    const olive = (await m.ok(OLIVE, "share.who", { item: "r_h_sam" })) as { you: string; shared: { to: string; can: string; through?: string }[]; choices?: unknown[] };
    assert.equal(olive.you, "share");
    assert.deepEqual(olive.shared.map((s) => [s.to, s.can, s.through ?? null]), [[SAM, "see", null], ["g_adv", "edit", "w_books"]]);
    assert.ok(olive.choices && olive.choices.length >= 8);
    const sam = (await m.ok(SAM, "share.who", { item: "r_h_sam" })) as { you: string; shared: { to: string }[]; choices?: unknown };
    assert.deepEqual([sam.you, sam.shared.map((s) => s.to), sam.choices], ["see", [SAM], undefined]);
    assert.equal(await m.refused(SAM, "share.who", { item: "r_h_tess" }), "share.unknown");
    // Taken back: gone for her from then on.
    await m.ok(OLIVE, "share.revoke", { link: given.link });
    assert.equal((await m.read(TESS).get(["w_plan"]))[0], null);
    assert.deepEqual(m.errors, []);
  } finally {
    await m.stop();
  }
});

test("groups and agents: a group made, someone added, an agent lent rights that end; leaving a group is yours to do", async () => {
  const m = await setup();
  try {
    await northwind(m);
    const board = (await m.ok(OLIVE, "share.group", { title: "Board" })).group as string;
    await m.ok(OLIVE, "share.grant", { item: "w_plan", to: board, can: "see" });
    const joined = (await m.ok(OLIVE, "share.join", { actor: UMA, group: board })).link as string;
    assert.equal((await m.read(UMA).get(["w_plan"]))[0]?.id, "w_plan");
    assert.equal(await m.refused(UMA, "share.join", { actor: TESS, group: board }), "share.denied", "adding someone needs share on the group");
    assert.equal(await m.refused(UMA, "share.revoke", { link: joined }), "ok", "leaving is hers");
    assert.equal((await m.read(UMA).get(["w_plan"]))[0], null);
    // Sam lends his agent see, until a date that has passed: it sees nothing more of his.
    await m.ok(OLIVE, "probe.facts", { facts: [["-", "a_helper", "type", "acts_for"], ["-", "a_helper", "from", HELPER], ["-", "a_helper", "to", SAM]] });
    assert.deepEqual(m.ids(await m.read(HELPER).get(["r_h_sam"])), [null]);
    await m.ok(SAM, "share.act_for", { agent: HELPER, can: "see", until: "2020-01-01" });
    assert.deepEqual(m.ids(await m.read(HELPER).get(["r_h_sam"])), [null], "ended");
    await m.ok(SAM, "share.act_for", { agent: HELPER, can: "see" });
    assert.deepEqual(m.ids(await m.read(HELPER).get(["r_h_sam"])), ["r_h_sam"]);
    // Lending someone else's rights is refused.
    const lent = await m.invoke(TESS, "probe.facts", { facts: link("a_tess", "acts_for", HELPER, SAM) });
    assert.ok(!lent.ok && lent.refused.code === "share.denied" && /must lead to you/.test(lent.refused.message), JSON.stringify(lent));
    // A group's maker may add people to it: Ari makes one, adds Lee, and shares the room with it.
    const desk = (await m.ok(ARI, "share.group", { title: "Advice desk" })).group as string;
    await m.ok(ARI, "share.join", { actor: LEE, group: desk });
    assert.equal(await m.refused(ARI, "share.grant", { item: "r_room", to: desk, can: "see" }), "share.denied", "Ari may edit the room, not share it");
    assert.equal(await m.refused(TESS, "share.join", { actor: TESS, group: desk }), "share.denied");
    assert.deepEqual(m.errors, []);
  } finally {
    await m.stop();
  }
});

test("a map that names no owners is open, as before: everyone sees and changes everything; the links are kept for when it does", async () => {
  const m = await setup(null);
  try {
    await northwind(m);
    assert.deepEqual(m.ids(await m.read(SAM).get(FOUR)), FOUR);
    assert.equal(await m.refused(SAM, "items.set", { id: "r_val", fields: { value: 1 } }), "ok");
    const who = (await m.ok(SAM, "share.who", { item: "r_h_sam" })) as { enforced: boolean; you: string; shared: unknown[]; choices?: unknown[] };
    assert.equal(who.enforced, false);
    // Open, everyone may share: the shares kept for later are listed, and who it could be shared with.
    assert.equal(who.you, "share");
    assert.ok(who.shared.length > 0);
    assert.ok((who.choices ?? []).length > 0);
  } finally {
    await m.stop();
  }
});

test("unloaded, share takes its policy, its trigger and its check down: the graph reads and writes whole again", async () => {
  const m = await setup();
  try {
    await northwind(m);
    assert.deepEqual(m.ids(await m.read(SAM).get(FOUR)), ["r_val", "r_h_sam", null, null]);
    await m.unshare();
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(m.ids(await m.read(SAM).get(FOUR)), FOUR);
    assert.equal(await m.refused(SAM, "items.set", { id: "r_val", fields: { value: 1 } }), "ok");
  } finally {
    await m.stop();
  }
});

/** The ids each set touches, set by set. */
const touched = (sets: Committed[]) => sets.map((c) => [...new Set(c.facts.map((f) => f[1]))].sort());

test("since and watch: a person hears only of what they see; an item taken away is heard of by those who saw it", async () => {
  const m = await setup();
  try {
    await northwind(m);
    const from = await m.read(SAM).now();
    const sam = m.hears(SAM);
    const ari = m.hears(ARI);
    // One set touching what Sam sees and what he doesn't, one touching only what he doesn't.
    await m.ok(OLIVE, "probe.facts", { facts: [["-", "r_val", "value", 12_000_000], ["+", "r_val", "value", 13_000_000], ["+", "w_plan", "note", "sell in 2028"]] });
    await m.ok(OLIVE, "probe.facts", { facts: [["+", "w_inv7", "note", "paid"]] });
    // Sam's holding goes, with every link it had.
    const gone: Fact[] = [
      ...(["type", "record", "title", "Sam's holding", "value", 30] as const).reduce<Fact[]>((a, _v, i, l) => (i % 2 ? a : [...a, ["-", "r_h_sam", l[i] as string, l[i + 1] as Json]]), []),
      ["-", "p_h_sam", "type", "part_of"], ["-", "p_h_sam", "from", "r_h_sam"], ["-", "p_h_sam", "to", "w_books"],
      ["-", "s_h_sam", "type", "shared_with"], ["-", "s_h_sam", "from", "r_h_sam"], ["-", "s_h_sam", "to", SAM], ["-", "s_h_sam", "can", "see"],
      ["-", "ab_sam", "type", "about"], ["-", "ab_sam", "from", "r_h_sam"], ["-", "ab_sam", "to", "r_val"],
    ];
    await m.ok(OLIVE, "probe.facts", { facts: gone });
    await new Promise((r) => setTimeout(r, 100));
    sam.stop();
    ari.stop();

    // Sam: the valuation's change, not the plan's; nothing of the invoice; his holding, its share and its about, not
    // its part_of the books he never saw.
    const forSam = [["r_val"], ["ab_sam", "r_h_sam", "s_h_sam"]];
    assert.deepEqual(touched(sam.heard), forSam);
    assert.deepEqual(touched((await m.read(SAM).since({ after: from })).items), forSam);
    // Ari, an advisor: the books and all in them, not the plan; the holding's share with Sam is not his to see.
    assert.deepEqual(touched(ari.heard), [["r_val"], ["w_inv7"], ["ab_sam", "p_h_sam", "r_h_sam"]]);
    // A set given in part comes without its reason or basis, which may name what he can't see; whole, with them.
    assert.deepEqual([sam.heard[0]!.header.reason, sam.heard[0]!.header.authority], ["", { of: "human" }]);
    assert.equal((await m.read(SAM).since({ after: from })).items[0]!.header.reason, "");
    // Olive hears it all, and why.
    assert.equal((await m.read(OLIVE).since({ after: from })).items.length, 3);
    assert.equal((await m.read(OLIVE).since({ after: from })).items[0]!.header.reason, "test: probe.facts");
  } finally {
    await m.stop();
  }
});

test("the journal: each person's history.list and history.get give only what they see; the whole map's reads are the owners'", async () => {
  const m = await setup();
  try {
    await northwind(m);
    await m.ok(OLIVE, "probe.facts", { facts: [["+", "w_plan", "note", "sell in 2028"]] });
    const plan = (await m.ok(OLIVE, "history.list", { limit: 1 })) as { items: { id: string; facts: Fact[] }[] };
    const set = plan.items[0]!.id;
    // Sam: the set that made Northwind, with only what he sees; the plan's set not at all.
    const list = (await m.ok(SAM, "history.list", { limit: 10 })) as { items: { id: string; facts: Fact[]; inverse: Fact[] }[] };
    assert.equal(list.items.length, 1);
    const ids = new Set(list.items[0]!.facts.map((f) => f[1]));
    assert.ok(ids.has("r_h_sam") && ids.has("r_val") && ids.has(SAM));
    for (const hidden of ["w_plan", "w_books", "r_h_tess", "g_adv", OLIVE]) assert.ok(!ids.has(hidden), hidden);
    assert.equal(list.items[0]!.inverse.length, list.items[0]!.facts.length);
    // Given in part: no reason. Olive's, whole: with it.
    assert.equal((list.items[0] as unknown as { header: { reason: string } }).header.reason, "");
    assert.equal((plan.items[0] as unknown as { header: { reason: string } }).header.reason, "test: probe.facts");
    assert.equal(await m.refused(SAM, "history.get", { change: set }), "history.unknown");
    assert.equal(await m.refused(OLIVE, "history.get", { change: set }), "ok");
    // The past, as at: only what Sam sees now.
    const at = (await m.ok(SAM, "history.at", { ids: ["r_h_sam", "w_plan"] })) as { items: { id: string }[]; missing?: string[] };
    assert.deepEqual(at.items.map((i) => i.id), ["r_h_sam"]);
    assert.deepEqual(at.missing, ["w_plan"]);
    // Reads of the whole map.
    for (const a of ["history.verify", "history.state", "history.snapshots", "history.checkpoint"]) {
      assert.equal(await m.refused(SAM, a, {}), "history.whole", a);
      assert.equal(await m.refused(OLIVE, a, {}), "ok", a);
    }
  } finally {
    await m.stop();
  }
});

test("acts_for's on: an agent lent rights on some items has them on those and their parts only", async () => {
  const m = await setup();
  try {
    await northwind(m);
    const AGENT = "agent:tess-helper";
    await m.ok(OLIVE, "probe.facts", { facts: node(AGENT, "actor", "Tess's agent", { kind: "agent", status: "active" }) });
    assert.equal(await m.refused(TESS, "share.act_for", { agent: AGENT, on: ["r_h_sam"] }), "share.on");
    await m.ok(TESS, "share.act_for", { agent: AGENT, on: ["r_h_tess"] });
    // Tess sees her holding and the valuation; her agent only her holding.
    assert.deepEqual(m.ids(await m.read(TESS).get(["r_h_tess", "r_val"])), ["r_h_tess", "r_val"]);
    assert.deepEqual(m.ids(await m.read(AGENT).get(["r_h_tess", "r_val"])), ["r_h_tess", null]);
    assert.deepEqual(await m.can(AGENT, ["r_h_tess", "r_val"]), ["see", null]);
  } finally {
    await m.stop();
  }
});

test("agents the config names act for their person: an agent on the machine has the rights of the person at it", async () => {
  const m = await setup([OLIVE], { "agent:machine": SAM });
  try {
    await northwind(m);
    assert.deepEqual(m.ids(await m.read("agent:machine").get(FOUR)), m.ids(await m.read(SAM).get(FOUR)));
    assert.deepEqual(m.ids(await m.read("agent:other").get(FOUR)), [null, null, null, null]);
  } finally {
    await m.stop();
  }
});

test("lending as someone with no node of their own (the person at a map without sign-in) makes it with the link", async () => {
  const m = await setup(null);
  try {
    await northwind(m);
    const NEW = "person:pat@example.org";
    const { link: id } = (await m.ok(NEW, "share.act_for", { agent: HELPER })) as { link: string };
    const [me, lent] = await m.read(OLIVE).get([NEW, id]);
    assert.equal(me?.fields.title, "Pat");
    assert.equal(lent?.fields.to, NEW);
  } finally {
    await m.stop();
  }
});

test("refusals: a person who doesn't see the whole map is given only their own; an owner, everyone's", async () => {
  const m = await setup();
  try {
    await northwind(m);
    assert.notEqual(await m.refused(ARI, "items.set", { id: "w_inv7", fields: { status: "nonsense" } }), "ok");
    assert.notEqual(await m.refused(SAM, "items.set", { id: "r_h_sam", fields: { value: 1 } }), "ok");
    const refusals = (id: string) => m.as(id).get<ActionRefusals>("action.refusals");
    const whose = async (id: string) => (await refusals(id).list()).items.map((r) => r.actor?.id);
    assert.deepEqual(await whose(SAM), [SAM]);
    assert.deepEqual(await whose(ARI), [ARI]);
    assert.deepEqual(await whose(OLIVE), [SAM, ARI]);
    // And as they are made.
    const heard: (string | undefined)[] = [];
    const stop = refusals(SAM).watch({}, (r) => void heard.push(r.actor?.id));
    await m.refused(ARI, "items.set", { id: "w_inv7", fields: { status: "nonsense" } });
    await m.refused(SAM, "items.set", { id: "r_h_sam", fields: { value: 2 } });
    stop();
    assert.deepEqual(heard, [SAM]);
  } finally {
    await m.stop();
  }
});

test("the page says whose items a plugin sees, by where it runs, and who sees an item", () => {
  const doc = (d: Partial<PluginDoc>) => ({ id: "x", side: "server", state: "on", position: [0], inject: [], provides: [], actions: [], places: [], ...d }) as PluginDoc;
  const server = sightOf(doc({ entries: [{ id: "x", side: "server", off: false }] }));
  assert.equal(server.length, 1);
  assert.match(server[0]!, /only what they see/);
  assert.match(server[0]!, /on its own.*every item/);
  assert.deepEqual(sightOf(doc({ side: "page" })), ["In the page, it reads the map as you, through the server: it sees only what you see."]);
  // A card with both sides says both.
  assert.equal(sightOf(doc({ entries: [{ id: "a", side: "server", off: false }, { id: "b", side: "page", off: false }] })).length, 2);
  // A box reads as its own agent, never as the person at the page.
  const box = sightOf(doc({ side: "page", config: { plugin: "ledger", boxes: [], origin: "http://127.0.0.1:5283" } }));
  assert.match(box[0]!, /box:ledger, never as you/);

  const who = { item: "r_val", owner: false, enforced: true, shared: [] };
  assert.match(sayWho({ ...who, enforced: false, you: "share" }), /Everyone on this map sees everything/);
  assert.equal(sayWho({ ...who, owner: true, you: "share" }), "Only the map's owners see this.");
  assert.equal(
    sayWho({ ...who, you: "see", shared: [{ link: "l1", to: "g_sh", name: "Shareholders", can: "see", through: "r_room", through_name: "Shareholders' room" }] }),
    "Shared with one person or group you can know of. You can see this.",
  );
});

// ---- Roles (issue #118): items on the map that grant their members what they may see, under conditions.

/** Northwind's invoices, and who looks after which clients. */
async function invoices(m: Awaited<ReturnType<typeof setup>>) {
  await m.ok(OLIVE, "probe.facts", {
    facts: [
      ...node("i_small", "invoice", "Invoice 8, Acme", { amount: 4200, client: "c_acme", maker: ARI }),
      ...node("i_big", "invoice", "Invoice 9, Bolt", { amount: 12_000, client: "c_bolt", maker: TESS }),
      ...node("i_none", "invoice", "Invoice 10, no amount yet", { client: "c_bolt" }),
      ["+", LEE, "clients", ["c_acme"]],
    ],
  });
}
const INVOICES = ["i_small", "i_big", "i_none"];

test("roles: Approvers see invoices under 10,000; $me and $my.<field>; roles nest; undone, gone", async () => {
  const m = await setup();
  try {
    await northwind(m);
    await invoices(m);
    const approvers = (await m.ok(OLIVE, "role.make", { title: "Approvers", grants: [{ can: "see", on: { kind: "invoice" }, when: { amount: { "<": 10_000 } } }] })).role as string;
    const makers = (await m.ok(OLIVE, "role.make", { title: "Makers", grants: [{ can: "edit", on: { kind: "invoice" }, when: { maker: "$me" } }] })).role as string;
    const managers = (await m.ok(OLIVE, "role.make", { title: "Account managers", grants: [{ can: "see", on: { kind: "invoice" }, when: { client: { in: "$my.clients" } } }] })).role as string;
    assert.deepEqual(m.ids(await m.read(ARI).get(INVOICES)), [null, null, null], "in no role yet");
    const joined = await m.invoke(OLIVE, "role.join", { actor: ARI, role: approvers });
    assert.ok(joined.ok);
    // Ari reads w_inv7's like: under 10,000 he sees, over it, nothing; with no amount, nothing.
    assert.deepEqual(m.ids(await m.read(ARI).get(INVOICES)), ["i_small", null, null]);
    assert.deepEqual(await m.can(ARI, INVOICES), ["see", null, null]);
    assert.deepEqual((await m.read(ARI).of("invoice")).items.map((i) => i.id), ["i_small"]);
    // $me: Tess made the big one, and may edit it; nothing else.
    await m.ok(OLIVE, "role.join", { actor: TESS, role: makers });
    assert.deepEqual(m.ids(await m.read(TESS).get(INVOICES)), [null, "i_big", null]);
    assert.equal(await m.refused(TESS, "items.set", { id: "i_big", fields: { amount: 11_000 } }), "ok");
    // $my.clients: Lee looks after Acme.
    await m.ok(OLIVE, "role.join", { actor: LEE, role: managers });
    assert.deepEqual(m.ids(await m.read(LEE).get(INVOICES)), ["i_small", null, null]);
    // Roles nest: a role in Approvers has what Approvers grants.
    const senior = (await m.ok(OLIVE, "role.make", { title: "Senior approvers" })).role as string;
    await m.ok(OLIVE, "role.join", { actor: senior, role: approvers });
    await m.ok(OLIVE, "role.join", { actor: UMA, role: senior });
    assert.deepEqual(m.ids(await m.read(UMA).get(INVOICES)), ["i_small", null, null]);
    // A member sees the role, and what it grants; others don't.
    assert.equal((await m.read(ARI).get([approvers]))[0]?.id, approvers);
    assert.equal((await m.read(SAM).get([approvers]))[0], null);
    // Undone, gone.
    await m.ok(OLIVE, "history.undo", { change: (joined as { change: string }).change });
    assert.deepEqual(m.ids(await m.read(ARI).get(INVOICES)), [null, null, null]);
    // A grant taken away: Lee no longer sees Acme's.
    await m.ok(OLIVE, "role.ungrant", { role: managers, grant: 0 });
    assert.deepEqual(m.ids(await m.read(LEE).get(INVOICES)), [null, null, null]);
    assert.deepEqual(m.errors, []);
  } finally {
    await m.stop();
  }
});

test("roles are the owners' to make and change: anyone else is refused, however they write", async () => {
  const m = await setup();
  try {
    await northwind(m);
    await invoices(m);
    const approvers = (await m.ok(OLIVE, "role.make", { title: "Approvers", grants: [{ can: "see", on: { kind: "invoice" } }] })).role as string;
    await m.ok(OLIVE, "role.join", { actor: ARI, role: approvers });
    assert.equal(await m.refused(ARI, "role.make", { title: "Mine" }), "share.denied");
    assert.equal(await m.refused(ARI, "role.grant", { role: approvers, can: "edit", on: { kind: "invoice" } }), "share.denied");
    // Adding someone needs share on the role, which only owners and admins have.
    const lee = await m.invoke(OLIVE, "share.grant", { item: LEE, to: ARI, can: "see" });
    assert.ok(lee.ok, JSON.stringify(lee));
    assert.equal(await m.refused(ARI, "role.join", { actor: LEE, role: approvers }), "share.denied");
    // Raw facts too: a role made by hand, or a member's grants changed.
    assert.equal(await m.refused(SAM, "probe.facts", { facts: node("r_mine", "role", "Mine", { grants: [{ can: "share", on: { kind: "record" } }] }) }), "share.denied");
    assert.equal(await m.refused(ARI, "probe.facts", { facts: [["-", approvers, "grants", [{ can: "see", on: { kind: "invoice" } }]], ["+", approvers, "grants", []]] }), "share.denied");
    // Grants are checked: a level needs on; seeing never tests code, the input or links.
    assert.equal(await m.refused(OLIVE, "role.grant", { role: approvers, can: "see" }), "role.grant");
    assert.equal(await m.refused(OLIVE, "role.grant", { role: approvers, can: "see", on: { kind: "invoice" }, when: { $check: "books.limit" } }), "role.grant");
    assert.equal(await m.refused(OLIVE, "role.grant", { role: approvers, can: "see", on: { kind: "invoice" }, when: { "links.approved_by": { ">": 1 } } }), "role.grant");
    assert.equal(await m.refused(OLIVE, "role.grant", { role: approvers, can: "see", on: { kind: "invoice" }, when: { amount: { "~": 1 } } }), "role.grant");
    assert.equal(await m.refused(OLIVE, "role.grant", { role: approvers, can: "see", on: { item: "w_nothing" } }), "role.grant");
    assert.equal(await m.refused(OLIVE, "role.grant", { role: approvers, can: "approve" }), "role.grant");
    assert.equal(await m.refused(OLIVE, "role.grant", { role: approvers, can: "books.approve", when: { "input.amount": { "<": 10 } } }), "ok");
    assert.deepEqual(m.errors, []);
  } finally {
    await m.stop();
  }
});

test("a condition means the same in the database as in code: each kind of test, read both ways", async () => {
  const m = await setup();
  try {
    await northwind(m);
    await invoices(m);
    const cases: Record<string, Json>[] = [
      { amount: 4200 },
      { amount: { "=": 4200.0 } },
      { amount: { "!=": 4200 } },
      { amount: { "<": 10_000 } },
      { amount: { "<=": 12_000 } },
      { amount: { ">": 4200 } },
      { amount: { ">=": 4200, "<": 5000 } },
      { client: { in: ["c_bolt", "c_none"] } },
      { client: { in: "$my.clients" } },
      { client: "$my.clients" },
      { maker: "$me" },
      { maker: { "!=": "$me" } },
      { title: { ">": "Invoice 9" } },
      { amount: { "<": "10000" } },
      { status: "draft" },
      {},
    ];
    const items = await m.read(OLIVE).get(INVOICES);
    const lee = (await m.read(OLIVE).get([LEE]))[0]!.fields;
    for (const when of cases) {
      const r = (await m.ok(OLIVE, "role.make", { title: `Case ${JSON.stringify(when)}`, grants: [{ can: "see", on: { kind: "invoice" }, when }] })).role as string;
      const joined = await m.invoke(OLIVE, "role.join", { actor: LEE, role: r });
      const sql = m.ids(await m.read(LEE).get(INVOICES));
      const me = [LEE, r];
      const code = await Promise.all(items.map(async (it) => ((await holds(when, { fields: it!.fields, me, my: [lee] })) ? it!.id : null)));
      assert.deepEqual(sql, code, `${JSON.stringify(when)}: ${sayWhen(when)}`);
      await m.ok(OLIVE, "history.undo", { change: (joined as { change: string }).change });
    }
    assert.equal(sayWhen({ amount: { "<": 10_000 }, status: "draft", maker: "$me" }), "amount under 10,000, status is draft and maker is you");
    assert.equal(sayWhen({ "links.approved_by": { "<": 2 } }), "fewer than 2 approved_by links");
  } finally {
    await m.stop();
  }
});

// ---- Grants on actions (issue #118, step 2).

test("grants on actions: Approvers approve under 10,000, refused over it in their words; held from everyone else; owners run any", async () => {
  const m = await setup();
  try {
    await northwind(m);
    await invoices(m);
    // Before any grant names it, anyone who sees the invoice may run it.
    assert.equal(await m.refused(ARI, "probe.pay", { id: "w_inv7" }), "ok");
    assert.deepEqual(await m.may(ARI, ["probe.approve", "probe.nothing"]), [{ may: true }, null], "no grant holds it yet; no such action");
    const approvers = (await m.ok(OLIVE, "role.make", {
      title: "Approvers",
      grants: [
        { can: "see", on: { kind: "invoice" }, when: { amount: { "<": 10_000 } } },
        { can: "probe.approve", on: { kind: "invoice" }, when: { amount: { "<": 10_000 } } },
      ],
    })).role as string;
    await m.ok(OLIVE, "role.join", { actor: ARI, role: approvers });
    assert.equal(await m.refused(ARI, "probe.approve", { id: "i_small" }), "ok");
    assert.equal((await m.read(ARI).links("i_small", { type: "approved_by", dir: "out" })).items.length, 1);
    const big = await m.invoke(ARI, "probe.approve", { id: "i_big" });
    assert.ok(!big.ok && big.refused.code === "share.denied", JSON.stringify(big));
    assert.equal(big.refused.message, "“Approve an invoice” is for Approvers, on any invoice, when amount under 10,000.");
    // Before any input: Ari may approve where the grant says, in its words; Sam may not, in the refusal's.
    assert.deepEqual(await m.may(ARI, ["probe.approve", "probe.pay"]), [{ may: true, where: "on any invoice, when amount under 10,000" }, { may: true }]);
    const [samMay] = await m.may(SAM, ["probe.approve"]);
    assert.ok(samMay && !samMay.may && /you are in none of them/.test(samMay.why) && !/Approvers/.test(samMay.why), JSON.stringify(samMay));
    assert.deepEqual(await m.may(OLIVE, ["probe.approve", "share.grant"]), [{ may: true }, { may: true }], "the owner, and share's own actions");
    // Held: Sam is in no role that grants it, and is told so without a role's name.
    const sam = await m.invoke(SAM, "probe.approve", { id: "r_h_sam" });
    assert.ok(!sam.ok && /you are in none of them/.test(sam.refused.message) && !/Approvers/.test(sam.refused.message), JSON.stringify(sam));
    // An item he can't see and one that isn't there are refused alike.
    const [a, b] = [await m.invoke(SAM, "probe.approve", { id: "r_h_tess" }), await m.invoke(SAM, "probe.approve", { id: "r_none" })];
    assert.deepEqual(a.ok ? null : a.refused.message, b.ok ? null : b.refused.message);
    // The owner runs any.
    assert.equal(await m.refused(OLIVE, "probe.approve", { id: "i_big" }), "ok");
    // A prefix grants a plugin's actions: probe.* to Shareholders lets Sam pay, and approve, wherever he may.
    const payers = (await m.ok(OLIVE, "role.make", { title: "Payers", grants: [{ can: "probe.*", on: { item: "r_h_sam" } }] })).role as string;
    await m.ok(OLIVE, "role.join", { actor: "g_sh", role: payers });
    assert.equal(await m.refused(SAM, "probe.approve", { id: "r_h_sam" }), "ok");
    assert.equal(await m.refused(SAM, "probe.pay", { id: "r_val" }), "share.denied", "on reaches his holding only");
    // An agent lent only see doesn't act with its person's grants.
    const AGENT = "agent:ari-helper";
    await m.ok(OLIVE, "probe.facts", { facts: node(AGENT, "actor", "Ari's agent", { kind: "agent", status: "active" }) });
    await m.ok(ARI, "share.act_for", { agent: AGENT, can: "see" });
    assert.equal(await m.refused(AGENT, "probe.approve", { id: "i_small" }), "share.denied");
    assert.equal((await m.may(AGENT, ["probe.approve"]))[0]?.may, false, "may says so before any input");
    await m.ok(ARI, "share.act_for", { agent: AGENT, can: "edit" });
    assert.equal(await m.refused(AGENT, "probe.approve", { id: "i_small" }), "ok");
    assert.deepEqual(await m.may(AGENT, ["probe.approve"]), [{ may: true, where: "on any invoice, when amount under 10,000" }]);
    assert.deepEqual(m.errors, []);
  } finally {
    await m.stop();
  }
});

test("grants on actions: input., links. and a condition a plugin wrote in code; role.* lets an admin change roles", async () => {
  const m = await setup();
  try {
    await northwind(m);
    await invoices(m);
    await m.ok(OLIVE, "probe.facts", { facts: [["+", UMA, "limit", 5000], ["+", TESS, "limit", 3000]] });
    const limited = (await m.ok(OLIVE, "role.make", {
      title: "Limited approvers",
      grants: [
        { can: "see", on: { kind: "invoice" } },
        { can: "probe.approve", on: { kind: "invoice" }, when: { $check: "asks.within_limit" } },
        { can: "probe.pay", on: { kind: "invoice" }, when: { "links.approved_by": { ">=": 1 } } },
      ],
    })).role as string;
    await m.ok(OLIVE, "role.join", { actor: UMA, role: limited });
    await m.ok(OLIVE, "role.join", { actor: TESS, role: limited });
    assert.equal(await m.refused(UMA, "probe.approve", { id: "i_small" }), "ok", "4,200 is within Uma's 5,000");
    const tess = await m.invoke(TESS, "probe.approve", { id: "i_small" });
    assert.ok(!tess.ok && tess.refused.message === "“Approve an invoice” is for Limited approvers, on any invoice, when within their approval limit.", JSON.stringify(tess));
    // Paying needs an approval first: counted on the map.
    assert.equal(await m.refused(TESS, "probe.pay", { id: "i_big" }), "share.denied");
    assert.equal(await m.refused(TESS, "probe.pay", { id: "i_small" }), "ok");
    // A grant of role.* lets its members change roles, which no one else may.
    const keepers = (await m.ok(OLIVE, "role.make", { title: "Role keepers", grants: [{ can: "role.*" }] })).role as string;
    await m.ok(OLIVE, "role.join", { actor: ARI, role: keepers });
    const made = await m.invoke(ARI, "role.make", { title: "Clerks" });
    assert.ok(made.ok, JSON.stringify(made));
    const granted = await m.invoke(ARI, "role.grant", { role: (made as unknown as { output: { role: string } }).output.role, can: "see", on: { kind: "invoice" } });
    assert.ok(granted.ok, JSON.stringify(granted));
    assert.equal(await m.refused(SAM, "role.make", { title: "Mine" }), "share.denied");
    // And undo what they did.
    assert.equal(await m.refused(ARI, "history.undo", { change: (granted as { change: string }).change }), "ok");
    assert.equal(await m.refused(ARI, "history.undo", { change: (made as { change: string }).change }), "ok");
    assert.deepEqual(m.errors, []);
  } finally {
    await m.stop();
  }
});

// ---- Rules (issue #118, step 3): items that refuse a change, with their own words.

test("rules: an invoice over 10,000 needs two approvals; the owner is bound too; stopped, undone, and never stopping a change to rules", async () => {
  const m = await setup();
  try {
    await northwind(m);
    await invoices(m);
    const says = "An invoice over 10,000 needs two approvals.";
    const made = await m.invoke(OLIVE, "rule.make", { says, applies: "probe.pay", on: { kind: "invoice" }, when: { amount: { ">=": 10_000 }, "links.approved_by": { "<": 2 } } });
    assert.ok(made.ok, JSON.stringify(made));
    const id = (made.output as { rule: string }).rule;
    // The owner is refused, in the rule's words, and the refusal is recorded as the rule's.
    const paid = await m.invoke(OLIVE, "probe.pay", { id: "i_big" });
    assert.ok(!paid.ok && paid.refused.code === "rule.refused" && paid.refused.message === says && paid.refused.by.plugin === "rule", JSON.stringify(paid));
    const refusals = (await m.as(OLIVE).get<ActionRefusals>("action.refusals").list({ by: "rule" })).items;
    assert.equal(refusals[0]?.refused.message, says);
    // Under 10,000 it doesn't hold; another action it doesn't apply to.
    assert.equal(await m.refused(OLIVE, "probe.pay", { id: "i_small" }), "ok");
    assert.equal(await m.refused(OLIVE, "items.set", { id: "i_big", fields: { note: "chased" } }), "ok");
    // One approval: still refused; two: paid.
    await m.ok(OLIVE, "probe.approve", { id: "i_big" });
    assert.equal(await m.refused(OLIVE, "probe.pay", { id: "i_big" }), "rule.refused");
    await m.ok(OLIVE, "probe.facts", { facts: link("ap_i_big_2", "approved_by", "i_big", TESS) });
    assert.equal(await m.refused(OLIVE, "probe.pay", { id: "i_big" }), "ok");
    // Links counted as the change leaves them: a change that adds the second approval and pays at once passes.
    await m.ok(OLIVE, "probe.facts", { facts: node("i_huge", "invoice", "Invoice 11", { amount: 50_000 }) });
    await m.ok(OLIVE, "probe.approve", { id: "i_huge" });
    const both = await m.invoke(OLIVE, "probe.facts", { facts: [...link("ap_huge_2", "approved_by", "i_huge", TESS), ["+", "i_huge", "paid", true]] });
    assert.ok(both.ok, JSON.stringify(both));
    // Rules are owners' and admins' to make: Ari is refused.
    assert.equal(await m.refused(ARI, "rule.make", { says: "No.", applies: "*", when: {} }), "share.denied");
    assert.equal(await m.refused(OLIVE, "rule.make", { says: "No.", applies: "pay", when: {} }), "rule.wrong");
    assert.equal(await m.refused(OLIVE, "rule.make", { says: "", applies: "*", when: {} }), "rule.wrong");
    // A rule that refuses everything still lets rules be stopped.
    const all = (await m.ok(OLIVE, "rule.make", { says: "The books are closed for the year.", applies: "*", when: {} })).rule as string;
    assert.equal(await m.refused(OLIVE, "items.set", { id: "r_val", fields: { value: 1 } }), "rule.refused");
    assert.equal(await m.refused(OLIVE, "rule.stop", { rule: all }), "ok");
    assert.equal(await m.refused(OLIVE, "items.set", { id: "r_val", fields: { value: 1 } }), "ok");
    // Stopped, it refuses nothing; the stop undone, it refuses again.
    const stop = await m.invoke(OLIVE, "rule.stop", { rule: id });
    await m.ok(OLIVE, "probe.facts", { facts: node("i_new", "invoice", "Invoice 12", { amount: 20_000 }) });
    assert.equal(await m.refused(OLIVE, "probe.pay", { id: "i_new" }), "ok");
    await m.ok(OLIVE, "history.undo", { change: (stop as { change: string }).change });
    await m.ok(OLIVE, "probe.facts", { facts: node("i_new2", "invoice", "Invoice 13", { amount: 20_000 }) });
    assert.equal(await m.refused(OLIVE, "probe.pay", { id: "i_new2" }), "rule.refused");
    // Changed: from 10,000 to 30,000.
    assert.equal(await m.refused(OLIVE, "rule.set", { rule: id, when: { amount: { ">=": 30_000 }, "links.approved_by": { "<": 2 } } }), "ok");
    assert.equal(await m.refused(OLIVE, "probe.pay", { id: "i_new2" }), "ok");
    assert.deepEqual(m.errors, []);
  } finally {
    await m.stop();
  }
});

test("rules: $me and a condition in code, tested on the item a link leads from", async () => {
  const m = await setup();
  try {
    await northwind(m);
    await invoices(m);
    await m.ok(OLIVE, "probe.facts", { facts: [["+", TESS, "limit", 3000]] });
    // No one approves what they made.
    await m.ok(OLIVE, "rule.make", { says: "No one approves an invoice they made.", applies: "probe.approve", on: { kind: "invoice" }, when: { maker: "$me" } });
    // Approvals past the approver's limit, by a condition the asks plugin wrote.
    await m.ok(OLIVE, "rule.make", { says: "That is over your approval limit.", applies: "probe.approve", on: { kind: "invoice" }, when: { $check: "asks.over_limit" } });
    const approvers = (await m.ok(OLIVE, "role.make", { title: "Approvers", grants: [{ can: "see", on: { kind: "invoice" } }, { can: "probe.approve", on: { kind: "invoice" } }] })).role as string;
    await m.ok(OLIVE, "role.join", { actor: ARI, role: approvers });
    await m.ok(OLIVE, "role.join", { actor: TESS, role: approvers });
    const ari = await m.invoke(ARI, "probe.approve", { id: "i_small" });
    assert.ok(!ari.ok && ari.refused.message === "No one approves an invoice they made.", JSON.stringify(ari));
    const tess = await m.invoke(TESS, "probe.approve", { id: "i_small" });
    assert.ok(!tess.ok && tess.refused.message === "That is over your approval limit.", JSON.stringify(tess));
    // Within it, she approves.
    await m.ok(OLIVE, "probe.facts", { facts: [["-", TESS, "limit", 3000], ["+", TESS, "limit", 5000]] });
    assert.equal(await m.refused(TESS, "probe.approve", { id: "i_small" }), "ok");
  } finally {
    await m.stop();
  }
});

// ---- The admin role (issue #118, step 4).

test("the admin role: made with a shared map; admins share what they see, make roles and rules, see people; its grants stay; owners stay the way in", async () => {
  const m = await setup();
  try {
    await northwind(m);
    const [admin] = await m.read(OLIVE).get([ADMIN]);
    assert.equal(admin?.fields.title, "Admins");
    assert.equal(admin?.fields.admin, true);
    // Before: Ari may edit the room, not share it, nor make roles.
    assert.equal(await m.refused(ARI, "share.grant", { item: "r_val", to: TESS, can: "see" }), "share.denied");
    assert.equal(await m.refused(ARI, "role.make", { title: "Clerks" }), "share.denied");
    await m.ok(OLIVE, "role.join", { actor: ARI, role: ADMIN });
    // An admin shares whatever he sees, makes roles and rules, and sees the people to put in them.
    assert.equal(await m.refused(ARI, "share.grant", { item: "r_val", to: TESS, can: "see" }), "ok");
    const clerks = (await m.ok(ARI, "role.make", { title: "Clerks", grants: [{ can: "see", on: { item: "w_books" } }] })).role as string;
    assert.equal((await m.read(ARI).get([SAM]))[0]?.id, SAM);
    assert.equal(await m.refused(ARI, "role.join", { actor: SAM, role: clerks }), "ok");
    assert.equal(await m.refused(ARI, "rule.make", { says: "Not on Sundays.", applies: "probe.pay", when: { day: "Sunday" } }), "ok");
    // But he doesn't see everything: the owner's plan is still hers.
    assert.equal((await m.read(ARI).get(["w_plan"]))[0], null);
    // The admin role's own grants stay; a role written by hand is refused even to an admin.
    assert.equal(await m.refused(ARI, "role.ungrant", { role: ADMIN, grant: 0 }), "role.admin");
    assert.equal(await m.refused(ARI, "probe.facts", { facts: [["+", clerks, "note", "by hand"]] }), "share.denied");
    assert.equal(await m.refused(ARI, "role.make", { title: "Fake admins", id: ADMIN }), "role.admin");
    // Owners stay the way in: Ari can't take Olive out of anything, and she runs all of it.
    assert.equal(await m.refused(OLIVE, "role.leave", { actor: ARI, role: ADMIN }), "ok");
    assert.equal(await m.refused(ARI, "role.make", { title: "Again" }), "share.denied");
    assert.deepEqual(m.errors, []);
  } finally {
    await m.stop();
  }
});

test("a map with no owners has no admin role: it is open, as before", async () => {
  const m = await setup(null);
  try {
    assert.equal((await m.read(OLIVE).get([ADMIN]))[0], null);
  } finally {
    await m.stop();
  }
});

// ---- What the page shows (issue #118, step 5).

test("who can see this names the role and its condition; share.roles and rule.list say roles and rules in words", async () => {
  const m = await setup();
  try {
    await northwind(m);
    await invoices(m);
    const approvers = (await m.ok(OLIVE, "role.make", { title: "Approvers", grants: [{ can: "see", on: { kind: "invoice" }, when: { amount: { "<": 10_000 } } }, { can: "probe.approve", on: { kind: "invoice" } }] })).role as string;
    await m.ok(OLIVE, "role.join", { actor: ARI, role: approvers });
    type Who = Parameters<typeof sayWho>[0];
    const ari = (await m.ok(ARI, "share.who", { item: "i_small" })) as unknown as Who;
    assert.deepEqual(ari.roles!.map((r) => sayRole(r)), ["Approvers: can see any invoice when amount under 10,000. You're in it."]);
    assert.equal(sayWho(ari), "Shared with one role you can know of. You can see this.");
    // Over 10,000 the grant doesn't hold, so it isn't named; Olive, who may share it, sees every role that reaches it.
    assert.deepEqual(((await m.ok(OLIVE, "share.who", { item: "i_big" })) as unknown as Who).roles, []);
    assert.equal(((await m.ok(OLIVE, "share.who", { item: "i_small" })) as unknown as Who).roles!.length, 1);
    // Sam isn't in it, and may not share the room: he isn't told of roles he isn't in.
    assert.deepEqual(((await m.ok(SAM, "share.who", { item: "r_val" })) as unknown as Who).roles, []);
    // The Roles view: Ari sees his role and that he may not change it; Olive may.
    const r = (await m.ok(ARI, "share.roles", {})) as unknown as { may: boolean; roles: { name: string; grants: { words: string }[]; members: { you: boolean }[] }[] };
    assert.equal(r.may, false);
    assert.deepEqual(r.roles.map((x) => [x.name, x.grants.map((g) => g.words), x.members.map((y) => y.you)]), [
      ["Approvers", ["can see any invoice when amount under 10,000", "may run probe.approve on any invoice"], [true]],
    ]);
    assert.equal(((await m.ok(OLIVE, "share.roles", {})) as { may: boolean }).may, true);
    // Rules in words, the ones on first; Ari, not an admin, may not list them.
    await m.ok(OLIVE, "rule.make", { says: "An invoice over 10,000 needs two approvals.", applies: "probe.pay", on: { kind: "invoice" }, when: { amount: { ">=": 10_000 }, "links.approved_by": { "<": 2 } } });
    const rules = (await m.ok(OLIVE, "rule.list", {})) as { rules: { words: string; stopped: boolean }[] };
    assert.deepEqual(rules.rules.map((x) => x.words), ["probe.pay on any invoice, when amount at least 10,000 and fewer than 2 approved_by links"]);
    assert.equal(await m.refused(ARI, "rule.list", {}), "share.denied");
    // Taken back, the share is gone at once.
    const given = await m.ok(OLIVE, "share.grant", { item: "w_plan", to: TESS, can: "see" });
    await m.ok(OLIVE, "share.revoke", { link: given.link });
    assert.equal((await m.read(TESS).get(["w_plan"]))[0], null);
  } finally {
    await m.stop();
  }
});

test("the Roles view's words: members, and a condition from its form", () => {
  assert.equal(sayMembers([]), "No one yet");
  assert.equal(sayMembers(["Ari"]), "Ari");
  assert.equal(sayMembers(["Ari", "Lee"]), "Ari and Lee");
  assert.equal(sayMembers(["Ari", "Lee", "Uma", "Sam"]), "Ari, Lee and 2 more");
  assert.deepEqual(whenOf("amount", "<", "10000"), { amount: { "<": 10_000 } });
  assert.deepEqual(whenOf("status", "=", "draft"), { status: "draft" });
  assert.deepEqual(whenOf("client", "in", "c_acme, c_bolt"), { client: { in: ["c_acme", "c_bolt"] } });
  assert.deepEqual(whenOf("client", "in", "$my.clients"), { client: { in: "$my.clients" } });
  assert.equal(whenOf("", "<", "1"), undefined);
});

/** Sam's AI client, as the Claude Code adapter names a session the host names Sam for. */
const SAMS_CLIENT = "claude-code:sam@example.org";

test("a person's AI client: lent their rights on its first call, once; narrowed in place; taken back, it stays back; undone, gone", async () => {
  const m = await setup();
  try {
    await northwind(m);
    // Before: it acts for no one, and can't be lent rights, since it isn't on the map.
    assert.deepEqual(m.ids(await m.read(SAMS_CLIENT).get(FOUR)), [null, null, null, null]);
    assert.equal(await m.refused(SAM, "share.act_for", { agent: SAMS_CLIENT }), "share.not_an_actor");
    // Its first call: made and lent Sam's rights, by Sam, in one change set. It reads as Sam does, no more.
    const first = await m.invoke(SAM, "share.agent", { client: "claude-code" });
    assert.ok(first.ok, JSON.stringify(first));
    const made = first.output as { agent: string; link: string; made: boolean };
    assert.equal(made.agent, SAMS_CLIENT);
    assert.equal(made.made, true);
    assert.deepEqual(m.ids(await m.read(SAMS_CLIENT).get(FOUR)), m.ids(await m.read(SAM).get(FOUR)));
    assert.deepEqual(await m.can(SAMS_CLIENT, FOUR), await m.can(SAM, FOUR));
    const [agent, lent] = await m.read(SAM).get([SAMS_CLIENT, made.link]);
    assert.equal(agent?.fields.title, "sam's claude-code");
    assert.deepEqual([lent?.fields.from, lent?.fields.to, lent?.fields.can], [SAMS_CLIENT, SAM, undefined], "his rights, all of them");
    // Its next sessions: nothing changes.
    assert.deepEqual((await m.ok(SAM, "share.agent", { client: "claude-code" })) as unknown, { agent: SAMS_CLIENT, made: false });
    // Never more than his: what he can't change, it can't; what he can, it can, in its own name.
    assert.equal(await m.refused(SAMS_CLIENT, "items.set", { id: "r_val", fields: { value: 1 } }), "share.denied");
    assert.equal(await m.refused(SAMS_CLIENT, "share.grant", { item: "r_h_sam", to: TESS, can: "see" }), "share.denied");
    // Narrowed: the same lending changes, so it is narrower, not one more beside it.
    const narrowed = (await m.ok(SAM, "share.act_for", { agent: SAMS_CLIENT, can: "see", on: ["r_h_sam"] })) as { link: string };
    assert.equal(narrowed.link, made.link);
    assert.equal((await m.read(SAM).links(SAMS_CLIENT, { type: "acts_for", dir: "out" })).items.length, 1);
    assert.deepEqual(m.ids(await m.read(SAMS_CLIENT).get(["r_h_sam", "r_val"])), ["r_h_sam", null]);
    assert.deepEqual(await m.can(SAMS_CLIENT, ["r_h_sam"]), ["see"]);
    // And widened again: what isn't given is taken off.
    await m.ok(SAM, "share.act_for", { agent: SAMS_CLIENT, can: "edit" });
    assert.deepEqual(m.ids(await m.read(SAMS_CLIENT).get(["r_h_sam", "r_val"])), ["r_h_sam", "r_val"]);
    // The Agents view's list: his client, what it may do.
    const mine = (await m.ok(SAM, "share.agents", {})) as unknown as Agents;
    const row = mine.agents.find((a) => a.id === SAMS_CLIENT)!;
    assert.deepEqual([row.name, row.client, row.link, row.can], ["sam's claude-code", "claude-code", made.link, "edit"]);
    assert.ok(mine.agents.some((a) => a.id === HELPER), "and the agent Olive's map lent his rights to");
    assert.equal(((await m.ok(TESS, "share.agents", {})) as unknown as Agents).agents.length, 0, "only his own");
    // Taken back: it acts for no one, and its next first call doesn't lend again.
    await m.ok(SAM, "share.revoke", { link: made.link });
    assert.deepEqual(m.ids(await m.read(SAMS_CLIENT).get(FOUR)), [null, null, null, null]);
    assert.deepEqual((await m.ok(SAM, "share.agent", { client: "claude-code" })) as unknown, { agent: SAMS_CLIENT, made: false });
    assert.deepEqual(m.ids(await m.read(SAMS_CLIENT).get(FOUR)), [null, null, null, null]);
    const back = ((await m.ok(SAM, "share.agents", {})) as unknown as Agents).agents.find((a) => a.id === SAMS_CLIENT)!;
    assert.equal(back.link, undefined, "listed, lending nothing");
    // Lent again from the view, as he chooses.
    await m.ok(SAM, "share.act_for", { agent: SAMS_CLIENT, can: "see" });
    assert.deepEqual(m.ids(await m.read(SAMS_CLIENT).get(["r_h_sam"])), ["r_h_sam"]);
    assert.deepEqual(m.errors, []);
  } finally {
    await m.stop();
  }
});

test("a person's AI client: only a person gives theirs; another's squatted name isn't taken over; the first lending undone is gone", async () => {
  const m = await setup();
  try {
    await northwind(m);
    assert.equal(await m.refused(HELPER, "share.agent", { client: "claude-code" }), "share.no_one", "an agent gives no one rights");
    assert.equal(await m.refused(SAM, "share.agent", { client: "Claude Code" }), "share.client");
    assert.equal(await m.refused(SAM, "share.agent", { client: "a:b" }), "share.client");
    // Tess puts an agent named for Uma's client on the map first: Uma's client isn't given Uma's rights through it.
    await m.ok(TESS, "probe.facts", { facts: node("claude-code:uma@example.org", "actor", "Uma's claude-code", { kind: "agent", status: "active" }) });
    assert.equal(await m.refused(UMA, "share.agent", { client: "claude-code" }), "share.not_yours");
    assert.deepEqual(m.ids(await m.read("claude-code:uma@example.org").get(["r_h_uma"])), [null]);
    // Undoing the first lending takes the agent away with it.
    const first = await m.invoke(SAM, "share.agent", { client: "claude-code" });
    assert.ok(first.ok && first.committed, JSON.stringify(first));
    await m.ok(SAM, "history.undo", { change: first.committed!.id });
    assert.deepEqual(m.ids(await m.read(OLIVE).get([SAMS_CLIENT])), [null]);
    assert.deepEqual(m.ids(await m.read(SAMS_CLIENT).get(["r_h_sam"])), [null]);
  } finally {
    await m.stop();
  }
});

/** People as a host that signs them in names them: by an account id, with nothing on the map to call them by. */
const PAT = "person:a_7c1e";
const JO = "person:a_9d2f";

test("a person's AI client: named as the host calls them, never by a bare id; one named from the id is renamed once, a chosen name stays", async () => {
  const m = await setup();
  try {
    await northwind(m);
    const title = async (id: string) => (await m.read(OLIVE).get([id]))[0]?.fields.title;
    // The host says what it calls Pat: their node and their client's agent are made with it.
    await m.ok(PAT, "share.agent", { client: "claude-code", name: "  pat@example.org " });
    assert.deepEqual([await title(PAT), await title("claude-code:a_7c1e")], ["pat@example.org", "pat@example.org's claude-code"]);
    // Jo came through a host that didn't say: named from the id, as before.
    await m.ok(JO, "share.agent", { client: "claude-code" });
    assert.deepEqual([await title(JO), await title("claude-code:a_9d2f")], ["A_9d2f", "A_9d2f's claude-code"]);
    // Their next session's host says: Jo and every client of theirs named from the id are renamed, in one change.
    const again = await m.invoke(JO, "share.agent", { client: "claude-code", name: "jo@example.org" });
    assert.ok(again.ok && again.committed, JSON.stringify(again));
    assert.deepEqual((again as Extract<Outcome, { ok: true }>).output as unknown, { agent: "claude-code:a_9d2f", made: false });
    assert.deepEqual([await title(JO), await title("claude-code:a_9d2f")], ["jo@example.org", "jo@example.org's claude-code"]);
    await m.ok(JO, "share.agent", { client: "codex", name: "jo@example.org" });
    assert.equal(await title("codex:a_9d2f"), "jo@example.org's codex");
    // A name chosen on the map stays: the host's is only for one still named from the id.
    await m.ok(JO, "items.set", { id: JO, fields: { title: "Jo" } });
    const quiet = await m.invoke(JO, "share.agent", { client: "claude-code", name: "jo@example.org" });
    assert.ok(quiet.ok && !quiet.committed, "nothing changes");
    assert.equal(await title(JO), "Jo");
    // Sam, a person named by email, keeps his name whatever a host says.
    await m.ok(SAM, "share.agent", { client: "claude-code", name: "Sam Example" });
    assert.equal(await title(SAM), "sam");
    assert.deepEqual(m.errors, []);
  } finally {
    await m.stop();
  }
});

test("a person's AI client: roles, grants on actions and rules hold for it exactly as for them", async () => {
  const m = await setup();
  try {
    await northwind(m);
    await invoices(m);
    const approvers = (await m.ok(OLIVE, "role.make", {
      title: "Approvers",
      grants: [
        { can: "see", on: { kind: "invoice" }, when: { amount: { "<": 10_000 } } },
        { can: "probe.approve", on: { kind: "invoice" }, when: { amount: { "<": 10_000 } } },
      ],
    })).role as string;
    await m.ok(OLIVE, "role.join", { actor: SAM, role: approvers });
    await m.ok(SAM, "share.agent", { client: "claude-code" });
    // Sight through his role: the same invoices as Sam.
    assert.deepEqual(m.ids(await m.read(SAMS_CLIENT).get(INVOICES)), m.ids(await m.read(SAM).get(INVOICES)));
    assert.deepEqual(m.ids(await m.read(SAMS_CLIENT).get(INVOICES)), ["i_small", null, null]);
    // A grant of an action: it approves what Sam may, and is refused over it in the same words.
    assert.equal(await m.refused(SAMS_CLIENT, "probe.approve", { id: "i_small" }), "ok");
    const [him, it] = [await m.invoke(SAM, "probe.approve", { id: "i_big" }), await m.invoke(SAMS_CLIENT, "probe.approve", { id: "i_big" })];
    assert.ok(!him.ok && !it.ok && him.refused.code === it.refused.code, JSON.stringify([him, it]));
    // Lent below edit, it has his sight but not his grants of actions.
    await m.ok(SAM, "share.act_for", { agent: SAMS_CLIENT, can: "see" });
    assert.equal(await m.refused(SAMS_CLIENT, "probe.approve", { id: "i_small" }), "share.denied");
    await m.ok(SAM, "share.act_for", { agent: SAMS_CLIENT });
    // A rule binds it as it binds everyone.
    const says = "Nothing is approved this week.";
    await m.ok(OLIVE, "rule.make", { says, applies: "probe.approve", on: { kind: "invoice" }, when: {} });
    const paid = await m.invoke(SAMS_CLIENT, "probe.approve", { id: "i_small" });
    assert.ok(!paid.ok && paid.refused.code === "rule.refused" && paid.refused.message === says, JSON.stringify(paid));
    // Out of the role: what it gave his client goes with it.
    await m.ok(OLIVE, "role.leave", { actor: SAM, role: approvers });
    assert.deepEqual(m.ids(await m.read(SAMS_CLIENT).get(INVOICES)), [null, null, null]);
    assert.deepEqual(m.errors, []);
  } finally {
    await m.stop();
  }
});

test("the Agents view's words: what each agent may do, ended, taken back", () => {
  assert.equal(sayAgent({ id: "a", name: "a", link: "l", can: "share" }), "Does what you may, sharing included");
  assert.equal(sayAgent({ id: "a", name: "a", link: "l", can: "edit" }), "Sees and changes what you may, and shares nothing");
  assert.equal(sayAgent({ id: "a", name: "a", link: "l", can: "see", on: 2 }), "Sees what you may, on 2 items and what is in them");
  assert.match(sayAgent({ id: "a", name: "a", link: "l", can: "see", until: "2020-01-01", ended: true }), /^Worked for you until /);
  assert.equal(sayAgent({ id: "a", name: "a" }), "Works for no one: you took your rights back");
});
