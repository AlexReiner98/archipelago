/**
 * The living plugin: what may be saved, merging, the copies, and a whole
 * plugin saved, switched, undone and started again, with the real loader on
 * both sides. The page half is the real follower on a loader of its own.
 */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import type { ActionInvoke, Outcome } from "../spec/action.ts";
import type { HereDeclare, HereRead, HereSet } from "../spec/here.ts";
import type { LoaderEntries } from "../spec/loader.ts";
import { NodeHost } from "../runtime/node.ts";
import { Runtime, type Context, type Plugin } from "../runtime/core.ts";
import { Loader } from "../runtime/loader.ts";
import { SERVE } from "../plugins/bridge/server.ts";
import here, { HOLD, type HereHold } from "../plugins/here/index.ts";
import { manifestOf, problemsOf, versionOf, type Files } from "../plugins/living/code.ts";
import { Copies } from "../plugins/living/copies.ts";
import { merge3, mergeFiles } from "../plugins/living/merge.ts";
import { PAGES, SERVED, type LivingPages, type Phase, type PluginState } from "../plugins/living/state.ts";
import { follower, loadsAt, statusOf } from "../plugins/living/view.ts";

// Removed at the end: a test's own hooks run in the order they were added, before its server has stopped.
const dirs: string[] = [];
after(() => dirs.forEach((dir) => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })));
const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), "living-"));
  dirs.push(dir);
  return dir;
};

const manifest = (more: object = {}) => JSON.stringify({ name: "demo", server: [{ id: "demo", plugin: "server.ts" }], page: [{ id: "demo", plugin: "page.ts" }], ...more });

/** A plugin of two halves that share a helper: each half notes the label it has in `globalThis.demo`. */
const demo = (label: string, more: Files = {}): Files => ({
  "archipelago.json": manifest(),
  "shared.ts": `export const LABEL: string = ${JSON.stringify(label)};\n\n// between\n\nexport const END = 1;\n`,
  "server.ts": `import { LABEL } from "./shared.ts";
const g = globalThis as any;
export default {
  id: "demo",
  inject: ["action.register", "bridge.serve"],
  apply(ctx: any) {
    ctx.effect(() => { g.demo.server = LABEL; return () => { g.demo.server = undefined; }; });
    ctx.get("action.register").register({ name: "demo.write", title: "Write", input: { type: "object" }, async run(input: any, call: any) {
      if (input.slow) { g.demo.began?.(); await g.demo.gate; }
      call.write([["+", input.id, "type", "record"], ["+", input.id, "title", LABEL]]);
      return { label: LABEL };
    } });
  },
};
`,
  "page.ts": `import { LABEL } from "./shared.ts";
const g = globalThis as any;
export default { id: "demo", apply(ctx: any) { ctx.effect(() => { g.demo.page = LABEL; return () => { g.demo.page = undefined; }; }); } };
`,
  ...more,
});

// ── What may be saved ───────────────────────────────────────────────

test("a version is its files: the same files make the same one, whatever their order", () => {
  assert.equal(versionOf({ a: "1", b: "2" }), versionOf({ b: "2", a: "1" }));
  assert.notEqual(versionOf({ a: "1", b: "2" }), versionOf({ a: "12", b: "" }));
});

test("what may be saved: paths, the manifest, code that parses, and imports inside the plugin", () => {
  assert.deepEqual(problemsOf("demo", demo("one")), []);
  const wrong = (more: Files) => problemsOf("demo", demo("one", more)).join("; ");
  for (const path of ["../out.ts", "/abs.ts", "a\\b.ts", ".env.ts", "con.ts", "a/../b.ts", "x.exe", "a./b.ts", "C:x.ts"]) assert.ok(wrong({ [path]: "" }), path);
  assert.match(wrong({ "Shared.ts": "" }), /capitals/);
  assert.match(wrong({ "a.ts": "", "a.ts/b.ts": "" }), /both a file and a folder/);
  assert.match(wrong({ "shared.ts": "export const = ;" }), /shared\.ts/);
  assert.match(wrong({ "extra.ts": 'import "../other/x.ts";' }), /isn't one of the plugin's files/);
  assert.match(wrong({ "extra.ts": 'export * from "./gone.ts";' }), /isn't one of the plugin's files/);
  assert.match(wrong({ "extra.ts": 'await import("https://example.org/x.js");' }), /relative path/);
  assert.match(wrong({ "archipelago.json": manifest({ name: "other" }) }), /its name must be "demo"/);
  assert.match(wrong({ "archipelago.json": manifest({ server: [{ id: "graph", plugin: "server.ts" }] }) }), /starts with "demo-"/);
  assert.match(wrong({ "archipelago.json": manifest({ server: [{ id: "demo", plugin: "toString" }] }) }), /one of its/);
  assert.match(wrong({ "big.md": "x".repeat(300 * 1024) }), /at most/);
  assert.deepEqual(manifestOf("demo", demo("one")).page, [{ id: "demo", plugin: "page.ts" }]);
});

// ── Merging ─────────────────────────────────────────────────────────

test("merging: edits apart are both kept, the same edit counts once, and edits that overlap or touch are marked", () => {
  const base = "a\nb\nc\nd\ne\n";
  assert.deepEqual(merge3(base, "A\nb\nc\nd\ne\n", "a\nb\nc\nd\nE\n"), { text: "A\nb\nc\nd\nE\n", conflict: false });
  assert.deepEqual(merge3(base, "a\nb\nnew\nc\nd\ne\n", "a\nb\nc\nd\n"), { text: "a\nb\nnew\nc\nd\n", conflict: false });
  assert.deepEqual(merge3(base, "a\nX\nc\nd\ne\n", "a\nX\nc\nd\nE\n"), { text: "a\nX\nc\nd\nE\n", conflict: false });
  const clash = merge3(base, "a\nX\nc\nd\ne\n", "a\nY\nc\nd\ne\n");
  assert.equal(clash.conflict, true);
  assert.equal(clash.text, "a\n<<<<<<< yours\nX\n=======\nY\n>>>>>>> the map's\nc\nd\ne\n");
  assert.equal(merge3(base, "a\nX\nc\nd\ne\n", "a\nb\nY\nd\ne\n").conflict, true, "lines that touch");
  assert.equal(merge3(base, "a\nb\n1\nc\nd\ne\n", "a\nb\n2\nc\nd\ne\n").conflict, true, "two lines put in one place");
});

test("merging: random edits apart always merge to both, and a one-sided edit is taken whole", () => {
  let seed = 7;
  const rand = (n: number) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
  for (let round = 0; round < 300; round++) {
    const b = Array.from({ length: 12 + rand(20) }, () => "abcd"[rand(4)]!);
    const cut = 4 + rand(b.length - 8);
    const edit = (from: string[]) => from.flatMap((l, i) => (rand(4) ? [l] : i % 2 ? [] : [`${l}${round}`, "new"]));
    // A line between that neither side has twice keeps the halves apart.
    const base = [...b.slice(0, cut), "-- one", "-- two", ...b.slice(cut)].join("\n");
    const top = edit(b.slice(0, cut));
    const foot = edit(b.slice(cut));
    const mine = [...top, "-- one", "-- two", ...b.slice(cut)].join("\n");
    const theirs = [...b.slice(0, cut), "-- one", "-- two", ...foot].join("\n");
    assert.deepEqual(merge3(base, mine, theirs), { text: [...top, "-- one", "-- two", ...foot].join("\n"), conflict: false });
    assert.equal(merge3(base, mine, base).text, mine);
    assert.equal(merge3(base, base, theirs).text, theirs);
  }
});

test("merging files: one side's change, new file or removal is taken; removed by one and changed by the other is a conflict", () => {
  const m = mergeFiles({ a: "1", b: "1", c: "1", d: "1" }, { a: "2", b: "1", d: "2", e: "x" }, { a: "1", b: "3", c: "1" });
  assert.deepEqual({ a: m.files.a, b: m.files.b, c: m.files.c, e: m.files.e }, { a: "2", b: "3", c: undefined, e: "x" });
  assert.deepEqual(m.conflicts, ["d"]);
  assert.match(m.files.d!, /<<<<<<< yours/);
  assert.deepEqual(mergeFiles({}, { n: "x\n" }, { n: "y\n" }).conflicts, ["n"], "two new files of one name");
});

// ── Copies ──────────────────────────────────────────────────────────

test("copies: written once and whole, one that was changed isn't read and is made again; a state that can't be read stops it", () => {
  const dir = temp();
  const copies = new Copies(dir);
  const files = demo("one", { "deep/er.md": "x" });
  const version = copies.write("demo", files);
  assert.deepEqual(copies.read("demo", version), files);
  writeFileSync(join(copies.at("demo", version), "shared.ts"), "changed");
  assert.equal(copies.read("demo", version), undefined);
  copies.write("demo", files);
  assert.deepEqual(copies.read("demo", version), files);
  assert.throws(() => copies.at("../x", version));
  assert.throws(() => copies.at("demo", "../x"));
  copies.set("demo", (k) => void k.allowed.push(version));
  assert.ok(new Copies(dir).allows("demo", version));
  assert.equal(new Copies(dir).allows("constructor", version), false);
  writeFileSync(join(dir, "state.json"), "{");
  assert.throws(() => new Copies(dir));
});

// ── A whole plugin ──────────────────────────────────────────────────

interface Bench {
  host: NodeHost;
  dir: string;
  /** Every state told to a watching page. */
  told: PluginState[][];
  invoke(action: string, input: any, of?: "human" | "agent"): Promise<Outcome<any>>;
  save(base: string | null, files: Record<string, string | null>): Promise<Outcome<any>>;
  wait(version: string): Promise<any>;
  pages: LivingPages;
  guard(code: string): string | undefined;
  /** Writes facts as a sync does: not through living.save. */
  put(facts: any[]): Promise<Outcome<any>>;
  /** A page with a real loader. `broke`: what its import of a module throws; `frozen`: it never answers. */
  page(id: string, opts?: { broke?: (url: string) => string | undefined; frozen?: boolean; loads?: boolean; draw?: (path: string) => string | undefined }): Promise<{ loader: Loader; follow: ReturnType<typeof follower>; close(): void }>;
  stop(): Promise<void>;
}

const root = new URL("../", import.meta.url).href;

async function bench(t: TestContext, dir: string, wait = { check: 400, away: 400, start: 400 }, trial = 150): Promise<Bench> {
  const g = globalThis as any;
  g.demo ??= {};
  let invoker!: ActionInvoke;
  const served = new Map<string, any>();
  const guards = new Set<(code: string) => string | undefined>();
  // The bridge's own part is tested in bridge.test.ts: here it only holds what it is handed.
  g.livingTest = {
    bridge: { id: "bridge", apply: (ctx: Context) => ctx.provide(SERVE, (_c, from) => ({
      serve: (key: string, cap: object) => from.effect(() => (served.set(key, cap), () => void served.delete(key))),
      guard: (check: any) => from.effect(() => (guards.add(check), () => void guards.delete(check))),
    })) } as Plugin,
    probe: { id: "probe", inject: ["action.invoke", "action.register"], apply: (ctx: Context) => {
      invoker = ctx.get<ActionInvoke>("action.invoke");
      ctx.get<any>("action.register").register({ name: "probe.put", title: "Put", input: { type: "object" }, async run(i: any, c: any) { c.write(i.facts); return {}; } });
    } } as Plugin,
  };
  const stand = (name: string) => {
    const file = join(dir, `${name}.mjs`);
    writeFileSync(file, `export default globalThis.livingTest.${name};`);
    return `${pathToFileURL(file).href}`;
  };
  const host = new NodeHost({
    base: root,
    tree: [
      { id: "graph", plugin: "plugins/graph/index.ts", config: { db: join(dir, "graph.sqlite") } },
      { id: "action", plugin: "plugins/action/index.ts" },
      { id: "types", plugin: "plugins/types/index.ts" },
      { id: "record", plugin: "plugins/record/index.ts" },
      { id: "links", plugin: "plugins/links/index.ts" },
      { id: "history", plugin: "plugins/history/index.ts", config: { db: join(dir, "history.sqlite") } },
      { id: "bridge", plugin: stand("bridge") },
      { id: "probe", plugin: stand("probe") },
      { id: "living", plugin: "plugins/living/index.ts", config: { dir: join(dir, "living"), wait, trial } },
    ],
  });
  host.runtime.onError = () => {};
  await host.start();
  await host.runtime.settle();
  assert.deepEqual(host.loader.status().filter((s) => s.state !== "active"), []);
  const told: PluginState[][] = [];
  const closes: (() => void)[] = [];
  let stopped = false;
  const b: Bench = {
    host,
    dir,
    told,
    invoke: (action, input, of = "agent") => invoker.invoke({ action, input, reason: "test", authority: { of, basis: "test" } }) as Promise<Outcome<any>>,
    save: (base, files) => b.invoke("living.save", { plugin: "demo", base, files }),
    put: (facts) => b.invoke("probe.put", { facts }),
    async wait(version) {
      const out = await b.invoke("living.wait", { plugin: "demo", version, seconds: 8 });
      assert.ok(out.ok);
      return out.output;
    },
    get pages() {
      return served.get(PAGES) as LivingPages;
    },
    guard: (code) => [...guards].map((c) => c(code)).find((x) => x),
    async page(id, { broke, frozen, loads = true, draw } = {}) {
      const rt = new Runtime();
      rt.onError = () => {};
      let entries!: LoaderEntries;
      // Its own instance of each module, as a browser has: the query makes Node load it apart from the server's.
      const load = async (url: string) => {
        const why = broke?.(url);
        if (why) throw new Error(why);
        return url.startsWith("page:") ? { default: { id: "shell", inject: ["loader.entries"], apply: (ctx: Context) => void (entries = ctx.get("loader.entries")) } } : import(`${url}?page=${id}`);
      };
      const loader = new Loader(rt, { base: "page:/", import: load });
      await loader.apply([{ id: "shell", plugin: "shell.ts" }]);
      const copies = pathToFileURL(join(dir, "living", "copies") + "/").href;
      const follow = follower({
        page: id,
        entries,
        served: b.pages,
        draw: async (path) => draw?.(path),
        hold: () => () => {},
        settled: async () => {},
        import: load,
        resolve: (path) => new URL(path.slice(SERVED.length), copies).href,
        changed() {},
      });
      const off = b.pages.watch(id, loads, (s) => {
        told.push(s);
        if (!frozen && loads) void follow.heard(s);
      }) as () => void;
      closes.push(off);
      return { loader, follow, close: off };
    },
    async stop() {
      if (stopped) return;
      stopped = true;
      for (const off of closes) off();
      await host.stop();
      await new Promise((r) => setTimeout(r, 20));
    },
  };
  t.after(() => b.stop());
  return b;
}

const until = async (ok: () => boolean, what = "it") => {
  for (let i = 0; i < 400 && !ok(); i++) await new Promise((r) => setTimeout(r, 5));
  assert.ok(ok(), `${what} in time`);
};
const runsNow = () => ({ server: (globalThis as any).demo.server, page: (globalThis as any).demo.page });

/** Saves, and expects it to run. */
async function good(b: Bench, base: string | null, files: Record<string, string | null>): Promise<{ version: string; change: string }> {
  const out = await b.save(base, files);
  assert.ok(out.ok, JSON.stringify(out));
  const went = await b.wait(out.output.version);
  assert.equal(went.ok, true, JSON.stringify(went));
  return { version: out.output.version, change: out.change! };
}

test("one save switches the server and the page together, as one change set; its data verifies", async (t) => {
  const b = await bench(t, temp());
  await b.page("p1");
  const one = await good(b, null, demo("one"));
  assert.deepEqual(runsNow(), { server: "one", page: "one" });
  // Three files at once: one change set, one switch.
  const was = b.told.length;
  const two = demo("two");
  const server = two["server.ts"]!.replace("title: \"Write\"", "title: \"Write it\"");
  const next = await good(b, one.version, { "shared.ts": two["shared.ts"]!, "server.ts": server, "page.ts": `// two\n${two["page.ts"]}` });
  assert.deepEqual(runsNow(), { server: "two", page: "two" });
  assert.deepEqual([...new Set(b.told.slice(was).map((s) => s[0]!.phase))], ["checking", "away", "trying", "steady"]);
  const read = await b.invoke("living.read", { plugin: "demo" });
  assert.ok(read.ok);
  assert.equal(read.output.version, next.version);
  const same = await b.save(next.version, {});
  assert.ok(same.ok && same.output.unchanged && !same.change);
  const verify = await b.invoke("history.verify", {});
  assert.ok(verify.ok, JSON.stringify(verify));
  assert.deepEqual([verify.output.complete, verify.output.differ], [true, 0], JSON.stringify(verify.output));
});

test("while it switches, no page code may call the server; after it, only the running version's", async (t) => {
  const b = await bench(t, temp());
  const one = await good(b, null, demo("one"));
  const code = (v: string) => `${SERVED}demo/${v}/page.ts`;
  assert.equal(b.guard(code(one.version)), undefined);
  assert.equal(b.guard("/plugins/field/index.ts"), undefined);
  assert.ok(b.guard(`${SERVED}other/${one.version}/page.ts`));
  const seen: [Phase, boolean, boolean][] = [];
  const next = versionOf(demo("two"));
  const off = b.pages.watch("watcher", false, (s) => {
    if (s[0]) seen.push([s[0].phase, !b.guard(code(one.version)), !b.guard(code(next))]);
  }) as () => void;
  // A frozen page, with the old version still in it.
  await b.page("frozen", { frozen: true });
  const two = await good(b, one.version, demo("two"));
  assert.equal(two.version, next);
  off();
  assert.deepEqual(seen.filter(([p]) => p === "away")[0], ["away", false, false]);
  assert.deepEqual(seen.filter(([p]) => p === "trying")[0], ["trying", false, true]);
  assert.ok(!seen.some(([, a, c]) => a && c), "never both");
  assert.ok(b.guard(code(one.version)), "the frozen page's calls are refused");
  assert.deepEqual([b.told.at(-1)![0]!.last!.pages, b.told.at(-1)![0]!.last!.late], [1, 1]);
});

test("a syntax error or a missing file saves nothing", async (t) => {
  const b = await bench(t, temp());
  const one = await good(b, null, demo("one"));
  const out = await b.save(one.version, { "page.ts": "export default {{{" });
  assert.ok(!out.ok && out.refused.code === "living.files", JSON.stringify(out));
  const read = await b.invoke("living.read", { plugin: "demo" });
  assert.equal(read.ok && read.output.version, one.version);
  const clash = await b.invoke("living.save", { plugin: "graph", base: null, files: { "archipelago.json": JSON.stringify({ name: "graph", server: [{ id: "graph", plugin: "s.ts" }] }), "s.ts": "export default { id: 'graph', apply() {} };" } });
  assert.ok(!clash.ok && /already/.test(clash.refused.message), JSON.stringify(clash));
});

for (const [what, broken, why] of [
  ["the server's import", { "server.ts": "throw new Error('no import');\nexport default {};" }, /no import/],
  ["the server's start", { "server.ts": "export default { id: 'demo', apply() { throw new Error('no start'); } };" }, /no start/],
  ["the page's import", { "page.ts": "throw new Error('no page import');\nexport default {};" }, /no page import/],
  ["the page's start", { "page.ts": "export default { id: 'demo', apply() { throw new Error('no page start'); } };" }, /no page start/],
] as [string, Files, RegExp][]) {
  test(`when ${what} fails, both sides go back to the old version, and the agent sees why`, async (t) => {
    const b = await bench(t, temp());
    const p = await b.page("p1");
    const one = await good(b, null, demo("one"));
    const out = await b.save(one.version, broken);
    assert.ok(out.ok);
    const went = await b.wait(out.output.version);
    assert.equal(went.ok, false);
    assert.match(went.error, why);
    assert.equal(went.running, one.version);
    await until(() => p.follow.version("demo") === one.version && runsNow().page === "one", "the page is back");
    assert.deepEqual(runsNow(), { server: "one", page: "one" });
    assert.equal(b.guard(`${SERVED}demo/${one.version}/page.ts`), undefined);
    // It isn't tried again by itself, and a fix from there works.
    const fixed = await good(b, out.output.version, demo("fixed"));
    assert.deepEqual(runsNow(), { server: "fixed", page: "fixed" });
    assert.equal(p.follow.version("demo"), fixed.version);
  });
}

test("a first version that fails leaves nothing running", async (t) => {
  const b = await bench(t, temp());
  await b.page("p1");
  const out = await b.save(null, demo("one", { "page.ts": "export default { id: 'demo', apply() { throw new Error('no page start'); } };" }));
  assert.ok(out.ok);
  const went = await b.wait(out.output.version);
  assert.deepEqual([went.ok, went.running], [false, null]);
  assert.equal(b.host.loader.status().some((s) => s.id === "demo"), false);
});

test("a call the old version is still running saves nothing after the switch", async (t) => {
  const g = globalThis as any;
  const b = await bench(t, temp());
  const one = await good(b, null, demo("one"));
  let release!: () => void;
  g.demo.gate = new Promise<void>((ok) => (release = ok));
  const began = new Promise<void>((ok) => (g.demo.began = ok));
  const call = b.invoke("demo.write", { id: "late", slow: true });
  await began;
  await good(b, one.version, demo("two"));
  release();
  const out = await call;
  assert.ok(!out.ok && out.refused.code === "action.changed", JSON.stringify(out));
  const now = await b.invoke("demo.write", { id: "new" });
  assert.ok(now.ok && now.output.label === "two");
  // The old call's item isn't there: adding it now doesn't conflict with anything.
  assert.ok((await b.put([["+", "late", "type", "record"]])).ok);
});

test("undo brings the earlier code back on both sides, in turn, down to nothing; undoing out of order is refused", async (t) => {
  const b = await bench(t, temp());
  await b.page("p1");
  const one = await good(b, null, demo("one"));
  const two = await good(b, one.version, demo("two"));
  const three = await good(b, two.version, demo("three"));
  const early = await b.invoke("history.undo", { change: two.change });
  assert.ok(!early.ok && early.refused.code === "graph.conflict", JSON.stringify(early));
  assert.equal(b.told.at(-1)![0]!.undo, three.change);
  assert.ok((await b.invoke("history.undo", { change: three.change })).ok);
  assert.equal((await b.wait(two.version)).ok, true);
  assert.deepEqual(runsNow(), { server: "two", page: "two" });
  await until(() => b.told.at(-1)![0]?.undo === two.change, "the next to undo");
  assert.ok((await b.invoke("history.undo", { change: two.change })).ok);
  assert.equal((await b.wait(one.version)).ok, true);
  assert.deepEqual(runsNow(), { server: "one", page: "one" });
  assert.ok((await b.invoke("history.undo", { change: one.change })).ok);
  await until(() => runsNow().server === undefined && runsNow().page === undefined, "nothing runs");
});

test("two agents: edits apart merge, edits that overlap are refused with both, and two saves at once never mix", async (t) => {
  const b = await bench(t, temp());
  const one = await good(b, null, demo("one"));
  const shared = demo("one")["shared.ts"]!;
  const first = await good(b, one.version, { "shared.ts": shared.replace('"one"', '"first"') });
  // Another agent, from the same start: another line of the same file.
  const second = await b.save(one.version, { "shared.ts": shared.replace("END = 1", "END = 2") });
  assert.ok(second.ok, JSON.stringify(second));
  assert.deepEqual(second.output.merged, ["shared.ts"]);
  await b.wait(second.output.version);
  const read = await b.invoke("living.read", { plugin: "demo" });
  assert.ok(read.ok);
  assert.match(read.output.files["shared.ts"], /"first"[\s\S]*END = 2/);
  assert.notEqual(first.version, second.output.version);
  // The same line.
  const third = await b.save(one.version, { "shared.ts": shared.replace('"one"', '"third"') });
  assert.ok(!third.ok && third.refused.code === "living.conflict", JSON.stringify(third));
  assert.match((third.refused.detail as any).conflicts["shared.ts"], /"third"[\s\S]*=======[\s\S]*"first"/);
  // At once, in two different files: the version field lets only one in.
  const base = read.output.version;
  const both = await Promise.all([b.save(base, { "a.md": "a\n" }), b.save(base, { "b.md": "b\n" })]);
  assert.deepEqual(both.map((x) => x.ok).sort(), [false, true]);
  const lost = both.find((x) => !x.ok)!;
  assert.equal(!lost.ok && lost.refused.code, "graph.conflict");
  const after = await b.invoke("living.read", { plugin: "demo" });
  assert.ok(after.ok && after.output.version === versionOf(after.output.files));
});

test("code from elsewhere doesn't run, can't be saved over, and runs once a person allows it", async (t) => {
  const here = await bench(t, temp());
  const one = await good(here, null, demo("one"));
  const files = demo("theirs");
  const version = versionOf(files);
  // As a sync leaves it: the items changed, with no living.save here.
  const read = await here.invoke("living.read", { plugin: "demo" });
  assert.ok(read.ok);
  const all = await here.invoke("history.list", {});
  assert.ok(all.ok);
  const text = await here.invoke("living.read", { plugin: "demo" });
  assert.ok(text.ok);
  const [, id] = JSON.stringify(await here.invoke("history.get", { change: one.change })).match(/"\+","(living_demo_[0-9a-f]{16})","path","shared\.ts"/) ?? [];
  assert.ok(id, "the file's item");
  const put = await here.put([
    ["-", "living_demo", "version", one.version], ["+", "living_demo", "version", version],
    ["-", id, "text", demo("one")["shared.ts"]], ["+", id, "text", files["shared.ts"]],
  ]);
  assert.ok(put.ok, JSON.stringify(put));
  const went = await here.wait(version);
  assert.deepEqual([went.ok, went.running], [false, one.version]);
  assert.match(went.error, /wasn't saved on this computer/);
  assert.equal(runsNow().server, "one");
  const over = await here.save(version, { "page.ts": files["page.ts"]! + "// mine\n" });
  assert.ok(!over.ok && over.refused.code === "living.elsewhere", JSON.stringify(over));
  const stale = await here.save(one.version, { "x.md": "x\n" });
  assert.ok(!stale.ok && stale.refused.code === "living.elsewhere", "nor merged with");
  const retried = await here.invoke("living.retry", { plugin: "demo" });
  assert.ok(retried.ok);
  assert.equal((await here.wait(version)).ok, false, "trying again doesn't allow it");
  const agent = await here.invoke("living.allow", { plugin: "demo", version });
  assert.ok(!agent.ok && agent.refused.code === "living.person");
  assert.ok((await here.invoke("living.allow", { plugin: "demo", version }, "human")).ok);
  await until(() => runsNow().server === "theirs", "the allowed version runs");
});

test("files changed on the map some other way don't run, even when the version says one that may", async (t) => {
  const b = await bench(t, temp());
  const one = await good(b, null, demo("one"));
  const [, id] = JSON.stringify(await b.invoke("history.get", { change: one.change })).match(/"\+","(living_demo_[0-9a-f]{16})","path","shared\.ts"/) ?? [];
  assert.ok((await b.put([["-", id, "text", demo("one")["shared.ts"]], ["+", id, "text", demo("sneaky")["shared.ts"]]])).ok);
  await b.page("p1");
  await until(() => /aren't the version/.test(b.told.at(-1)?.[0]?.error ?? ""), "it is said");
  assert.equal(runsNow().server, "one");
  const over = await b.save(one.version, { "x.md": "x\n" });
  assert.ok(!over.ok && over.refused.code === "living.outside");
});

test("a start runs the version that ran, the last that worked, and skips one that stopped the server", async (t) => {
  const dir = temp();
  let b = await bench(t, dir);
  const one = await good(b, null, demo("one"));
  const bad = await b.save(one.version, { "server.ts": "throw new Error('no import');\nexport default {};" });
  assert.ok(bad.ok);
  assert.equal((await b.wait(bad.output.version)).ok, false);
  await b.stop();
  assert.equal(runsNow().server, undefined);

  b = await bench(t, dir);
  await until(() => runsNow().server === "one", "the version that worked");
  const p = await b.page("p1");
  await until(() => p.follow.version("demo") === one.version, "on the page too");
  const two = await good(b, bad.output.version, demo("two"));
  await b.stop();

  // As a server killed while trying a version leaves it: the map has three, and it was being tried.
  const copies = new Copies(join(dir, "living"));
  const three = copies.write("demo", demo("three"));
  copies.set("demo", (k) => {
    k.allowed.push(three);
    k.trying = three;
  });
  // And with the running one's copy gone: it is made again from the map.
  rmSync(copies.at("demo", two.version), { recursive: true });
  b = await bench(t, dir);
  await until(() => runsNow().server === "two", "two, from the map");
  assert.ok(existsSync(join(copies.at("demo", two.version), "shared.ts")));
  const state = JSON.parse(readFileSync(join(dir, "living", "state.json"), "utf8")).demo;
  assert.match(state.failed[three], /server stopped/);
  assert.equal(state.trying, undefined);
});

test("switched with no page open, the first page that can't load it sends both back", async (t) => {
  const b = await bench(t, temp());
  const one = await good(b, null, demo("one"));
  const p0 = await b.page("p0");
  await until(() => runsNow().page === "one", "one, on a page");
  p0.close();
  p0.follow.stop();
  const two = await good(b, one.version, demo("two", { "page.ts": "export default { id: 'demo', apply() { throw new Error('late page'); } };" }));
  assert.equal(runsNow().server, "two");
  const p = await b.page("p1");
  await until(() => runsNow().server === "one" && p.follow.version("demo") === one.version, "both go back");
  const went = await b.wait(two.version);
  assert.deepEqual([went.ok, went.running], [false, one.version]);
  assert.match(went.error, /late page/);
});

test("a page opened with ?living=off isn't waited for and loads none; other plugins keep running through a switch", async (t) => {
  const b = await bench(t, temp(), { check: 5000, away: 5000, start: 5000 });
  const off = await b.page("off", { loads: false });
  const before = new Map(b.host.loader.status().map((s) => [s.id, b.host.loader.fiber(s.id)!.committed]));
  const at = performance.now();
  const one = await good(b, null, demo("one"));
  await good(b, one.version, demo("two"));
  assert.ok(performance.now() - at < 4000, "it waited for no page");
  assert.equal(off.follow.version("demo"), undefined);
  for (const [id, committed] of before) assert.equal(b.host.loader.fiber(id)!.committed, committed, `${id} wasn't reloaded`);
});

test("the page: ?living=off, and what a plugin's line says", () => {
  assert.deepEqual([loadsAt(""), loadsAt("?living=off"), loadsAt("?x=1&living=on")], [true, false, true]);
  const s: PluginState = { name: "demo", phase: "steady", n: 1, files: [], running: "v1", map: "v1", load: { version: "v1", page: [{ id: "demo", plugin: "p.ts" }] } };
  assert.equal(statusOf(s, "v1", undefined, true).tone, "ok");
  assert.equal(statusOf(s, undefined, "why", true).text, "this page couldn't load it");
  assert.equal(statusOf({ ...s, map: "v2", error: "why" }, "v1", undefined, true).text, "running an earlier version");
  assert.equal(statusOf({ ...s, phase: "trying" }, undefined, undefined, true).text, "switching");
  assert.equal(statusOf(s, undefined, undefined, false).tone, "busy");
});

test("a view that can't draw out of sight sends both sides back before the switch is final", async (t) => {
  const b = await bench(t, temp());
  let bad = "";
  const p = await b.page("p1", { draw: (path) => (bad && path.includes(bad) ? "Demo couldn't draw: no draw" : undefined) });
  const one = await good(b, null, demo("one"));
  bad = versionOf(demo("two"));
  const out = await b.save(one.version, demo("two"));
  assert.ok(out.ok);
  const went = await b.wait(out.output.version);
  assert.deepEqual([went.ok, went.running], [false, one.version]);
  assert.match(went.error, /no draw/);
  await until(() => p.follow.version("demo") === one.version && runsNow().page === "one", "the page is back");
  assert.deepEqual(runsNow(), { server: "one", page: "one" });
});

test("a view that fails on the page: in the version's trial both sides go back; after it, it is only said", async (t) => {
  const b = await bench(t, temp(), undefined, 300);
  const p = await b.page("p1");
  const one = await good(b, null, demo("one"));
  const two = await good(b, one.version, demo("two"));
  assert.equal(b.told.at(-1)![0]!.trial, true);
  // About a version that isn't the one that runs, or from a page that isn't open: nothing.
  await b.pages.failed("p1", "demo", one.version, "an old one");
  await b.pages.failed("gone", "demo", two.version, "a stranger");
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(runsNow().server, "two");
  await b.pages.failed("p1", "demo", two.version, "demo/view couldn't draw: late");
  await until(() => runsNow().server === "one" && p.follow.version("demo") === one.version, "both go back");
  const went = await b.wait(two.version);
  assert.deepEqual([went.ok, went.running], [false, one.version]);
  assert.match(went.error, /late/);
  // It went back from a version that failed: that one is never what a failure goes back to.
  assert.equal(b.told.at(-1)![0]!.trial, false);
  await b.pages.failed("p1", "demo", one.version, "demo/view couldn't draw: old trouble");
  await until(() => !!b.told.at(-1)![0]!.view, "it is said");
  assert.equal(runsNow().server, "one");

  const three = await good(b, two.version, demo("three"));
  assert.equal(b.told.at(-1)![0]!.view, undefined, "a new version starts with nothing said");
  await until(() => b.told.at(-1)![0]!.trial === false, "its trial ends");
  await b.pages.failed("p1", "demo", three.version, "demo/view couldn't draw: much later");
  await until(() => /much later/.test(b.told.at(-1)![0]!.view ?? ""), "it is said");
  assert.deepEqual(runsNow(), { server: "three", page: "three" });
});

test("what a plugin's page keys held is kept through a switch, and a version that is put away leaves nothing in them", async () => {
  const rt = new Runtime();
  rt.root.plugin(here);
  await rt.settle();
  const read = rt.root.get<HereRead>("here.read");
  const holder = rt.root.get<HereHold>(HOLD);
  /** One version of a plugin that has a page key. */
  const start = async (id = "shop") => {
    let set!: (v: string) => void;
    const fiber = rt.root.plugin({
      id,
      inject: ["here.declare", "here.set"],
      apply(ctx: Context) {
        ctx.get<HereDeclare>("here.declare").declare({ key: "shop.window", scope: "page" });
        set = (v) => ctx.get<HereSet>("here.set").set("shop.window", v);
      },
    } as Plugin);
    await rt.settle();
    return { set, stop: async () => (await fiber.dispose(), await rt.settle()) };
  };
  const window = () => read.get("shop.window");

  const one = await start();
  one.set("14 days");
  let release = holder.hold();
  await one.stop();
  assert.equal(window(), undefined, "nothing of it is there while it is away");
  const bad = await start();
  assert.equal(window(), "14 days");
  bad.set("broken");
  await bad.stop();
  const back = await start();
  assert.equal(window(), "14 days", "as it was before the one that was put away");
  await release();
  back.set("7 days");

  // Let go: it goes with its plugin, as before.
  await back.stop();
  const after = await start();
  assert.equal(window(), undefined);
  after.set("1 day");
  release = holder.hold();
  await after.stop();
  await release();
  const late = await start();
  assert.equal(window(), undefined, "not once it was let go");
  await late.stop();
});

