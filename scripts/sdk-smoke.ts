/**
 * The SDK package tried as a firm's member tries it, from its tarball, on
 * a computer with only Node: installed in an empty folder, its first run
 * copies the core and installs its packages for real (`npm ci
 * --ignore-scripts`, no build tools), then `new`, `check`, `test`, `status` and
 * `try` until it says `running`. CI runs it on Windows, macOS and Linux
 * (.github/workflows/sdk-package.yml), and before a publish.
 *
 *   node scripts/sdk-smoke.ts <the .tgz, or the folder it was packed in>
 *
 * Everything it makes is in a folder of its own under the system's temp
 * folder, its home included (ARCHIPELAGO_HOME): nothing of this computer's
 * own maps or settings is read or written. Ends with 1, saying which step
 * failed and what it printed.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// A tarball, or the folder `sdk-package.ts --pack` made it in, whatever the package is named.
const given = process.argv[2] ? resolve(process.argv[2]) : undefined;
const tgzs = given && existsSync(given) && statSync(given).isDirectory() ? readdirSync(given).filter((f) => f.endsWith(".tgz")).map((f) => join(given, f)) : given ? [given] : [];
const tgz = tgzs.length === 1 ? tgzs[0] : undefined;
if (!tgz || !existsSync(tgz)) {
  console.log("node scripts/sdk-smoke.ts <the package's .tgz, or the folder with just one>");
  process.exit(2);
}

const at = mkdtempSync(join(tmpdir(), "archipelago-sdk-smoke-"));
const home = join(at, "home");
const inst = join(at, "inst");
const work = join(at, "work");
for (const d of [home, inst, work]) mkdirSync(d);
const { NODE_TEST_CONTEXT: _t, INIT_CWD: _c, ARCHIPELAGO_SDK_MODULES: _m, ...rest } = process.env;
const env: NodeJS.ProcessEnv = { ...rest, ARCHIPELAGO_HOME: home, ARCHIPELAGO_MAP: "", ARCHIPELAGO_PORT: "", ARCHIPELAGO_PLUGINS: "" };
// Off Windows a map's root key is in the system's key store, the person's own: a run of this has its own.
if (process.platform !== "win32") env.ARCHIPELAGO_ROOT_KEY ??= (await import("node:crypto")).randomBytes(32).toString("hex");

const fail = (step: string, out: string): never => {
  console.log(`sdk smoke: ${step} failed\n${out}`);
  process.exit(1);
};
const step = (name: string, cmd: string, args: string[], cwd: string, expect?: RegExp): string => {
  const t = Date.now();
  const r = spawnSync(cmd, args, { cwd, env, encoding: "utf8", shell: !args.length, timeout: 600_000 });
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}${r.error ? `\n${r.error.message}` : ""}`;
  if (r.status !== 0 || (expect && !expect.test(out))) fail(name, out);
  console.log(`sdk smoke: ${name} (${Math.round((Date.now() - t) / 1000)} s)`);
  return out;
};

step("install the tarball", `npm install --no-audit --no-fund --loglevel=error "${tgz}"`, [], inst);
// Whatever the package is named: the one dependency of the folder it was installed in, and its one bin.
const name = Object.keys((JSON.parse(readFileSync(join(inst, "package.json"), "utf8")) as { dependencies: object }).dependencies)[0]!;
const manifest = JSON.parse(readFileSync(join(inst, "node_modules", name, "package.json"), "utf8")) as { bin: Record<string, string> };
const bin = join(inst, "node_modules", name, Object.values(manifest.bin)[0]!);
const sdk = (label: string, cwd: string, expect: RegExp, ...args: string[]) => step(label, process.execPath, [bin, ...args], cwd, expect);

sdk("new, with the core's first install", work, /made plugin ferns/, "new", "ferns");
const ferns = join(work, "ferns");
const core = readdirSync(join(home, "core"));
if (core.length !== 1 || !existsSync(join(home, "core", core[0]!, ".ready"))) fail("the core's copy", `in ${join(home, "core")}: ${core.join(", ")}`);
sdk("check", ferns, /its imports and types are fine/, "check");
sdk("test", ferns, /pass 4\b/, "test");
// connect's own verbs run on the same core; status reads and writes nothing, and names the command the person ran.
sdk("status", work, /default map: none \(npx \S+ use <map>\)/, "status");

// try: until its plugin says running, then stopped, with everything it started: the map's server too.
await new Promise<void>((done) => {
  const t = Date.now();
  // Its own process group off Windows, so one signal reaches the whole tree.
  const child = spawn(process.execPath, [bin, "try"], { cwd: ferns, env, stdio: ["ignore", "pipe", "pipe"], detached: process.platform !== "win32" });
  let out = "";
  let stopped = false;
  const stop = () => {
    if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(child.pid), "/t", "/f"]);
    else {
      try {
        process.kill(-child.pid!, "SIGINT");
      } catch {}
      // What a SIGINT leaves is ended after a moment.
      setTimeout(() => {
        try {
          process.kill(-child.pid!, "SIGKILL");
        } catch {}
      }, 5000).unref();
    }
    child.stdout.destroy();
    child.stderr.destroy();
  };
  const timer = setTimeout(() => {
    stop();
    fail("try (no `running` in 180 s)", out);
  }, 180_000);
  const seen = (d: Buffer) => {
    if (stopped) return;
    out += d;
    if (/^running/m.test(out) && /ferns ferns: active/.test(out)) {
      stopped = true;
      clearTimeout(timer);
      console.log(`sdk smoke: try (${Math.round((Date.now() - t) / 1000)} s)`);
      stop();
      done();
    }
  };
  child.stdout.on("data", seen);
  child.stderr.on("data", seen);
  child.on("exit", (code) => {
    if (!stopped) fail(`try (ended with ${code})`, out);
  });
});

await new Promise((r) => setTimeout(r, 6000));
try {
  rmSync(at, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
} catch {}
console.log("sdk smoke: ok");
// Nothing it started is waited for: each was stopped above.
process.exit(0);