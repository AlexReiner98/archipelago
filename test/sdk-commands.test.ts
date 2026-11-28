/**
 * The SDK's commands, run as a person runs them (scripts/archipelago.ts),
 * in a home of their own: a plugin is made, checked, tested and tried, with
 * no packages installed. A map started empty, or to try a plugin on, has
 * nothing of live's on it; a new map is still a copy of live otherwise.
 */
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { alive, currentFile, entryOf, mapDir, type Served } from "../plugins/claude-code/registry.ts";
import { readFolder } from "../runtime/folders.ts";

const core = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const tmp = mkdtempSync(join(tmpdir(), "archipelago-sdk-commands-"));
const home = join(tmp, "home");
const plants = join(tmp, "pot-plants");
const maps: string[] = [];
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Stops a map's server: the process the registry names, whoever started it. */
async function down(map: string): Promise<void> {
  const pid = entryOf(map, home)?.pid;
  if (!pid || !alive(pid)) return;
  process.kill(pid);
  for (let i = 0; i < 40 && alive(pid); i++) await wait(100);
}
after(async () => {
  for (const map of maps) await down(map);
  rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

/** A command in a process of its own; nothing of this test run, or this computer's settings, reaches it. */
function start(args: string[], more: NodeJS.ProcessEnv = {}): { child: ChildProcess; done: Promise<{ code: number | null; out: string }>; out: () => string } {
  const { NODE_TEST_CONTEXT: _test, INIT_CWD: _cwd, ...env } = process.env;
  const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", ...args], {
    cwd: core,
    env: { ...env, ARCHIPELAGO_HOME: home, ARCHIPELAGO_MAP: "", ARCHIPELAGO_PORT: "", ARCHIPELAGO_PLUGINS: "", ...more },
    windowsHide: true,
  });
  let out = "";
  child.stdout!.on("data", (d) => (out += d));
  child.stderr!.on("data", (d) => (out += d));
  return { child, done: new Promise((ok) => child.on("close", (code) => ok({ code, out }))), out: () => out };
}
const run = (...args: string[]) => start([join(core, "scripts", "archipelago.ts"), ...args]).done;

/** Starts a server and waits for its page. */
async function up(map: string, args: string[], env?: NodeJS.ProcessEnv): Promise<Served & { port: number }> {
  maps.push(map);
  const { child, out } = start(args, env);
  for (let i = 0; i < 60 && child.exitCode === null; i++) {
    const e = entryOf(map, home);
    if (e?.port) {
      try {
        if ((await fetch(`http://127.0.0.1:${e.port}/app/`, { signal: AbortSignal.timeout(1000) })).ok) return e as Served & { port: number };
      } catch {}
    }
    await wait(250);
  }
  child.kill();
  return assert.fail(`map ${map} didn't come up: ${out()}`);
}
const command = (...args: string[]) => [join(core, "scripts", "archipelago.ts"), ...args];

async function ask(port: number, key: string, method: string, ...args: unknown[]): Promise<any> {
  const r = await fetch(`http://127.0.0.1:${port + 2}/call`, { method: "POST", body: JSON.stringify({ key, method, args }) });
  return ((await r.json()) as { value: unknown }).value;
}
const act = (port: number, action: string, input: object) =>
  ask(port, "action.invoke", "invoke", { action, input, authority: { of: "human", basis: "a test" }, reason: "a test" });
const titles = async (port: number, type: string): Promise<unknown[]> => (await ask(port, "graph.read", "of", type, { limit: 100 })).items.map((i: any) => i.fields.title);

test("a new plugin passes its own check and tests, with no packages in its folder", { timeout: 60_000 }, async () => {
  const made = await run("plugins", "new", plants);
  assert.equal(made.code, 0, made.out);
  const checked = await run("plugins", "check", plants);
  assert.equal(checked.code, 0, checked.out);
  assert.match(checked.out, /its imports and types are fine/);
  const tested = await run("plugins", "test", plants);
  assert.equal(tested.code, 0, tested.out);
  assert.match(tested.out, /pass 3\b/);
  assert.ok(!existsSync(join(plants, "node_modules")));
  assert.equal(readFolder(plants).name, "pot-plants");
});

test("a check fails on a bad import or a wrong type, and a test that fails fails the command", { timeout: 60_000 }, async () => {
  const dir = join(tmp, "broken");
  await run("plugins", "new", dir);
  const extra = join(dir, "extra.ts");
  writeFileSync(extra, `import "archipelago/runtime/core.ts";\nexport {};\n`);
  const imports = await run("plugins", "check", dir);
  assert.equal(imports.code, 1, imports.out);
  assert.match(imports.out, /extra\.ts:1: /);
  writeFileSync(extra, `export const n: number = "one";\n`);
  const types = await run("plugins", "check", dir);
  assert.equal(types.code, 1, types.out);
  assert.match(types.out, /extra\.ts\(1,14\): error TS2322/);
  writeFileSync(join(dir, "test", "bad.test.ts"), `throw new Error("no good");\n`);
  assert.equal((await run("plugins", "test", dir)).code, 1);
});

test("a folder plugins new didn't make is left as it was by a check", { timeout: 60_000 }, async () => {
  const dir = join(tmp, "other");
  await run("plugins", "new", dir);
  rmSync(join(dir, ".archipelago"), { recursive: true });
  writeFileSync(join(dir, "tsconfig.json"), "{}");
  const said = await run("plugins", "check", dir);
  assert.equal(said.code, 1);
  assert.match(said.out, /the types aren't checked/);
  assert.ok(!existsSync(join(dir, ".archipelago")));
});

test("a map to try a plugin on, or started with --empty, has nothing of live's; without it, a new map is still a copy", { timeout: 120_000 }, async () => {
  // A live map with something private on it.
  const live = await up("live", [join(core, "app", "server.ts"), "--map", "live", "--no-watch", "--no-write"]);
  assert.ok((await act(live.port, "items.create", { type: "work", title: "Private note" })).ok);
  await down("live");

  const copied = await up("copied", command("serve", "--map", "copied", "--no-watch", "--no-write"));
  assert.deepEqual(await titles(copied.port, "work"), ["Private note"], "the default hasn't changed");
  await down("copied");

  const empty = await up("fresh", command("serve", "--map", "fresh", "--empty", "--no-watch", "--no-write"));
  assert.deepEqual(await titles(empty.port, "work"), []);
  await down("fresh");
  for (const [args, why] of [
    [["--map", "fresh", "--empty"], /has data already/],
    [["--map", "copied", "--empty"], /has data already/],
    [["--map", "live", "--empty"], /the map you keep/],
    [["--map", "newer", "--empty", "--from", "live"], /--from/],
  ] as const) {
    for (const verb of ["serve", "up"]) {
      const said = await run(verb, ...args);
      assert.equal(said.code, 1, said.out);
      assert.match(said.out, why);
    }
  }
  assert.ok(!existsSync(mapDir("newer", home)));

  // What this shell is set to load or listen on doesn't reach the map it is tried on.
  const tried = await up("try-pot-plants", command("plugins", "try", plants), { ARCHIPELAGO_PLUGINS: join(tmp, "broken"), ARCHIPELAGO_PORT: "1" });
  assert.deepEqual(await titles(tried.port, "work"), []);
  assert.deepEqual(tried.plugins?.loaded, [{ name: "pot-plants", dir: plants }]);
  assert.ok(!existsSync(currentFile(home)), "the switch is left alone");

  // Its action works, and one undo takes the change back.
  const watered = await act(tried.port, "pot-plants.water", { name: "Fern" });
  assert.ok(watered.ok, JSON.stringify(watered));
  assert.deepEqual(await titles(tried.port, "pot_plants_plant"), ["Fern"]);
  assert.ok((await act(tried.port, "history.undo", { change: watered.change })).ok);
  assert.deepEqual(await titles(tried.port, "pot_plants_plant"), []);

  // The page is given its view, and the same SDK module the core serves.
  const page = `http://127.0.0.1:${tried.port}`;
  assert.deepEqual(await (await fetch(`${page}/app/plugins.json`)).json(), [{ id: "pot-plants", plugin: "/ext/pot-plants/view.ts" }]);
  const view = await (await fetch(`${page}/ext/pot-plants/view.ts`)).text();
  assert.match(view, /from "\/sdk\/page\.ts/);
  assert.doesNotMatch(view, /archipelago\//);
  assert.equal((await fetch(`${page}/sdk/page.ts`)).status, 200);
  await act(tried.port, "pot-plants.water", { name: "Moss" });
  await down("try-pot-plants");

  // The same folder opens it again, with what it had; a map something else made is never opened.
  const again = await up("try-pot-plants", command("plugins", "try", plants));
  assert.deepEqual(await titles(again.port, "pot_plants_plant"), ["Moss"]);
  await down("try-pot-plants");
  const kept = await up("try-broken", command("serve", "--map", "try-broken", "--no-watch", "--no-write"));
  assert.deepEqual(await titles(kept.port, "work"), ["Private note"]);
  await down("try-broken");
  const said = await run("plugins", "try", join(tmp, "broken"));
  assert.equal(said.code, 1, said.out);
  assert.match(said.out, /plugins try didn't make/);
  assert.ok(readFileSync(join(mapDir("try-broken", home), "graph.sqlite")).length > 0);
});
