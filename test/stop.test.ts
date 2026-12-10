/**
 * Stopping a server (scripts/stop.ts): its plugins unload first, on Windows
 * too; only a request meant for it, made while it runs, stops it; and one
 * that doesn't stop when asked is stopped hard.
 */
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";
import { alive, mapDir, serverFile } from "../plugins/claude-code/registry.ts";
import { askFile, onAsked, stopServer } from "../scripts/stop.ts";
import { core, home, portsFrom, run, served, tmp, up } from "./sdk-run.ts";

portsFrom(5700);

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const dir = () => mkdtempSync(join(tmp, "stop-"));
const children: ChildProcess[] = [];
after(() => children.forEach((c) => c.kill("SIGKILL")));

/** A process that runs `code` (with `onAsked` and `data`), once it says it is ready; a signal stops it, as on any system. */
async function child(data: string, code: string): Promise<number> {
  const c = spawn(process.execPath, ["--input-type=module", "-e", `import { onAsked } from ${JSON.stringify(pathToFileURL(join(core, "scripts", "stop.ts")).href)}; const data = ${JSON.stringify(data)}; setInterval(() => {}, 1000); ${code}; console.log("ready");`], { stdio: ["ignore", "pipe", "inherit"], windowsHide: true });
  children.push(c);
  await new Promise<void>((ok, fail) => {
    c.stdout!.once("data", () => ok());
    c.once("exit", () => fail(new Error("the child ended before it was ready")));
  });
  return c.pid!;
}
/** Short, so a test waits little; asked whatever the system. */
const quick = { ask: true, limits: { take: 1_000, exit: 1_000, kill: 5_000 } };
/** A process ended without its own say: a hard stop on Windows, a signal elsewhere. */
const ended = process.platform === "win32" ? "hard" : "signalled";

test("map down unloads the server's plugins first, with a page open on it", async () => {
  // A plugin folder whose one effect is a file: there while it is loaded, gone once its undo has run.
  const folder = join(tmp, "undoes");
  const effect = join(tmp, "effect.txt");
  mkdirSync(folder);
  writeFileSync(join(folder, "archipelago.json"), JSON.stringify({ name: "undoes", server: [{ id: "undoes", plugin: "index.ts" }] }));
  writeFileSync(
    join(folder, "index.ts"),
    `import { rmSync, writeFileSync } from "node:fs";
export default { id: "undoes", inject: [], apply(ctx) {
  ctx.effect(() => { writeFileSync(${JSON.stringify(effect)}, "on"); return () => rmSync(${JSON.stringify(effect)}); });
} };
`,
  );
  const port = await up("undone", ["serve", "--map", "undone", "--empty", "--no-watch", "--no-write"], { ARCHIPELAGO_PLUGINS: folder });
  const pid = served("undone")!.pid;
  assert.ok(existsSync(effect), "the plugin's effect is on");
  // What a page keeps open: the stream of changed modules, and the bridge's.
  const open = await Promise.all([`http://127.0.0.1:${port}/@hmr`, `http://127.0.0.1:${port + 2}/events`].map((url) => fetch(url)));
  const read = open.map((r) => r.text().catch(() => ""));
  // A browser also connects ahead of need, and asks nothing on it.
  const idle = connect(port, "127.0.0.1");
  idle.on("error", () => undefined);
  await once(idle, "connect");

  const said = await run("down", "undone");
  assert.equal(said.code, 0, said.out);
  if (process.platform === "win32") assert.match(said.out, /map undone down \(pid \d+\): its plugins unloaded first/);
  assert.ok(!alive(pid));
  assert.ok(!existsSync(effect), "its undo ran");
  assert.ok(!existsSync(serverFile("undone", home)), "its entry is gone");
  assert.ok(!existsSync(askFile(mapDir("undone", home))), "no request is left behind");
  await Promise.all(read);
  idle.destroy();
});

test("a server asked to stop takes the request, unloads and exits by itself", async () => {
  const data = dir();
  const done = join(data, "undone");
  const pid = await child(data, `const { writeFileSync } = await import("node:fs"); onAsked(data, () => { writeFileSync(${JSON.stringify(done)}, ""); process.exit(0); }, 20)`);
  assert.equal(await stopServer(pid, data, quick), "asked");
  assert.ok(existsSync(done), "it ran its stop");
  assert.ok(!existsSync(askFile(data)));
});

test("one that doesn't look for a request, as an older commit's, is stopped hard", async () => {
  const data = dir();
  const pid = await child(data, "");
  assert.equal(await stopServer(pid, data, quick), ended);
  assert.ok(!alive(pid));
  assert.ok(!existsSync(askFile(data)), "the request goes with it");
});

test("one that takes the request but doesn't exit in time is stopped hard", async () => {
  const data = dir();
  const pid = await child(data, "onAsked(data, () => {}, 20)");
  const from = Date.now();
  assert.equal(await stopServer(pid, data, quick), ended);
  assert.ok(Date.now() - from >= quick.limits.exit, "it was given its time");
  assert.ok(!alive(pid));
});

test("one that can't be asked, its data folder gone, is stopped hard", async () => {
  const data = join(dir(), "gone");
  const pid = await child(data, "onAsked(data, () => process.exit(0), 20)");
  assert.equal(await stopServer(pid, data, quick), ended);
});

test("a request for another process, from before this one began, or that isn't one, stops nothing", async () => {
  const data = dir();
  let stops = 0;
  const end = onAsked(data, () => stops++, 10);
  try {
    for (const asked of [{ pid: process.pid + 1, at: Date.now() }, { pid: process.pid, at: performance.timeOrigin - 1000 }, { pid: process.pid }, null]) {
      writeFileSync(askFile(data), JSON.stringify(asked));
      await wait(60);
      assert.equal(stops, 0, JSON.stringify(asked));
    }
    writeFileSync(askFile(data), '{ "pid": ');
    await wait(60);
    assert.equal(stops, 0, "half written");
    writeFileSync(askFile(data), JSON.stringify({ pid: process.pid, at: Date.now() }));
    for (let i = 0; i < 100 && !stops; i++) await wait(20);
    await wait(60);
    assert.equal(stops, 1, "its own request stops it, once");
    assert.ok(!existsSync(askFile(data)), "and is taken away");
  } finally {
    end();
  }
});
