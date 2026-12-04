/**
 * Plugin folders reload as they are edited: the Node host (runtime/node.ts),
 * what it keeps of its reloads (runtime/hmr.ts `Reloads`), and the whole
 * server, where one edit to a helper that both sides use reaches both.
 */
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { randomInt } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { graph, NodeHost, type HotResult } from "../runtime/node.ts";
import { holds } from "../runtime/folders.ts";
// The servers these start keep their maps encrypted (plugins/vault): off Windows, whose root key sits in the test's own home, the
// system's key store is the person's own, so they get a root key of the test's instead.
if (process.platform !== "win32") process.env.ARCHIPELAGO_ROOT_KEY ??= (await import("node:crypto")).randomBytes(32).toString("hex");

const root = fileURLToPath(new URL("..", import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), "reload-"));
/** The servers running now. */
const children = new Set<ChildProcess>();
/** Stops a server, and waits until it has. A hard stop: its data goes with `tmp`. */
const end = (child: ChildProcess) =>
  new Promise<void>((ok) => {
    if (!children.has(child)) return ok();
    child.on("close", () => ok());
    child.kill("SIGKILL");
  });
after(async () => {
  await Promise.all([...children].map(end));
  rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

/** A folder with a helper that two entries import, an entry on its own, and a file only a page would load. */
function shop(name: string) {
  const at = join(tmp, name);
  mkdirSync(at, { recursive: true });
  const put = (file: string, src: string) => writeFileSync(join(at, file), src);
  const entry = (id: string, from = 'import { plan } from "./plan.ts"') =>
    `${from};\nexport default { id: "${id}", apply(ctx: any) { ctx.provide("${name}.${id}", () => plan); } };\n`;
  put("plan.ts", 'export const plan: string = "one";\n');
  put("shop.ts", entry("shop"));
  put("stock.ts", entry("stock"));
  put("other.ts", 'export default { id: "other", apply() {} };\n');
  put("view.ts", 'import { plan } from "./plan.ts";\nexport default plan;\n');
  return { at, put, entry, tree: ["shop", "stock", "other"].map((id) => ({ id, plugin: pathToFileURL(join(at, `${id}.ts`)).href })) };
}

/** A host whose changes can be waited for. */
async function hostOn(tree: { id: string; plugin: string }[], watch?: string[]) {
  const results: HotResult[] = [];
  const unwatched: string[] = [];
  let on: () => void = () => {};
  const host = new NodeHost({
    base: pathToFileURL(tmp + "/").href,
    tree,
    watch,
    onUnwatched: (dir, why) => void unwatched.push(`${dir}: ${why}`),
    onReload: (r) => {
      results.push(r);
      on();
    },
  });
  host.runtime.onError = () => {};
  await host.start();
  const until = (want: (r: HotResult) => boolean) =>
    new Promise<HotResult>((ok) => {
      on = () => {
        const r = results.find(want);
        if (r) ok(r);
      };
      on();
    });
  return { host, until, unwatched };
}

test("a helper edited in any of several watched folders reloads the entries that import it, and only those", async () => {
  const a = shop("a");
  const b = shop("b");
  const { host, until } = await hostOn([...a.tree, ...b.tree.map((e) => ({ ...e, id: `b-${e.id}` }))], [a.at, b.at]);
  try {
    const other = host.loader.fiber("other");
    const shopB = host.loader.fiber("b-shop");
    a.put("plan.ts", 'export const plan: string = "two";\n');
    assert.deepEqual((await until((r) => r.reloaded.includes("shop"))).reloaded, ["shop", "stock"]);
    assert.equal(host.loader.fiber("other"), other);
    assert.equal(host.loader.fiber("b-shop"), shopB);
    b.put("plan.ts", 'export const plan: string = "two";\n');
    assert.deepEqual((await until((r) => r.reloaded.includes("b-shop"))).reloaded, ["b-shop", "b-stock"]);
    assert.deepEqual(host.reloads.state(holds({ dir: a.at })).reloaded?.entries, ["shop", "stock"]);
    assert.deepEqual(host.reloads.state(holds({ dir: a.at })).problems, []);
  } finally {
    await host.stop();
  }
});

test("a fix in one file finishes the change that failed: no entry is left on the old version", async () => {
  const f = shop("fix");
  const { host } = await hostOn(f.tree);
  const fibers = () => ["shop", "stock", "other"].map((id) => host.loader.fiber(id));
  const state = () => host.reloads.state(holds({ dir: f.at }));
  const renamed = 'import { plans as plan } from "./plan.ts"';
  try {
    const before = fibers();
    // The helper's export has a new name. stock.ts uses it, and shop.ts still asks for the old one.
    f.put("plan.ts", 'export const plans: string = "two";\n');
    f.put("stock.ts", f.entry("stock", renamed));
    const bad = await host.hot([join(f.at, "plan.ts"), join(f.at, "stock.ts")]);
    assert.ok(bad.error);
    assert.deepEqual(fibers(), before);
    assert.equal(state().reloaded, undefined);
    assert.match(state().problems.join("\n"), /^kept the old version: plan\.ts, stock\.ts changed, but it didn't import \(.*plan.*\)$/);

    // Another entry in the folder still reloads, and the problem is still there.
    f.put("other.ts", 'export default { id: "other", apply() {} }; // again\n');
    assert.deepEqual((await host.hot([join(f.at, "other.ts")])).reloaded, ["other"]);
    assert.equal(state().problems.length, 1);
    assert.deepEqual(state().reloaded?.entries, ["other"]);

    // Fixing shop.ts reloads stock.ts too: its new version had never run.
    f.put("shop.ts", f.entry("shop", renamed));
    assert.deepEqual((await host.hot([join(f.at, "shop.ts")])).reloaded, ["shop", "stock"]);
    assert.deepEqual(state().problems, []);
  } finally {
    await host.stop();
  }
});

test("a file that isn't there yet: adding it reloads what imports it", async () => {
  const f = shop("fresh");
  const { host, until } = await hostOn(f.tree, [f.at]);
  try {
    const was = host.loader.fiber("shop");
    f.put("shop.ts", f.entry("shop", 'import { plan } from "./fresh.ts"'));
    await until((r) => !!r.error);
    assert.equal(host.loader.fiber("shop"), was);
    f.put("fresh.ts", 'export const plan: string = "new";\n');
    await until((r) => r.reloaded.includes("shop"));
    assert.notEqual(host.loader.fiber("shop"), was);
  } finally {
    await host.stop();
  }
});

test("an entry that doesn't start after a reload goes back to its old version, and that is said until it starts", async () => {
  const f = shop("start");
  const { host } = await hostOn(f.tree);
  const state = () => host.reloads.state(holds({ dir: f.at }));
  const plans = () => ["shop", "stock"].map((id) => host.runtime.root.get(`start.${id}`));
  const bad = 'import { plan } from "./plan.ts";\nexport default { id: "shop", apply() { throw new Error(`no ${plan} stock`); } };\n';
  try {
    f.put("shop.ts", bad);
    const r = await host.hot([join(f.at, "shop.ts")]);
    assert.ok(r.error);
    assert.deepEqual(r.reloaded, []);
    assert.deepEqual(host.loader.status().map((s) => s.state), ["active", "active", "active"]);
    assert.deepEqual(plans(), ["one", "one"]);
    assert.deepEqual(state().problems, ["kept the old version: shop.ts changed, but it didn't start (shop didn't start: no one stock)"]);

    // Putting the file back reloads it, and nothing is wrong.
    f.put("shop.ts", f.entry("shop"));
    assert.deepEqual((await host.hot([join(f.at, "shop.ts")])).reloaded, ["shop"]);
    assert.deepEqual(state().problems, []);

    // What changed with it goes back too, and reloads once it is fixed.
    f.put("shop.ts", bad);
    f.put("plan.ts", 'export const plan: string = "two";\n');
    await host.hot([join(f.at, "shop.ts"), join(f.at, "plan.ts")]);
    assert.deepEqual(plans(), ["one", "one"]);
    f.put("shop.ts", f.entry("shop"));
    assert.deepEqual((await host.hot([join(f.at, "shop.ts")])).reloaded, ["shop", "stock"]);
    assert.deepEqual(plans(), ["two", "two"]);
    assert.deepEqual(state().problems, []);
  } finally {
    await host.stop();
  }
});

test("an entry that never started is said, until it does", async () => {
  const f = shop("never");
  f.put("other.ts", 'export default { id: "other", apply() { throw new Error("no stock"); } };\n');
  const { host } = await hostOn(f.tree);
  const state = () => host.reloads.state(holds({ dir: f.at }));
  try {
    assert.deepEqual(state().problems, ["other didn't start (no stock)"]);
    // Its next change fails to import: there is no old version to keep.
    f.put("other.ts", "export default {{{ not code\n");
    await host.hot([join(f.at, "other.ts")]);
    assert.match(state().problems.join("\n"), /^not reloaded: other\.ts changed, but it didn't import \(.*\)\nother isn't running$/);
    f.put("other.ts", 'export default { id: "other", apply() {} };\n');
    await host.hot([join(f.at, "other.ts")]);
    assert.deepEqual(state().problems, []);
  } finally {
    await host.stop();
  }
});

test("a folder given by a link reloads: Node names its modules by the real folder", async () => {
  const f = shop("real");
  const link = join(tmp, "link");
  symlinkSync(f.at, link, "junction");
  const { host, until } = await hostOn(f.tree.map((e) => ({ ...e, plugin: pathToFileURL(join(link, `${e.id}.ts`)).href })), [link]);
  try {
    f.put("plan.ts", 'export const plan: string = "two";\n');
    assert.deepEqual((await until((r) => r.reloaded.includes("shop"))).reloaded, ["shop", "stock"]);
    assert.deepEqual(host.reloads.state(holds({ dir: link })).reloaded?.entries, ["shop", "stock"]);
  } finally {
    await host.stop();
  }
});

test("a folder that isn't there is said once and the rest are watched; with none to watch, nothing is", async () => {
  const f = shop("some");
  const gone = join(tmp, "none");
  const open = () => process.getActiveResourcesInfo().filter((r) => /FSEvent|Stat/.test(r)).length;
  const { host, until, unwatched } = await hostOn(f.tree, [gone, f.at]);
  try {
    assert.deepEqual(unwatched, [`${gone}: the folder isn't there`]);
    assert.equal(host.unwatched(gone), "the folder isn't there");
    assert.equal(host.unwatched(f.at), undefined);
    assert.ok(open() > 0);
    f.put("plan.ts", 'export const plan: string = "two";\n');
    await until((r) => r.reloaded.includes("shop"));
    // No entry here imports view.ts, so an edit to it never reaches the server.
    assert.equal(graph.has(pathToFileURL(join(f.at, "view.ts")).href), false);
  } finally {
    await host.stop();
  }
  // A closed watcher is gone a moment later.
  while (open()) await new Promise((ok) => setImmediate(ok));
  const off = await hostOn(f.tree);
  assert.equal(open(), 0);
  assert.equal(off.host.unwatched(f.at), "hot reload is off");
  await off.host.stop();
});

/** Has a server stop when this process does, however it ends: its stdin closes. */
const WITH_US = `data:text/javascript,${encodeURIComponent('process.stdin.on("end", () => process.exit()).on("error", () => process.exit()).resume();')}`;

/**
 * A page port to try; the adapter and bridge have the two after it. These
 * are below the ports a system gives out itself (from 32768 on Linux and
 * 49152 on Windows), and away from a map's (5180 to 6000) and the ones
 * test/maps.test.ts holds (7100 to 7900).
 */
const somePort = () => 20000 + 3 * randomInt(3333);

/**
 * Starts the whole server, with its home folder in `tmp`. When it says its
 * ports are taken, others are tried, up to ten times in all. Anything else
 * that stops it throws at once, with what it said. Once `signal` says the
 * test is over, no other is started.
 */
async function serveApp(args: string[], signal: AbortSignal, first = somePort()) {
  const home = join(tmp, "home");
  mkdirSync(home, { recursive: true });
  for (let n = 1, port = first; ; n++, port = somePort()) {
    const child = spawn(
      process.execPath,
      ["--disable-warning=ExperimentalWarning", "--import", WITH_US, join(root, "app", "server.ts"), "--data", join(tmp, `data-${port}`), "--port", String(port), "--no-write", ...args],
      {
        env: { ...process.env, HOME: home, USERPROFILE: home, ARCHIPELAGO_HOME: join(home, ".archipelago"), ARCHIPELAGO_MAP: "", ARCHIPELAGO_PORT: "", ARCHIPELAGO_PLUGINS: "", ARCHIPELAGO_WATCH: "", ARCHIPELAGO_CHECKOUT: "" },
        windowsHide: true,
      },
    );
    children.add(child);
    let out = "";
    let closed = false;
    child.stdout.on("data", (c) => (out += c));
    child.stderr.on("data", (c) => (out += c));
    // Once all it said has been read.
    child.on("close", () => {
      closed = true;
      children.delete(child);
    });
    const says = (want: RegExp) =>
      new Promise<void>((ok, no) => {
        const stopped = () => no(new Error(`the server stopped: ${out}`));
        const look = () => want.test(out) && ok();
        child.stdout.on("data", look);
        child.stderr.on("data", look);
        child.on("close", stopped);
        look();
        if (closed) stopped();
      });
    let error: unknown;
    try {
      // The last line of its start.
      await says(/^plugin folder \S+: \d+ server, /m);
    } catch (e) {
      error = e;
    }
    // Refused before it started, or one was taken in between: by the page, which stops, or by the adapter or bridge, which fails alone.
    const taken =
      (closed && new RegExp(`^refused: ports? [\\d, ]+ (is|are) already taken .*can't use ${port}-${port + 2}\\.`, "m").test(out)) ||
      [port, port + 1, port + 2].some((p) => new RegExp(`(EADDRINUSE|EACCES)\\b[^\\n]*127\\.0\\.0\\.1:${p}\\b`).test(out));
    if (!taken && !error) return { port, says, tries: n };
    await end(child);
    if (!taken) throw error;
    if (signal.aborted) throw new Error(`the test is over: ${out}`);
    if (n === 10) throw new Error(`ten sets of ports were taken, the last from ${port}: ${out}`);
  }
}

test("a server that stops for anything but its ports fails at once, with what it said", async (t) => {
  const before = children.size;
  // Refused before it looks at its ports.
  await assert.rejects(serveApp(["--map", "not a name"], t.signal), /the server stopped: refused: "not a name" is not a map name/);
  assert.equal(children.size, before);
});

test("the server: one edit to a helper in a plugin folder reaches both the server's plugin and the pages", { timeout: 60_000 }, async (t) => {
  const dir = join(tmp, "app");
  const f = shop("app");
  f.put("archipelago.json", JSON.stringify({ name: "app", server: [{ id: "app-shop", plugin: "app.ts" }], page: [{ id: "app-view", plugin: "view.ts" }] }));
  const runs = join(tmp, "runs.txt");
  writeFileSync(runs, "");
  f.put("app.ts", `import { appendFileSync } from "node:fs";\nimport { plan } from "./plan.ts";\nexport default { id: "app-shop", apply() { appendFileSync(${JSON.stringify(runs)}, plan + "\\n"); } };\n`);
  // Something else has one of its first ports, so the server starts on others.
  const holder = createServer();
  // Not in a finally: one that runs out of time never gets there.
  t.after(async () => {
    await Promise.all([...children].map(end));
    await new Promise((ok) => holder.close(ok));
  });
  let first = somePort();
  while (!(await new Promise<boolean>((ok) => holder.once("error", () => ok(false)).listen(first + 1, "127.0.0.1", () => ok(true))))) first = somePort();
  const { port, says, tries } = await serveApp(["--plugins", dir], t.signal, first);
  assert.ok(tries > 1, "the first ports were taken");
  assert.notEqual(port, first);
  await says(/plugin folder app: 1 server, 1 page entries/);
  const at = `http://127.0.0.1:${port}/`;
  await (await fetch(`${at}ext/app/view.ts`)).text();
  const reader = (await fetch(`${at}@hmr`)).body!.getReader();
  await reader.read(); // the greeting comment
  const sent = async (text = ""): Promise<{ accepted: string[] }> => {
    const { value, done } = await reader.read();
    if (done) throw new Error("the page's stream ended");
    const all = text + new TextDecoder().decode(value);
    const m = [...all.matchAll(/data: (.*)\n\n/g)].map((x) => JSON.parse(x[1]!)).find((e) => e.accepted.length);
    return m ?? sent(all);
  };
  f.put("plan.ts", 'export const plan: string = "two";\n');
  const [event] = await Promise.all([sent(), says(/reloaded app-shop/)]);
  assert.deepEqual(event.accepted.sort(), ["/ext/app/plan.ts", "/ext/app/view.ts"]);
  const ran = readFileSync(runs, "utf8").trim().split("\n");
  assert.equal(ran[0], "one");
  assert.equal(ran.at(-1), "two");
  await reader.cancel();
});
