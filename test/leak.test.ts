/**
 * The leak test (issue #99, step 5): the server as it runs, on a shared map,
 * with Northwind on it. Every key the bridge serves, every method of it, and
 * every action is called as Sam, a shareholder. Nothing he is given names an
 * item he can't see, says its title, counts it, or gives a reason line of a
 * set that touched it; and an id of one answers as an id of nothing does, so
 * he can't tell it is there. A key or method served without a probe here
 * fails the test, so a new one is looked at before it ships.
 * All made-up data.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { after, before, test } from "node:test";
import type { ActionInvoke, ActionList, Outcome } from "../spec/action.ts";
import type { Fact } from "../spec/changeset.ts";
import type { Json } from "../spec/common.ts";
import { Runtime, type Plugin } from "../runtime/core.ts";
import { Loader, type Entry } from "../runtime/loader.ts";
import { serverTree } from "../app/tree.ts";

const ROOT = pathToFileURL(join(import.meta.dirname, "..")).href + "/";
const home = mkdtempSync(join(tmpdir(), "archipelago-leak-"));

const OLIVE = "person:olive@example.org";
const SAM = "sam@example.org";
/** An item Sam can't see, and an id nothing has: each call that takes an id must answer them alike. */
const HIDDEN = "r_h_tess";
const NOTHING = "r_h_none";
/** What Sam must never be given: ids of what he can't see, their titles, and the reason lines of sets that touched them. */
const SECRETS = [
  "r_h_tess", "r_h_uma", "w_books", "w_inv7", "w_plan", "g_adv",
  "tess@example.org", "uma@example.org", "ari@example.org", "lee@example.org",
  "Tess's holding", "Uma's holding", "Company books", "Invoice 7", "Olive's exit plan", "Advisors",
  "secret: Tess sold", "Northwind set up",
  // A role grants Sam his bills under 10,000 (issue #118): the big one is hidden as any item is.
  "w_sam_big", "Sam's big bill",
];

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
const p = (who: string) => `person:${who}@example.org`;
const NORTHWIND: Fact[] = [
  ...["olive", "ari", "lee", "sam", "tess", "uma"].flatMap((w) => node(p(w), "actor", w, { kind: "person", status: "active" })),
  ...node("g_adv", "group", "Advisors", { status: "active" }),
  ...node("g_sh", "group", "Shareholders", { status: "active" }),
  ...node("w_books", "work", "Company books"),
  ...node("w_inv7", "work", "Invoice 7", { note: "4,200 due" }),
  ...node("r_room", "record", "Shareholders' room"),
  ...node("r_val", "record", "Valuation, Dec 2026", { value: 12_000_000 }),
  ...node("r_h_sam", "record", "Sam's holding", { value: 30 }),
  ...node("r_h_tess", "record", "Tess's holding", { value: 25 }),
  ...node("r_h_uma", "record", "Uma's holding", { value: 10 }),
  ...node("w_plan", "work", "Olive's exit plan"),
  ...link("m_ari", "member_of", p("ari"), "g_adv"),
  ...link("m_lee", "member_of", p("lee"), "g_adv"),
  ...link("m_sam", "member_of", p("sam"), "g_sh"),
  ...link("m_tess", "member_of", p("tess"), "g_sh"),
  ...link("m_uma", "member_of", p("uma"), "g_sh"),
  ...link("s_books", "shared_with", "w_books", "g_adv", { can: "edit" }),
  ...link("s_room_sh", "shared_with", "r_room", "g_sh", { can: "see" }),
  ...link("s_room_adv", "shared_with", "r_room", "g_adv", { can: "edit" }),
  ...link("p_inv7", "part_of", "w_inv7", "w_books"),
  ...link("p_val", "part_of", "r_val", "r_room"),
  ...["sam", "tess", "uma"].flatMap((w) => [
    ...link(`p_h_${w}`, "part_of", `r_h_${w}`, "w_books"),
    ...link(`s_h_${w}`, "shared_with", `r_h_${w}`, p(w), { can: "see" }),
    ...link(`ab_${w}`, "about", `r_h_${w}`, "r_val"),
  ]),
  // A role with a condition: Payers see the bills that are theirs, under 10,000.
  ...node("role_payers", "role", "Payers", { status: "active", grants: [{ can: "see", on: { kind: "bill" }, when: { for: "$me", amount: { "<": 10_000 } } }] }),
  ...link("m_sam_payers", "member_of", p("sam"), "role_payers"),
  ...node("w_sam_bill", "bill", "Sam's bill", { for: p("sam"), amount: 500 }),
  ...node("w_sam_big", "bill", "Sam's big bill", { for: p("sam"), amount: 50_000 }),
];

/** Writes raw facts, for Olive to make Northwind with. */
const probe: Plugin = {
  id: "probe",
  inject: ["action.register", "action.invoke", "action.list", "types.define"],
  apply(ctx) {
    ctx.get<{ flavour(d: unknown): void }>("types.define").flavour({ name: "bill", base: "work", doc: "A bill.", fields: { for: { kind: "id" }, amount: { kind: "number" } } });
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

let loader: Loader;
let rt: Runtime;
let port = 0;
let adapter = 0;
const errors: unknown[] = [];

/** An action called in the server as a person, as the bridge would. */
const invokeAs = (who: string, action: string, input: unknown, reason: string): Promise<Outcome> =>
  loader
    .fiber("probe")!
    .ctx.intercept({ actor: { id: who, kind: "person" } })
    .get<ActionInvoke>("action.invoke")
    .invoke({ action, input: input as Json, authority: { of: "human", basis: "test" }, reason });

/** Olive writes, as the owner she is. */
async function olive(facts: Fact[], reason: string) {
  const r = await invokeAs(OLIVE, "probe.facts", { facts }, reason);
  assert.ok(r.ok, JSON.stringify(r));
}

const headers = { "x-archipelago-person": SAM };
/** A call at the bridge as Sam: its answer, or its error, as the page is given it. */
async function call(key: string, method: string, args: unknown[]): Promise<unknown> {
  const r = await fetch(`http://127.0.0.1:${port}/call`, { method: "POST", headers, body: JSON.stringify({ key, method, args }) });
  return r.json();
}

/** What failed, all of it, said at the end of a test. */
let found: string[] = [];
const check = (ok: boolean, why: string) => void (ok || found.push(why));
const none = () => {
  const f = found;
  found = [];
  assert.deepEqual(f, []);
};

/** Fails on anything of SECRETS in what Sam was given. */
function clean(what: string, given: unknown) {
  const text = JSON.stringify(given);
  for (const s of SECRETS) check(!text.includes(JSON.stringify(s).slice(1, -1)), `${what} gave Sam ${s}: ${text.slice(0, 400)}`);
}
/** What differs from one call to the next though nothing is hidden: times, sequence numbers, ids the map makes. */
const steady = (text: string) =>
  text
    .replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "<time>")
    .replace(/"(seq|n)":\d+/g, '"$1":0')
    .replace(/"c\d+"/g, '"<set>"')
    .replace(/"[a-z]+_[a-z0-9]{10,}"/g, '"<made>"');

/** The refusals Sam is given are his own, with what he asked himself: the rest of an answer is checked. */
function mine(what: string, given: unknown): unknown {
  if (what !== "action.refusals.list") return given;
  const items = (given as { value: { items: { actor?: { id: string } }[] } }).value.items;
  for (const r of items) check(r.actor?.id === `person:${SAM}`, `Sam is given another's refusal: ${JSON.stringify(r).slice(0, 300)}`);
  return null;
}

/** Asked of HIDDEN and of NOTHING, Sam is given the same, each id put back as itself. */
async function alike(what: string, ask: (id: string) => Promise<unknown>) {
  const [h, n] = [await ask(HIDDEN), await ask(NOTHING)];
  const one = (v: unknown, id: string) => steady(JSON.stringify(v).split(id).join("<id>"));
  clean(what, JSON.parse(JSON.stringify(h).split(HIDDEN).join("<id>")));
  check(one(h, HIDDEN) === one(n, NOTHING), `${what} tells Sam ${HIDDEN} is there:
  hidden:  ${one(h, HIDDEN).slice(0, 400)}
  nothing: ${one(n, NOTHING).slice(0, 400)}`);
}

before(async () => {
  const tree: Entry[] = serverTree({ data: join(home, "map"), port: 47000, write: false, vault: { keys: join(home, "keys"), root: "11".repeat(32) } }).map((e) => {
    // As the server's tree has it: Claude Code on the map's own machine acts for the owner there.
    if (e.id === "share") return { ...e, config: { owners: [OLIVE], agents: { "claude-code": OLIVE } } };
    if (e.id === "role") return { ...e, config: { admin: true } };
    if (e.id === "bridge") return { ...e, config: { ...(e.config as object), port: 0, personHeader: "X-Archipelago-Person", onListen: (n: number) => (port = n) } };
    // Claude Code's adapter behind the same host: the person on each request, as the bridge has it.
    if (e.id === "claude-code") return { ...e, config: { ...(e.config as object), port: 0, personHeader: "X-Archipelago-Person", onListen: (n: number) => (adapter = n) } };
    // Behind a host, a member's folders are on their own machine: connecting one records whom its runs act for.
    if (e.id === "connect") return { ...e, config: { ...(e.config as object), remote: true } };
    return e;
  });
  tree.push({ id: "probe", plugin: "mem:probe" });
  rt = new Runtime();
  rt.onError = (_f, e) => errors.push(e);
  loader = new Loader(rt, { base: ROOT, import: async (url) => (url === "mem:probe" ? { default: probe } : import(url)) });
  await loader.apply(tree);
  await rt.settle();
  for (let i = 0; i < 200 && !port; i++) await new Promise((r) => setTimeout(r, 50));
  assert.ok(port, "the bridge listens");
  for (let i = 0; i < 200 && !adapter; i++) await new Promise((r) => setTimeout(r, 50));
  assert.ok(adapter, "the adapter listens");
  await olive(NORTHWIND, "Northwind set up");
  await olive([["-", "r_h_tess", "value", 25], ["+", "r_h_tess", "value", 20]], "secret: Tess sold some");
  await olive([["-", "r_val", "value", 12_000_000], ["+", "r_val", "value", 13_000_000]], "Valuation, Jan 2027");
  // Ari, an advisor, is refused a change to the books he sees: the refusal names them, and is his alone.
  const r = await invokeAs(p("ari"), "items.set", { id: "w_books", fields: { status: "nonsense" } }, "Advisors: secret: Tess sold");
  assert.ok(!r.ok, "Ari's call is refused, and recorded");
});

after(async () => {
  await loader?.apply([]);
  rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

/**
 * Each served key's methods, and how Sam calls them: the calls that take an
 * id go through `alike`. A watch is called on the stream (the next test).
 */
const PROBES: Record<string, Record<string, ((id: string) => unknown[]) | "watch" | "plain">> = {
  "agent.tree": { nodes: "plain", watch: "watch" },
  "exchange.read": { runs: "plain", events: (id) => [id], said: (id) => [id] },
  "exchange.watch": { watch: "watch" },
  "action.list": { list: "plain", watch: "watch" },
  "action.invoke": { invoke: (id) => [{ action: "items.set", input: { id, field: "value", value: 1 }, authority: { of: "human", basis: "test" }, reason: "try" }] },
  "action.refusals": { list: "plain", watch: "watch" },
  "graph.read": { get: (id) => [[id, "r_val"]], of: "plain", links: (id) => [id, { dir: "both" }], since: "plain", now: "plain" },
  "graph.all": { all: "plain" },
  "graph.watch": { watch: "watch" },
  "types.read": { all: "plain", get: "plain", watch: "watch" },
  "types.mark": { mark: "plain", marks: "plain", watch: "watch" },
  "docs.read": { plugins: "plain", origins: "plain", guide: "plain", chapter: "plain", watch: "watch" },
  "claim.read": { plan: "plain", watch: "watch" },
  "graph.reads": { list: "plain", watch: "watch" },
  "graph-scope.state": { state: "plain" },
};
/** The plain calls' arguments, where they take any. */
const PLAIN: Record<string, unknown[]> = {
  "graph.read.of": ["record", { limit: 500 }],
  "graph.read.since": [{ limit: 500 }],
  "graph.all.all": [{ limit: 500 }],
  "types.read.get": ["record"],
  "types.mark.mark": ["record", "square"],
  "docs.read.origins": [["share"]],
  "docs.read.chapter": ["plugins/share/README.md"],
};

test("every key served is probed, each of its methods", async () => {
  assert.deepEqual(errors, []);
  const caps = (await (await fetch(`http://127.0.0.1:${port}/caps`, { headers })).json()) as { keys: string[] };
  assert.deepEqual([...caps.keys].sort(), Object.keys(PROBES).sort(), "a key served that nothing here calls as Sam, or one gone");
  for (const k of caps.keys) {
    const cap = rt.root.get<Record<string, unknown>>(k);
    const methods = new Set<string>();
    for (let o: object | null = cap; o && o !== Object.prototype; o = Object.getPrototypeOf(o))
      for (const m of Object.getOwnPropertyNames(o)) if (m !== "constructor" && typeof cap[m] === "function") methods.add(m);
    assert.deepEqual([...methods].sort(), Object.keys(PROBES[k]!).sort(), `${k}: a method served that nothing here calls as Sam`);
  }
});

test("each read and call, as Sam, gives nothing of what he can't see", async () => {
  for (const [key, methods] of Object.entries(PROBES))
    for (const [method, how] of Object.entries(methods)) {
      if (how === "watch") continue;
      const what = `${key}.${method}`;
      if (how === "plain") clean(what, mine(what, await call(key, method, PLAIN[what] ?? [])));
      else await alike(what, (id) => call(key, method, how(id)));
    }
  // What he does see, he sees: the room, the valuation and his own holding, and no more.
  const records = (await call("graph.read", "of", ["record", { limit: 500 }])) as { value: { items: { id: string }[] } };
  assert.deepEqual(records.value.items.map((i) => i.id).sort(), ["r_h_sam", "r_room", "r_val"]);
  // And through his role, the bill under 10,000, not the one over.
  const bills = (await call("graph.read", "of", ["bill", { limit: 500 }])) as { value: { items: { id: string }[] } };
  assert.deepEqual(bills.value.items.map((i) => i.id), ["w_sam_bill"]);
  none();
});

test("every action, as Sam, aimed at an item he can't see, answers as for an item that isn't there", async () => {
  const actions = loader.fiber("probe")!.ctx.intercept({ actor: { id: `person:${SAM}`, kind: "person" } }).get<ActionList>("action.list").list();
  for (const a of actions) {
    if (a.name === "probe.facts") continue;
    const input = (id: string) => fill(a.input as Schema, id);
    const run = (id: string) => call("action.invoke", "invoke", [{ action: a.name, input: input(id), authority: { of: "human", basis: "test" }, reason: "try" }]);
    if (PLUGINS_NOT_ITEMS.has(a.name)) {
      clean(`action ${a.name}`, JSON.parse(JSON.stringify(await run(HIDDEN)).split(HIDDEN).join("<id>")));
      continue;
    }
    await alike(`action ${a.name}`, run);
  }
  none();
});

test("syncing and turning plugins on and off are the admins': Sam is refused, and told so without a role's name", async () => {
  const actions = loader.fiber("probe")!.ctx.intercept({ actor: { id: `person:${SAM}`, kind: "person" } }).get<ActionList>("action.list").list();
  const held = actions.filter((a) => a.name.startsWith("sync.") || a.name === "switch.set");
  assert.ok(held.length >= 2, held.map((a) => a.name).join(", "));
  for (const a of held) {
    const r = (await call("action.invoke", "invoke", [{ action: a.name, input: fill(a.input as Schema, "x"), authority: { of: "human", basis: "test" }, reason: "try" }])) as { value: Outcome };
    check(!r.value.ok && r.value.refused.code === "share.denied" && !/Admins/.test(r.value.refused.message), `${a.name} as Sam: ${JSON.stringify(r).slice(0, 300)}`);
  }
  none();
});

/** Each watch's arguments before its callback: a filter, where it takes one. */
const WATCH_ARGS: Record<string, unknown[]> = { "exchange.watch": [{}], "action.refusals": [{}], "graph.watch": [{}], "graph.reads": [{}] };

test("every watch, as Sam, hears nothing of what he can't see, and hears what he does", async () => {
  const ac = new AbortController();
  const res = await fetch(`http://127.0.0.1:${port}/events`, { headers, signal: ac.signal });
  const reader = res.body!.getReader();
  let text = "";
  const pump = (async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        text += new TextDecoder().decode(value);
      }
    } catch {
      // the stream closed at the end
    }
  })();
  for (let i = 0; i < 100 && !/"stream":"/.test(text); i++) await new Promise((r) => setTimeout(r, 20));
  const stream = /"stream":"([^"]+)"/.exec(text)![1];
  let n = 0;
  for (const [key, methods] of Object.entries(PROBES))
    for (const [method, how] of Object.entries(methods)) {
      if (how !== "watch") continue;
      const r = (await (await fetch(`http://127.0.0.1:${port}/watch`, { method: "POST", headers, body: JSON.stringify({ stream, id: `w${++n}`, key, method, args: WATCH_ARGS[key] ?? [] }) })).json()) as { ok?: boolean };
      assert.ok(r.ok, `${key}.${method}: ${JSON.stringify(r)}`);
    }
  const before = text.length;
  // Olive changes what Sam can't see, then what he can; Ari is refused a change to the books.
  await olive([["-", "r_h_tess", "value", 20], ["+", "r_h_tess", "value", 15], ["+", "w_plan", "note", "Sell to Tess's buyer"]], "secret: Tess sold more");
  await olive([["-", "r_val", "value", 13_000_000], ["+", "r_val", "value", 14_000_000], ["+", "w_inv7", "status", "done"]], "Northwind set up, again");
  await invokeAs(p("ari"), "items.set", { id: "w_inv7", fields: { status: "nonsense" } }, "Advisors: secret: Tess sold");
  for (let i = 0; i < 100 && !text.slice(before).includes("14000000"); i++) await new Promise((r) => setTimeout(r, 20));
  const heard = text.slice(before);
  ac.abort();
  await pump;
  assert.ok(heard.includes("14000000"), "Sam hears the valuation change");
  clean("the watches", JSON.parse(JSON.stringify(heard)));
  for (const s of ["Sell to Tess's buyer", "15]", "secret: Tess sold more", "Northwind set up, again"]) check(!heard.includes(s), `the watches gave Sam ${s}`);
  none();
});

/** A Claude Code run, as its hooks and its own MCP server reach the adapter, for a person a host in front names. */
function runOf(who: string, session: string, cwd: string) {
  const as = { "x-archipelago-person": who, "content-type": "application/json" };
  const hook = async (input: Record<string, unknown>) => {
    const r = await fetch(`http://127.0.0.1:${adapter}/hook`, { method: "POST", headers: as, body: JSON.stringify({ session_id: session, cwd, ...input }) });
    assert.equal(r.status, 200, await r.clone().text());
    return r.json();
  };
  let n = 0;
  return {
    start: () => hook({ hook_event_name: "SessionStart", source: "startup" }),
    /** The map's get tool, as the run calls it: the ids it is given. */
    async get(ids: string[]): Promise<string[]> {
      const use = `tu_${session}_${++n}`;
      await hook({ hook_event_name: "PreToolUse", tool_name: "mcp__archipelago__get", tool_input: { ids }, tool_use_id: use });
      const r = await fetch(`http://127.0.0.1:${adapter}/mcp`, {
        method: "POST",
        headers: { ...as, accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: n, method: "tools/call", params: { name: "get", arguments: { ids, links: false }, _meta: { "claudecode/toolUseId": use } } }),
      });
      const out = (await r.json()) as { result?: { content?: { text: string }[] } };
      const text = out.result?.content?.[0]?.text ?? "{}";
      const got = JSON.parse(text) as { items: { id: string }[]; missing?: string[] };
      // Nothing it can't reach is told apart from nothing at all: each id it doesn't get is missing.
      assert.equal(got.items.length + (got.missing?.length ?? 0), ids.length, text);
      return got.items.map((i) => i.id);
    },
  };
}

/** An MCP session as a client opens one through the host for a person, naming itself as it likes: the ids its get gives. */
async function sessionGet(who: string, client: string, ids: string[]): Promise<string[]> {
  const as = { "x-archipelago-person": who, "content-type": "application/json", accept: "application/json, text/event-stream" };
  const post = (body: unknown, session?: string) => fetch(`http://127.0.0.1:${adapter}/mcp`, { method: "POST", headers: { ...as, ...(session ? { "mcp-session-id": session } : {}) }, body: JSON.stringify(body) });
  const init = await post({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", clientInfo: { name: client } } });
  const session = init.headers.get("mcp-session-id")!;
  assert.ok(session);
  const out = (await (await post({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "get", arguments: { ids, links: false } } }, session)).json()) as { result?: { isError?: boolean; content?: { text: string }[] } };
  const text = out.result?.content?.[0]?.text ?? "";
  assert.ok(!out.result?.isError && text.startsWith("{"), `get answers: ${JSON.stringify(out).slice(0, 300)}`);
  return (JSON.parse(text.split("\n\n")[0]!) as { items?: { id: string }[] }).items?.map((i) => i.id) ?? [];
}

test("an MCP client naming itself Claude Code, as Sam through the host, is Sam's agent, never the map's claude-code", async () => {
  // The map lends the agent claude-code its owner's rights (share agents): a client's own name must never reach them.
  // The exact name claude-code opens no session here (Claude Code's calls come through its hooks); these were read as Olive.
  for (const name of ["Claude Code", "CLAUDE_CODE", "claude code"]) {
    assert.deepEqual(await sessionGet(SAM, name, [HIDDEN, "r_val"]), [], `${name}: acts for no one until Sam lends it rights`);
  }
  none();
});

/** An action called at the bridge as Sam: its outcome. */
const act = async (action: string, input: unknown): Promise<Outcome> =>
  ((await call("action.invoke", "invoke", [{ action, input, authority: { of: "human", basis: "test" }, reason: "try" }])) as { value: Outcome }).value;

test("a run in a folder Sam connected reaches only what Sam can; Tess's there, or his in a folder he never connected, nothing; revoking ends it", async () => {
  const FOLDER = String.raw`C:\Users\me\northwind`;
  const WANT = ["r_val", "r_h_sam", HIDDEN, "w_plan"];
  // Sam connects the folder on his own computer, from the page, as the bridge carries it.
  const made = await act("connect.here", { folder: FOLDER });
  assert.ok(made.ok, JSON.stringify(made));
  const { agent } = made.output as { agent: string };
  const sams = runOf(SAM, "leak-run-sam", `${FOLDER}\\src`);
  await sams.start();
  assert.deepEqual((await sams.get(WANT)).sort(), ["r_h_sam", "r_val"], "Sam's run sees what Sam sees, no more");
  // Tess's run in a folder of the same name on her computer, and Sam's in one he never connected, act for no one.
  const tess = runOf("tess@example.org", "leak-run-tess", FOLDER);
  await tess.start();
  assert.deepEqual(await tess.get(WANT), [], "Tess connected no folder: her run reaches nothing");
  const stray = runOf(SAM, "leak-run-stray", String.raw`C:\Users\me\elsewhere`);
  await stray.start();
  assert.deepEqual(await stray.get(WANT), [], "a folder no one connected acts for no one, never as this machine's agent");
  // Sam takes his lending away: his run, still going, reaches nothing from then on.
  const who = await act("share.who", { item: agent });
  assert.ok(who.ok, JSON.stringify(who));
  const lent = (who.output as { lent: { link: string; to: string }[] }).lent;
  assert.deepEqual(lent.map((l) => l.to), [`person:${SAM}`]);
  const revoked = await act("share.revoke", { link: lent[0]!.link });
  assert.ok(revoked.ok, JSON.stringify(revoked));
  assert.deepEqual(await sams.get(WANT), [], "revoked, the run reaches nothing");
  none();
});

/**
 * Actions whose input names no item: plugins, kept as given (one call shows the last), or nothing at all, listing what
 * Sam sees, the groups he made in this test among it. Checked only for what they give.
 */
const PLUGINS_NOT_ITEMS = new Set(["page.set", "switch.set", "share.roles", "rule.list"]);

type Schema = { type?: string | string[]; properties?: Record<string, Schema>; required?: string[]; items?: Schema; enum?: unknown[] };
/** An input for a schema with the id wherever a string goes. */
function fill(s: Schema | undefined, id: string): unknown {
  if (!s) return id;
  if (s.enum?.length) return s.enum[0];
  const t = Array.isArray(s.type) ? s.type[0] : s.type;
  if (t === "object" || s.properties) return Object.fromEntries(Object.entries(s.properties ?? {}).map(([k, v]) => [k, fill(v, id)]));
  if (t === "array") return [fill(s.items, id)];
  if (t === "number" || t === "integer") return 1;
  if (t === "boolean") return false;
  return id;
}
