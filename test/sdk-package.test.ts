/**
 * The SDK package (scripts/sdk-package.ts, sdk/package): built from this
 * checkout, then run as a member runs it, from an empty folder with no
 * clone: `new`, `check`, `test`. Its core is copied into a home of the
 * test's own; this checkout's node_modules stands in for its install.
 *
 * The package is the files Git tracks, so it is built only in a clone: where
 * this tree is a copy with no Git (a container build that copies the tree
 * in), those tests are skipped, and the rest still run.
 */
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildPackage, coreFiles, CORE, PACKAGE_NAME, REPOSITORY } from "../scripts/sdk-package.ts";
import { coreDir, READY } from "../sdk/package/core.mjs";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const tmp = mkdtempSync(join(tmpdir(), "archipelago-sdk-package-"));
const home = join(tmp, "home");
const pkg = join(tmp, "pkg");
const VERSION = "0.1.0-test.1";
/** Whether this tree is a Git checkout: the package is built from what Git tracks. */
const clone = spawnSync("git", ["rev-parse", "--is-inside-work-tree"], { cwd: repo, encoding: "utf8" }).stdout?.trim() === "true";
const noClone = !clone && "not a Git checkout: the package is built from what Git tracks";
const files = clone ? buildPackage(pkg, VERSION, repo) : [];

after(async () => {
  // The core's node_modules is a link to this checkout's: taken away first, so nothing deletes through it.
  const modules = join(coreDir(VERSION, home), "node_modules");
  if (lstatSync(modules, { throwIfNoEntry: false })) unlinkSync(modules);
  await rm(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

/** The package's bin, in a folder, with nothing of this test run or this computer's settings. */
function sdk(cwd: string, ...args: string[]): Promise<{ code: number | null; out: string }> {
  return sdkWith({}, cwd, ...args);
}
function sdkWith(more: NodeJS.ProcessEnv, cwd: string, ...args: string[]): Promise<{ code: number | null; out: string }> {
  const { NODE_TEST_CONTEXT: _test, INIT_CWD: _cwd, ARCHIPELAGO_CMD: _cmd, ...env } = process.env;
  const child = spawn(process.execPath, [join(pkg, "bin", "archipelago-sdk.mjs"), ...args], {
    cwd,
    env: { ...env, ARCHIPELAGO_HOME: home, ARCHIPELAGO_SDK_MODULES: join(repo, "node_modules"), ARCHIPELAGO_MAP: "", ARCHIPELAGO_PORT: "", ARCHIPELAGO_PLUGINS: "", ...more },
    windowsHide: true,
  });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (out += d));
  return new Promise((ok) => child.on("close", (code) => ok({ code, out })));
}

test("the package holds the bin and the core Git tracks, and nothing else: no tests, no guide but the UI one, no map data", { skip: noClone }, () => {
  const manifest = JSON.parse(readFileSync(join(pkg, "package.json"), "utf8"));
  assert.equal(manifest.name, PACKAGE_NAME);
  assert.equal(manifest.version, VERSION);
  assert.deepEqual(manifest.bin, { [PACKAGE_NAME]: "bin/archipelago-sdk.mjs" });
  // npm refuses a publish with provenance unless this names the repository the workflow runs in.
  assert.deepEqual(manifest.repository, { type: "git", url: REPOSITORY });
  const top = new Set(files.map((f) => f.split("/")[0]));
  assert.deepEqual([...top].sort(), ["LICENSE", "README.md", "bin", "core", "package.json"]);
  const inCore = files.filter((f) => f.startsWith("core/")).map((f) => f.slice(5));
  assert.ok(!inCore.some((f) => /^(test|guide|\.data|\.claude|\.github)\//.test(f) && f !== "guide/ui.md"));
  // The UI guide goes in: a plugin folder's AGENTS.md points its agent to it.
  assert.ok(inCore.includes("guide/ui.md"));
  // Every core file Git tracks, and nothing else, under its own name or the one npm keeps.
  const renamed = JSON.parse(readFileSync(join(pkg, "core", "renamed.json"), "utf8")) as [string, string][];
  const back = new Map(renamed);
  assert.deepEqual(inCore.filter((f) => f !== "renamed.json").map((f) => back.get(f) ?? f).sort(), coreFiles(repo));
  assert.ok(coreFiles(repo).every((f) => CORE.some((c) => f === c || f.startsWith(`${c}/`))));
  assert.ok(renamed.some(([kept, real]) => kept === "_package-lock.json" && real === "package-lock.json"));
  assert.ok(renamed.some(([kept, real]) => kept === "sdk/template-shared/_gitignore" && real === "sdk/template-shared/.gitignore"));
  assert.ok(!inCore.some((f) => /(^|\/)(\.gitignore|\.npmrc|package-lock\.json)$/.test(f)));
});

test("a version is refused unless it is one, and a folder with something in it isn't built over", { skip: noClone }, () => {
  assert.throws(() => buildPackage(join(tmp, "other"), "latest", repo), /isn't a version/);
  assert.throws(() => buildPackage(pkg, VERSION, repo), /has something in it/);
});

test("from an empty folder, with no clone: new makes a shared plugin pinned to this version, and it passes check and test", { skip: noClone }, async () => {
  const work = join(tmp, "work");
  mkdirSync(work);
  const made = await sdk(work, "new", "ferns");
  assert.equal(made.code, 0, made.out);
  assert.match(made.out, /copying the core 0\.1\.0-test\.1/);
  assert.match(made.out, /next, in .*ferns: npm run try/);

  const core = coreDir(VERSION, home);
  assert.ok(existsSync(join(core, READY)));
  assert.ok(existsSync(join(core, "package-lock.json")) && existsSync(join(core, "sdk", "template-shared", ".gitignore")));
  assert.ok(!existsSync(join(core, "renamed.json")));

  const ferns = join(work, "ferns");
  const scripts = JSON.parse(readFileSync(join(ferns, "package.json"), "utf8")).scripts;
  assert.deepEqual(scripts, {
    try: `npx -y ${PACKAGE_NAME}@${VERSION} try . --shared`,
    check: `npx -y ${PACKAGE_NAME}@${VERSION} check .`,
    test: `npx -y ${PACKAGE_NAME}@${VERSION} test .`,
  });
  assert.ok(existsSync(join(ferns, "box", "plants.html")) && existsSync(join(ferns, ".gitignore")));
  // Its type check finds the core where this version keeps it.
  const local = readFileSync(join(ferns, ".archipelago", "tsconfig.json"), "utf8");
  assert.ok(local.includes(core.replaceAll("\\", "/")));

  const checked = await sdk(ferns, "check");
  assert.equal(checked.code, 0, checked.out);
  assert.match(checked.out, /its imports and types are fine/);
  assert.doesNotMatch(checked.out, /copying the core/);
  const tested = await sdk(ferns, "plugins", "test", ".");
  if (tested.code !== 0) {
    // The test runner says only that the file failed: its own output says why.
    const again = spawnSync(process.execPath, ["--import", pathToFileURL(join(core, "sdk", "resolve.ts")).href, join(ferns, "test", "plugin.test.ts")], { cwd: ferns, encoding: "utf8" });
    assert.fail(`${tested.out}\n--- the file alone (exit ${again.status}):\n${again.stdout}${again.stderr}`);
  }
  assert.match(tested.out, /pass 4\b/);
});

test("it says what it takes, and new wants a folder", { skip: noClone }, async () => {
  const usage = await sdk(tmp, "build");
  assert.equal(usage.code, 1);
  assert.match(usage.out, /new <dir> \| try \[dir\] \[--firm <address>\]/);
  assert.match(usage.out, /connect \[--host url\]/);
  const noDir = await sdk(tmp, "new");
  assert.equal(noDir.code, 1);
  assert.match(noDir.out, /say where/);
  const version = await sdk(tmp, "--version");
  assert.equal(version.out.trim(), VERSION);
});

test("from an empty folder, with no clone: connect links the computer by code, and each AI tool runs the relay in this version's core copy", { skip: noClone }, async () => {
  // A host that approves the first poll, as a person approving in the browser would.
  let polls = 0;
  const host = createServer((req, res) => {
    const json = (status: number, j: object) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(j));
    const origin = `http://127.0.0.1:${(host.address() as AddressInfo).port}`;
    if (req.method === "POST" && req.url === "/link/start") return json(200, { device_code: "dc-1", user_code: "BCDF-GHJK", verification_uri: `${origin}/link`, verification_uri_complete: `${origin}/link?code=BCDF-GHJK`, interval: 0, expires_in: 60 });
    if (req.method === "POST" && req.url === "/link/token") return polls++ ? json(400, { error: "expired_token" }) : json(200, { token: "t-test", account: { name: "pat@example.org" }, maps: [{ name: "pat-s-map", title: "pat's map", mcp: `${origin}/mcp/pat-s-map` }] });
    if (req.method === "POST" && req.url === "/mcp/pat-s-map") {
      if (req.headers.authorization !== "Bearer t-test") return json(401, { error: "invalid_token" });
      let body = "";
      req.on("data", (d) => (body += d));
      req.on("end", () => json(200, { jsonrpc: "2.0", id: JSON.parse(body).id, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "pat-s-map", version: "0" } } }));
      return;
    }
    json(404, { error: "not_found" });
  });
  await new Promise<void>((ok) => host.listen(0, "127.0.0.1", ok));
  const origin = `http://127.0.0.1:${(host.address() as AddressInfo).port}`;
  // A person's home with Cursor in it, and a claude command that isn't there: nothing of this computer's own tools is touched.
  const user = join(tmp, "user");
  mkdirSync(join(user, ".cursor"), { recursive: true });
  const bin = join(tmp, "nobin");
  mkdirSync(bin);
  writeFileSync(join(bin, "claude.cmd"), "@echo claude is not recognized 1>&2\r\n@exit /b 1\r\n");
  writeFileSync(join(bin, "claude"), "#!/bin/sh\necho 'claude: not found' >&2\nexit 127\n", { mode: 0o755 });
  const env = { HOME: user, USERPROFILE: user, PATH: [bin, dirname(process.execPath), ...(process.platform === "win32" ? [join(process.env.SystemRoot ?? "C:\\Windows", "System32")] : ["/usr/bin", "/bin"])].join(delimiter) };
  const work = join(tmp, "elsewhere");
  mkdirSync(work, { recursive: true });
  try {
    const linked = await sdkWith(env, work, "connect", "--host", origin, "--no-open");
    assert.equal(linked.code, 0, linked.out);
    assert.match(linked.out, /enter BCDF-GHJK/);
    assert.match(linked.out, /linked to pat@example\.org/);
    assert.match(linked.out, /Cursor: connected/);
    assert.match(linked.out, /default map: pat-s-map/);
    // Its lines name the command the person ran.
    assert.match(linked.out, new RegExp(`npx ${PACKAGE_NAME} status shows`));
    assert.doesNotMatch(linked.out, /[^-]archipelago (status|disconnect|use)/);
    const entry = JSON.parse(readFileSync(join(user, ".cursor", "mcp.json"), "utf8")).mcpServers.archipelago;
    const relay = join(coreDir(VERSION, home), "relay", "relay.ts");
    assert.deepEqual(entry, { command: process.execPath, args: ["--disable-warning=ExperimentalWarning", relay] });

    // The relay that entry runs answers an AI tool, from any folder, from the account's map.
    const child = spawn(entry.command, entry.args, { cwd: work, env: { ...process.env, ARCHIPELAGO_HOME: home }, windowsHide: true });
    let said = "";
    child.stdout.on("data", (d) => (said += d));
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } } })}\n`);
    const deadline = Date.now() + 20_000;
    while (!said.includes('"id":1') && Date.now() < deadline) await new Promise((ok) => setTimeout(ok, 50));
    child.kill();
    assert.match(said, /"id":1/);
    // It reached the account's map on the host, with this computer's token.
    assert.match(said, /"serverInfo":\{"name":"pat-s-map"/);

    const status = await sdkWith(env, work, "status");
    assert.equal(status.code, 0, status.out);
    assert.ok(status.out.includes(`account pat@example.org on ${origin}: pat-s-map`), status.out);
    const out = await sdkWith(env, work, "disconnect", "--forget");
    assert.equal(out.code, 0, out.out);
    assert.match(out.out, /Cursor: disconnected/);
    assert.equal(JSON.parse(readFileSync(join(user, ".cursor", "mcp.json"), "utf8")).mcpServers.archipelago, undefined);
  } finally {
    host.close();
  }
});

test("CI tries the package on every system a member may have, and only a tag on main publishes it, in the npm environment", () => {
  // A checkout on Windows may end its lines with CRLF.
  const smoke = readFileSync(join(repo, ".github", "workflows", "sdk-package.yml"), "utf8").replaceAll("\r\n", "\n");
  // macOS on main only: its runners can wait in GitHub's queue for many minutes.
  assert.match(smoke, /os: \$\{\{ github\.event_name == 'push' && fromJSON\('\["ubuntu", "macos", "windows"\]'\) \|\| fromJSON\('\["ubuntu", "windows"\]'\) \}\}/);
  assert.match(smoke, /node scripts\/sdk-package\.ts .* --pack/);
  assert.match(smoke, /node scripts\/sdk-smoke\.ts /);
  const publish = readFileSync(join(repo, ".github", "workflows", "sdk-publish.yml"), "utf8").replaceAll("\r\n", "\n");
  assert.match(publish, /on:\n  push:\n    tags: \["sdk-v\*"\]\n\n/);
  assert.match(publish, /environment: npm/);
  assert.match(publish, /merge-base --is-ancestor "\$GITHUB_SHA" origin\/main/);
  // The smoke runs before the publish, and the version is the tag's, never an expression in the script.
  assert.ok(publish.indexOf("sdk-smoke.ts") < publish.indexOf("npm publish"));
  assert.doesNotMatch(publish, /run: .*\$\{\{/);
  for (const script of ["scripts/sdk-package.ts", "scripts/sdk-smoke.ts"]) assert.ok(existsSync(join(repo, script)), script);
});
