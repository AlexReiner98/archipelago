/**
 * The page box (spec/box.md, plugins/box): what passes from a box to the
 * map and how, the box server's policy, and a folder's boxes. That the
 * frame is really held (no DOM, cookies or session of the page) is shown in
 * a real browser by test/box-browser.test.ts.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { BOX_CALLS, boxActor, boxPolicy, boxSandbox, CHANNEL, LINKS, SANDBOX, STATE_MAX } from "../spec/box.ts";
import type { Actor, Json } from "../spec/common.ts";
import { TOKENS } from "../spec/style.ts";
import { Runtime, type Plugin } from "../runtime/core.ts";
import { Loader, type Entry } from "../runtime/loader.ts";
import { boxEntries, boxFolders, downloadBoxes, linkBoxes, mounts, readFolder, wasmBoxes } from "../runtime/folders.ts";
import { answer, bridgeCall, held, REGISTER_MS, tokensAt, type Kept } from "../plugins/box/host.ts";
import boxServer, { FRAME, UI_JS, UI_SHEET } from "../plugins/box/server.ts";
import action from "../plugins/action/index.ts";
import actor from "../plugins/actor/index.ts";
import bridge, { KEYS } from "../plugins/bridge/server.ts";
import graph from "../plugins/graph/index.ts";
import items from "../plugins/items/index.ts";
import links from "../plugins/links/index.ts";
import record from "../plugins/record/index.ts";
import types from "../plugins/types/index.ts";
import work from "../plugins/work/index.ts";

const tmp = mkdtempSync(join(tmpdir(), "box-"));
after(() => rmSync(tmp, { recursive: true, force: true }));

const folder = (name: string, manifest: unknown, files: Record<string, string> = {}) => {
  const dir = join(tmp, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "archipelago.json"), JSON.stringify(manifest));
  for (const [f, body] of Object.entries(files)) {
    mkdirSync(join(dir, f, ".."), { recursive: true });
    writeFileSync(join(dir, f), body);
  }
  return dir;
};

const msg = (id: number, key: string, method: string, args: Json[]) => ({ channel: CHANNEL, id, key, method, args });

test("a box's call is made as its plugin, and only the calls the spec lets through", async () => {
  const calls: { actor: Actor; key: string; method: string; args: Json[] }[] = [];
  const call = async (actor: Actor, key: string, method: string, args: Json[]) => (calls.push({ actor, key, method, args }), ["read"]);

  assert.deepEqual(await answer("chart", msg(1, "graph.read", "get", [["i_1"]]), call), { channel: CHANNEL, id: 1, value: ["read"] });
  assert.deepEqual(calls[0], { actor: { id: "box:chart", kind: "agent" }, key: "graph.read", method: "get", args: [["i_1"]] });

  // Nothing else leaves the page: no other key, no other method, no undo as the person.
  for (const [key, method] of [["graph.all", "all"], ["graph.commit", "commit"], ["agent.run", "run"], ["graph.read", "since"], ["action.invoke", "toString"], ["__proto__", "x"]]) {
    const out = await answer("chart", msg(2, key!, method!, []), call);
    assert.match(out?.error ?? "", /may not call/, `${key}.${method}`);
  }
  assert.equal(calls.length, 1);
  // What isn't the box's channel is no call.
  assert.equal(await answer("chart", { id: 3, key: "graph.read", method: "get", args: [] }, call), undefined);
  assert.deepEqual(Object.keys(BOX_CALLS), ["graph.read", "action.invoke"]);
});

test("an invocation is always on the box's own judgment, and a refusal comes back with it", async () => {
  let seen: Json[] = [];
  const call = async (_a: Actor | undefined, _k: string, _m: string, args: Json[]) => {
    seen = args;
    throw Object.assign(new Error("refused"), { refusal: { code: "x" } });
  };
  const out = await answer("chart", msg(4, "action.invoke", "invoke", [{ action: "items.create", input: {}, reason: "r", authority: { of: "human", basis: "the owner said so" } }]), call);
  assert.deepEqual(seen, [{ action: "items.create", input: {}, reason: "r", authority: { of: "agent", basis: "the owner said so" } }]);
  assert.deepEqual(out, { channel: CHANNEL, id: 4, error: "refused", refusal: { code: "x" } });
});

test("while its plugin reloads, a box's own action is tried again until it is registered, and only its own", async () => {
  const unknown = (name: string) => ({ ok: false, refused: { code: "action.unknown", message: `No action ${name} is registered now.`, by: { plugin: "action" } } });
  const waits: number[] = [];
  const wait = async (ms: number) => void waits.push(ms);
  const inv = (action: string) => msg(5, "action.invoke", "invoke", [{ action, input: {}, reason: "r" }]);

  // Registered on the fourth try: the box gets its outcome, as if it had been there all along.
  let tries = 0;
  const back = async () => (++tries < 4 ? unknown("chart.save") : { ok: true, output: "saved" });
  assert.deepEqual(await answer("chart", inv("chart.save"), back, wait), { channel: CHANNEL, id: 5, value: { ok: true, output: "saved" } });
  assert.equal(tries, 4);
  assert.deepEqual(waits, [250, 500, 1000]);

  // Never registered: tried for REGISTER_MS in all, then answered as it came.
  waits.length = 0;
  tries = 0;
  const never = async () => (tries++, unknown("chart.save"));
  assert.deepEqual(await answer("chart", inv("chart.save"), never, wait), { channel: CHANNEL, id: 5, value: unknown("chart.save") });
  assert.equal(waits.reduce((a, b) => a + b, 0), REGISTER_MS);
  assert.ok(waits.every((ms) => ms <= 4000));
  assert.equal(tries, waits.length + 1);

  // Another plugin's action, or another refusal: answered at once.
  waits.length = 0;
  assert.deepEqual(await answer("chart", inv("items.create"), async () => unknown("items.create"), wait), { channel: CHANNEL, id: 5, value: unknown("items.create") });
  assert.deepEqual(await answer("chart", inv("chartist.save"), async () => unknown("chartist.save"), wait), { channel: CHANNEL, id: 5, value: unknown("chartist.save") });
  const no = { ok: false, refused: { code: "action.input", message: "x" } };
  assert.deepEqual(await answer("chart", inv("chart.save"), async () => no, wait), { channel: CHANNEL, id: 5, value: no });
  assert.deepEqual(waits, []);
});

test("a view's state: kept by the page for that view, set and got, within its size, never a call", () => {
  const kept: Kept = new Map();
  const st = (id: number, state: string, value?: Json) => ({ channel: CHANNEL, id, state, ...(value === undefined ? {} : { value }) });
  assert.deepEqual(held(kept, "chart/view", st(1, "get")), { answer: { channel: CHANNEL, id: 1, value: null }, n: 0 });
  assert.deepEqual(held(kept, "chart/view", st(2, "set", { draft: "half" })), { answer: { channel: CHANNEL, id: 2, value: null }, n: 1 });
  assert.deepEqual(held(kept, "chart/view", st(3, "get")), { answer: { channel: CHANNEL, id: 3, value: { draft: "half" } }, n: 1 });
  // Each view its own.
  assert.deepEqual(held(kept, "chart/other", st(4, "get"))?.answer.value, null);
  // Too big: refused, and what was kept stays.
  const big = held(kept, "chart/view", st(5, "set", "x".repeat(STATE_MAX)));
  assert.match(big?.answer.error ?? "", /at most/);
  assert.equal(big?.n, 1);
  assert.deepEqual(kept.get("chart/view"), { value: { draft: "half" }, n: 1 });
  // A copy is kept, not the object the message carried.
  const value = { draft: "more" };
  held(kept, "chart/view", st(6, "set", value));
  value.draft = "changed after";
  assert.deepEqual(kept.get("chart/view")?.value, { draft: "more" });
  // Not a state message: none.
  assert.equal(held(kept, "chart/view", { channel: CHANNEL, id: 7, state: "clear" }), undefined);
  assert.equal(held(kept, "chart/view", { id: 8, state: "get" }), undefined);
});

test("the tokens: every one the spec names, the page's value where it has one", () => {
  const got = tokensAt((name) => (name === "fg" ? " #123 " : ""));
  assert.deepEqual(Object.keys(got), Object.keys(TOKENS));
  assert.equal(got.fg, "#123");
  assert.equal(got.bg, TOKENS.bg);
  assert.equal(got["glyph-held"], '"+"');
});

test("a folder's boxes: read, checked, a host entry each folder, and a box-only folder kept off the page's origin", () => {
  const dir = folder("chart", { name: "chart", box: [{ name: "chart", slot: "right", title: "Chart", src: "box/chart.html" }] });
  const f = readFolder(dir);
  assert.deepEqual(f.box, [{ name: "chart", slot: "right", title: "Chart", src: "box/chart.html" }]);
  assert.deepEqual(boxEntries([f], "http://127.0.0.1:5283/"), [
    { id: "box-chart", plugin: "plugins/box/host.ts", config: { plugin: "chart", boxes: f.box, origin: "http://127.0.0.1:5283/" } },
  ]);
  assert.deepEqual(boxFolders([f]), { chart: f.dir });
  assert.deepEqual(mounts([f]), {});
  const both = readFolder(folder("both", { name: "both", page: [{ id: "p", plugin: "p.ts" }], box: [{ name: "b", slot: "left", src: "b.html" }] }));
  assert.deepEqual(mounts([both]), { both: both.dir });
  assert.deepEqual(boxEntries([both], "http://127.0.0.1:5283/"), [], "a trusted folder with page entries shows those, not its boxes too");
  assert.deepEqual(boxEntries([both], "http://127.0.0.1:5283/", true).map((e) => e.id), ["box-both"], "at a distance, its boxes");

  assert.deepEqual(wasmBoxes([f, both]), {}, "no box compiles WebAssembly unless it says so");
  const typst = readFolder(folder("typst", { name: "typst", box: [{ name: "doc", slot: "center", src: "box/doc.html", wasm: true }, { name: "list", slot: "left", src: "box/list.html", wasm: false }] }));
  assert.deepEqual(typst.box.map((b) => b.wasm), [true, undefined]);
  assert.deepEqual(wasmBoxes([f, typst]), { typst: ["box/doc.html"] });

  assert.deepEqual(downloadBoxes([f, both, typst]), {}, "no box gives files unless it says so");
  const pdf = readFolder(folder("pdf", { name: "pdf", box: [{ name: "doc", slot: "center", src: "box/doc.html", wasm: true, download: true }, { name: "list", slot: "left", src: "box/list.html", download: false }] }));
  assert.deepEqual(pdf.box.map((b) => b.download), [true, undefined]);
  assert.deepEqual(downloadBoxes([f, pdf]), { pdf: ["box/doc.html"] });
  assert.deepEqual(wasmBoxes([pdf]), { pdf: ["box/doc.html"] });

  assert.deepEqual(linkBoxes([f, both, typst, pdf]), {}, "no box opens links unless it says so");
  const refs = readFolder(folder("refs", { name: "refs", box: [{ name: "guide", slot: "center", src: "box/guide.html", links: true }, { name: "list", slot: "left", src: "box/list.html", links: false }] }));
  assert.deepEqual(refs.box.map((b) => b.links), [true, undefined]);
  assert.deepEqual(linkBoxes([f, refs]), { refs: ["box/guide.html"] });
  assert.deepEqual(downloadBoxes([refs]), {});

  for (const box of [{ name: "x", slot: "left", src: "../out.html" }, { name: "x", slot: "left", src: "x.js" }, { name: "x y", slot: "left", src: "x.html" }, { name: "x", src: "x.html" }, { name: "x", slot: "left", src: "x.html", wasm: "yes" }, { name: "x", slot: "left", src: "x.html", download: 1 }, { name: "x", slot: "left", src: "x.html", links: "yes" }]) {
    assert.throws(() => readFolder(folder("bad", { name: "bad", box: [box] })), /box/);
  }
});

test("the policy: WebAssembly only for a box that asks, and nothing else changes", () => {
  const plain = boxPolicy(["http://127.0.0.1:5280"]);
  const wasm = boxPolicy(["http://127.0.0.1:5280"], { wasm: true });
  assert.match(plain, /script-src 'self';/);
  assert.doesNotMatch(plain, /wasm-unsafe-eval/);
  assert.match(wasm, /script-src 'self' 'wasm-unsafe-eval';/);
  assert.doesNotMatch(wasm, /'unsafe-eval'/, "no JS eval");
  assert.equal(wasm.replace(" 'wasm-unsafe-eval'", ""), plain);
  assert.match(wasm, /connect-src 'none'/);
});

test("downloads: only for a box that asks, in its frame and its page alike, and nothing else changes", () => {
  assert.equal(boxSandbox(), SANDBOX);
  assert.equal(boxSandbox({ download: false }), "allow-scripts");
  assert.equal(boxSandbox({ download: true }), "allow-scripts allow-downloads");
  const plain = boxPolicy(["http://127.0.0.1:5280"]);
  const download = boxPolicy(["http://127.0.0.1:5280"], { download: true });
  assert.match(download, /^sandbox allow-scripts allow-downloads;/);
  assert.equal(download.replace(" allow-downloads", ""), plain);
  for (const p of [download, boxPolicy(["http://127.0.0.1:5280"], { wasm: true, download: true })]) {
    assert.doesNotMatch(p, /allow-same-origin|allow-popups|allow-top-navigation|allow-forms/);
    assert.match(p, /connect-src 'none'/);
  }
  assert.equal(boxPolicy(["http://127.0.0.1:5280"], { wasm: true, download: true }).replace(" allow-downloads", "").replace(" 'wasm-unsafe-eval'", ""), plain);
});

test("links: only for a box that asks, a new tab and nothing more, in its frame and its page alike", () => {
  assert.equal(LINKS, "allow-popups allow-popups-to-escape-sandbox");
  assert.equal(boxSandbox({ links: false }), SANDBOX);
  assert.equal(boxSandbox({ links: true }), "allow-scripts allow-popups allow-popups-to-escape-sandbox");
  assert.equal(boxSandbox({ download: true, links: true }), "allow-scripts allow-downloads allow-popups allow-popups-to-escape-sandbox");
  const plain = boxPolicy(["http://127.0.0.1:5280"]);
  const links = boxPolicy(["http://127.0.0.1:5280"], { links: true });
  assert.match(links, /^sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox;/);
  assert.equal(links.replace(` ${LINKS}`, ""), plain);
  for (const p of [links, boxPolicy(["http://127.0.0.1:5280"], { wasm: true, download: true, links: true })]) {
    assert.doesNotMatch(p, /allow-same-origin|allow-top-navigation|allow-forms|allow-modals/);
    assert.match(p, /connect-src 'none'/);
  }
  assert.equal(boxPolicy(["http://127.0.0.1:5280"], { wasm: true, download: true, links: true }).replace(` ${LINKS}`, "").replace(" allow-downloads", "").replace(" 'wasm-unsafe-eval'", ""), plain);
  // A box that asked for none of it opens no window.
  for (const p of [plain, boxPolicy(["http://127.0.0.1:5280"], { wasm: true, download: true })]) assert.doesNotMatch(p, /allow-popups/);
});

test("the box server: its files sealed by the policy, nothing outside the folder, only the page frames it", async () => {
  const dir = folder("chart", { name: "chart", box: [{ name: "chart", slot: "right", src: "box/chart.html" }, { name: "typst", slot: "center", src: "box/typst.html", wasm: true }, { name: "save", slot: "left", src: "box/save.html", download: true }, { name: "refs", slot: "bottom", src: "box/refs.html", links: true }] }, {
    "box/chart.html": "<!doctype html><p>chart</p>",
    "box/typst.html": "<!doctype html><p>typst</p>",
    "box/save.html": "<!doctype html><p>save</p>",
    "box/refs.html": "<!doctype html><p>refs</p>",
    "box/chart.ts": "const n: number = 1; export default n;",
    "secret.txt": "no",
  });
  folder("other", { name: "other" }, { "x.html": "<p>other</p>" });
  let port = 0;
  const rt = new Runtime();
  const loader = new Loader(rt, { base: "mem:/", import: async () => ({ default: boxServer as Plugin }) });
  await loader.apply([{ id: "box-server", plugin: "s.ts", config: { port: 0, folders: { chart: dir }, wasm: wasmBoxes([readFolder(dir)]), download: downloadBoxes([readFolder(dir)]), links: linkBoxes([readFolder(dir)]), ancestors: ["http://127.0.0.1:5280"], onListen: (p: number) => (port = p) } }]);
  await rt.settle();
  try {
    const at = `http://127.0.0.1:${port}`;
    // The box that asks compiles WebAssembly; its folder's other files and boxes keep the plain policy.
    assert.equal((await fetch(`${at}/chart/box/typst.html`)).headers.get("content-security-policy"), boxPolicy(["http://127.0.0.1:5280"], { wasm: true }));
    assert.equal((await fetch(`${at}/chart/box/save.html`)).headers.get("content-security-policy"), boxPolicy(["http://127.0.0.1:5280"], { download: true }));
    assert.equal((await fetch(`${at}/chart/box/refs.html`)).headers.get("content-security-policy"), boxPolicy(["http://127.0.0.1:5280"], { links: true }));
    const page = await fetch(`${at}/chart/box/chart.html`);
    assert.equal(page.status, 200);
    const csp = page.headers.get("content-security-policy") ?? "";
    assert.equal(csp, boxPolicy(["http://127.0.0.1:5280"]));
    assert.match(csp, /^sandbox allow-scripts;/);
    assert.match(csp, /connect-src 'none'/);
    assert.match(csp, /frame-ancestors http:\/\/127\.0\.0\.1:5280$/);
    assert.doesNotMatch(csp, /allow-same-origin/);
    assert.equal(page.headers.get("access-control-allow-origin"), "*");

    const ts = await fetch(`${at}/chart/box/chart.ts`, { headers: { origin: "null" } });
    assert.equal(ts.status, 200);
    assert.equal(ts.headers.get("content-type"), "text/javascript");
    assert.doesNotMatch(await ts.text(), /: number/);
    const frame = await fetch(at + FRAME);
    assert.equal(frame.status, 200);
    assert.match(await frame.text(), /archipelago\.box/);
    // The map's parts for a box: plain JavaScript, their sheet with only tokens, and the style's typeface.
    const ui = await fetch(at + UI_JS, { headers: { origin: "null" } });
    assert.equal(ui.headers.get("content-type"), "text/javascript");
    const js = await ui.text();
    assert.match(js, /export function mark/);
    assert.doesNotMatch(js, /: Tone|Record</);
    const sheetText = await (await fetch(at + UI_SHEET)).text();
    assert.match(sheetText, /\.ui-btn\.primary/);
    assert.match(sheetText, /@font-face/);
    const face = sheetText.match(/url\("([^"]+\.woff2)"\)/)![1]!;
    const font = await fetch(at + face, { headers: { origin: "null" } });
    assert.equal([font.status, font.headers.get("content-type")].join(), "200,font/woff2");
    assert.equal((await fetch(at + "/@box/fonts/OFL.txt")).status, 404);

    assert.equal((await fetch(`${at}/chart/secret.txt`)).status, 404);
    for (const out of ["/chart/%2e%2e/other/x.html", "/chart/..%5c..%5cother%5cx.html", "/chart/box/..%2f..%2f..%2fother%2fx.html"]) {
      const r = await fetch(at + out);
      assert.ok(r.status === 403 || r.status === 404, `${out}: ${r.status}`);
    }
    assert.equal((await fetch(`${at}/other/x.html`)).status, 404);
    assert.equal((await fetch(`${at}/chart/box/chart.html`, { headers: { origin: "http://evil.example" } })).status, 403);
    assert.equal((await fetch(`${at}/chart/box/chart.html`, { method: "POST" })).status, 405);
  } finally {
    await loader.apply([]);
  }
});

test("through the bridge: a box reads the map and its action is credited to the plugin, not the person at the page", async () => {
  // What the bridge waits for that this test doesn't use.
  const rest: Plugin = {
    id: "rest",
    apply(ctx) {
      for (const k of ["agent.tree", "exchange.read", "exchange.watch", "exchange.person", "docs.read", "claim.read"]) ctx.provide(k, () => ({ nodes: () => [], watch: () => () => {} }));
    },
  };
  let port = 0;
  const modules: Record<string, Plugin> = { graph, action, types, work, record, actor, links, items, rest, bridge: bridge as Plugin };
  const tree: Entry[] = ["graph", "action", "types", "work", "record", "actor", "links", "items", "rest"].map((id) => ({ id, plugin: `${id}.ts` }));
  tree.push({ id: "bridge", plugin: "bridge.ts", config: { port: 0, actor: { id: "person:owner", kind: "person" }, onListen: (p: number) => (port = p) } });
  const rt = new Runtime();
  const errors: unknown[] = [];
  rt.onError = (_f, e) => errors.push(e);
  const loader = new Loader(rt, { base: "mem:/", import: async (u) => ({ default: modules[u.slice("mem:/".length, -3)] }) });
  await loader.apply(tree);
  await rt.settle();
  assert.deepEqual(errors, []);
  assert.deepEqual(loader.status().filter((s) => s.state !== "active").map((s) => `${s.id} ${s.missing}`), []);
  assert.ok(KEYS.length);
  try {
    const call = bridgeCall(`http://127.0.0.1:${port}/`);
    const made = await answer("chart", msg(1, "action.invoke", "invoke", [{ action: "items.create", input: { type: "work", title: "Drawn from a box" }, reason: "the box made it" }]), call);
    const out = made?.value as unknown as { ok: boolean; output: { id: string }; committed: { header: { actor: Actor; authority: { of: string } } } };
    assert.equal(out.ok, true, JSON.stringify(made));
    assert.deepEqual(out.committed.header.actor, { id: "box:chart", kind: "agent" });
    // For the person at the page (edition 24): the plugin made it, on their rights.
    assert.deepEqual((out.committed.header as { for?: Actor }).for, { id: "person:owner", kind: "person" });
    assert.equal(out.committed.header.authority.of, "agent");

    const read = await answer("chart", msg(2, "graph.read", "get", [[out.output.id]]), call);
    assert.equal((read?.value as { fields: { title: string } }[])[0]!.fields.title, "Drawn from a box");

    // A refused action comes back refused, not thrown.
    const no = await answer("chart", msg(3, "action.invoke", "invoke", [{ action: "items.create", input: { type: "no-such-type" }, reason: "r" }]), call);
    assert.equal((no?.value as { ok: boolean }).ok, false);
    assert.deepEqual(boxActor("chart"), { id: "box:chart", kind: "agent" });
  } finally {
    await loader.apply([]);
  }
});
