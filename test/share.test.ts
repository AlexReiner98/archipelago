/**
 * The share plugin (spec/share.md): the Northwind example of issue #99,
 * read and written as each person. Olive owns the map; Ari is an advisor;
 * Sam, Tess and Uma hold shares, each seeing their own holding and the
 * valuation; Sam's agent works with Sam's rights. All made-up data.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ActionInvoke, Outcome } from "../spec/action.ts";
import type { Fact } from "../spec/changeset.ts";
import type { Actor, Json } from "../spec/common.ts";
import type { GraphRead, Item } from "../spec/graph.ts";
import type { ShareCan } from "../spec/share.ts";
import { Runtime, type Plugin } from "../runtime/core.ts";
import { Loader, type Entry } from "../runtime/loader.ts";
import action from "../plugins/action/index.ts";
import actor from "../plugins/actor/index.ts";
import graph from "../plugins/graph/index.ts";
import items from "../plugins/items/index.ts";
import links from "../plugins/links/index.ts";
import record from "../plugins/record/index.ts";
import share from "../plugins/share/index.ts";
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

const person = (id: string): Actor => ({ id, kind: id.startsWith("agent:") ? "agent" : "person" });

/** The plugins, with share's owners as given; a probe that writes raw facts as whoever it is told. */
async function setup(owners: string[] | null = [OLIVE]) {
  const probe: Plugin = {
    id: "probe",
    inject: ["action.invoke", "action.register", "graph.read"],
    apply(ctx) {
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
  const asks: Plugin = { id: "asks", inject: ["share.can"], apply() {} };
  const modules: Record<string, Plugin> = { graph, action, types, work, record, actor, links, items, share, probe, asks };
  const tree: Entry[] = ["graph", "action", "types", "work", "record", "actor", "links", "items", "share", "probe", "asks"].map((id) => ({
    id,
    plugin: `${id}.ts`,
    ...(id === "share" && owners ? { config: { owners } } : {}),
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
  const invoke = (id: string, a: string, input: unknown): Promise<Outcome> =>
    as(id).get<ActionInvoke>("action.invoke").invoke({ action: a, input: input as Json, authority: { of: id.startsWith("agent:") ? "agent" : "human", basis: "test" }, reason: `test: ${a}` });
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
  const ids = (list: (Item | null)[]) => list.map((i) => i?.id ?? null);
  const can = (who: string, ids: string[]) => loader.fiber("asks")!.ctx.intercept({ actor: person(who) }).get<ShareCan>("share.can").can(ids);
  /** The same tree without share, and what asks it. */
  const unshare = () => loader.apply(tree.filter((e) => e.id !== "share" && e.id !== "asks"));
  return { as, invoke, ok, refused, read, ids, can, unshare, errors, stop: () => loader.apply([]) };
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
