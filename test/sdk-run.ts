/**
 * Runs the map command (scripts/archipelago.ts) as a person does, in a home
 * of its own, for the SDK's command tests (sdk-*.test.ts). They are separate
 * files because Node 22 holds each file, not each test, to the test timeout.
 *
 * Files run at once, each with a home of its own, so one file's port holds
 * don't keep another's servers off a port. Each file takes ports of its own
 * (`portsFrom`), and acts on a server only once that server has itself said
 * where it listens: an answer on a port could be another map's. Commands
 * run one at a time, so they leave room for the test files beside them.
 */
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after } from "node:test";
import { fileURLToPath } from "node:url";
import { alive, entryOf, type Served } from "../plugins/claude-code/registry.ts";
import { holdPort, PORTS_FROM } from "../scripts/maps.ts";
// The servers these start keep their maps encrypted (plugins/vault): off Windows, whose root key sits in the test's own home, the
// system's key store is the person's own, so they get a root key of the test's instead.
if (process.platform !== "win32") process.env.ARCHIPELAGO_ROOT_KEY ??= (await import("node:crypto")).randomBytes(32).toString("hex");

export const core = resolve(dirname(fileURLToPath(import.meta.url)), "..");
/** A folder of this test file's own, with its home in it; gone when its tests end. */
export const tmp = mkdtempSync(join(tmpdir(), "archipelago-sdk-run-"));
export const home = join(tmp, "home");
const maps: string[] = [];
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Keeps this home's servers on ports from `first` up, by holding the ones below it. */
export function portsFrom(first: number): void {
  for (let p = PORTS_FROM; p < first; p += 10) holdPort(p, process.pid, home);
}

/** Stops a map's server: the process the registry names, whoever started it. */
export async function down(map: string): Promise<void> {
  const pid = entryOf(map, home)?.pid;
  if (!pid || !alive(pid)) return;
  process.kill(pid);
  for (let i = 0; i < 100 && alive(pid); i++) await wait(50);
}
after(async () => {
  for (const map of maps) await down(map);
  // Windows lets a file go a moment after its process ends. rmSync does not try again there; this does, and still fails if a process holds on.
  await rm(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

/** A script in a process of its own; nothing of this test run, or this computer's settings, reaches it. */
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
const command = join(core, "scripts", "archipelago.ts");

/** Runs the map command to its end. */
export const run = (...args: string[]) => start([command, ...args]).done;

async function answers(map: string, args: string[], env?: NodeJS.ProcessEnv): Promise<number> {
  maps.push(map);
  const { child, out } = start(args, env);
  // The server's own line, said once its page listens; its adapter and bridge have tried by then.
  // Up to 60 s: a new map makes its Postgres database first, and on a busy Windows machine that alone can pass 15 s.
  for (let i = 0; i < 600 && child.exitCode === null && !out().includes("EADDRINUSE"); i++) {
    const at = out().match(/: map on http:\/\/127\.0\.0\.1:(\d+)\/app\//);
    if (at) return Number(at[1]);
    await wait(100);
  }
  await down(map);
  child.kill();
  return assert.fail(`map ${map} didn't come up: ${out()}`);
}

/** Starts a map's server with the map command, and gives its port once it says it listens there. */
export const up = (map: string, args: string[], env?: NodeJS.ProcessEnv): Promise<number> => answers(map, [command, ...args], env);

/** What the registry says of a map's server. */
export const served = (map: string): Served | undefined => entryOf(map, home);

export async function ask(port: number, key: string, method: string, ...args: unknown[]): Promise<any> {
  const r = await fetch(`http://127.0.0.1:${port + 2}/call`, { method: "POST", body: JSON.stringify({ key, method, args }) });
  return ((await r.json()) as { value: unknown }).value;
}
export const act = (port: number, action: string, input: object) =>
  ask(port, "action.invoke", "invoke", { action, input, authority: { of: "human", basis: "a test" }, reason: "a test" });
export const titles = async (port: number, type: string): Promise<unknown[]> =>
  (await ask(port, "graph.read", "of", type, { limit: 100 })).items.map((i: any) => i.fields.title);

/** Makes a live map with something private on it, and stops its server. */
export async function privateLive(): Promise<void> {
  const port = await answers("live", [join(core, "app", "server.ts"), "--map", "live", "--no-watch", "--no-write"]);
  assert.ok((await act(port, "items.create", { type: "work", title: "Private note" })).ok);
  await down("live");
}
