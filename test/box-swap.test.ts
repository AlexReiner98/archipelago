/**
 * A box updated on an open page, in a real browser (plugins/box/host.ts):
 * the new version loads behind the one that shows, which stays visible
 * until it has loaded, with the loading line meanwhile; then they swap in
 * one step. A version that isn't there leaves the one before, and says so.
 * The page is never without a visible frame once the first has loaded.
 *
 * The box's server here is the test's own: version 2 takes it 1.5 s to
 * answer, as a box's server busy installing might; version 3 isn't there.
 * Runs headless Chrome or Edge, found where they install or at `CHROME`;
 * skipped on a machine with neither.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { serve } from "../runtime/serve.ts";
import { LOAD_MS, loaded, loading, retry, showing, want, type Frames } from "../plugins/box/host.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const browser = [
  process.env.CHROME,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
].find((p) => p && existsSync(p));

test("the swap: a new version loads behind the one that shows, and comes to the front only once it has loaded", () => {
  let s: Frames = want({ front: "a" }, "v1");
  assert.equal(showing(s), "v1");
  assert.equal(s.shown, undefined, "the first is hidden until it has loaded");
  s = loaded(s, "v1", true);
  assert.equal(s.shown, true);

  s = want(s, "v2");
  assert.equal(showing(s), "v1", "the old one stays in front");
  assert.equal(loading(s), "v2");
  assert.equal(want(s, "v2"), s, "asked again, nothing changes");
  s = loaded(s, "v2", true);
  assert.deepEqual(s, { front: "b", b: "v2", shown: true }, "one step: the new one in front, the old one gone");

  // Asked for what shows while another loads: the one loading goes.
  s = want(s, "v3");
  assert.deepEqual(want(s, "v2"), { front: "b", b: "v2", shown: true });
});

test("the swap: a version that doesn't load leaves the one before, says so, and is tried again only when asked", () => {
  let s: Frames = loaded(want({ front: "a" }, "v1"), "v1", true);
  s = want(s, "v2");
  s = loaded(s, "v2", false);
  assert.deepEqual(s, { front: "a", a: "v1", shown: true, failed: "v2" });
  assert.equal(want(s, "v2"), s, "not tried again on its own");
  s = retry(s);
  assert.equal(loading(s), "v2");
  assert.equal(showing(s), "v1");
  assert.equal(s.failed, undefined);
  // A later version is tried, and the note goes once it loads.
  s = want(loaded(s, "v2", false), "v3");
  assert.equal(loading(s), "v3");
  s = loaded(s, "v3", true);
  assert.deepEqual(s, { front: "b", b: "v3", shown: true });
  // A load that ends after it was replaced changes nothing.
  assert.equal(loaded(s, "v2", true), s);

  // The first one not there: it shows (nothing to keep), and says so; tried again, in a new frame.
  let first = loaded(want({ front: "a" }, "v1"), "v1", false);
  assert.deepEqual(first, { front: "a", a: "v1", shown: true, failed: "v1" });
  first = retry(first);
  assert.deepEqual(first, { front: "b", b: "v1" });
  assert.ok(LOAD_MS >= 10000);
});

test("a box updated twice in a real browser: the one before shows until the new one has loaded, and a version that isn't there leaves it", { skip: !browser && "no Chrome or Edge here", timeout: 150000 }, async () => {
  let report: { seen: string[]; frames: number; error?: string } | undefined;
  let heard: () => void = () => {};
  const got = new Promise<void>((ok) => (heard = ok));
  const bridge = createServer((req, res) => {
    res.setHeader("access-control-allow-origin", "*");
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      if (req.url === "/report") {
        report = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        heard();
      }
      res.writeHead(200).end("{}");
    });
  });
  await new Promise<void>((ok) => bridge.listen(0, "127.0.0.1", ok));
  const bridgeAt = `http://127.0.0.1:${(bridge.address() as { port: number }).port}/`;

  // The box's server: each version a page that says which it is; version 2 slow, version 3 not there.
  const box = createServer((req, res) => {
    const u = new URL(req.url ?? "/", "http://x");
    const v = u.searchParams.get("v");
    const head = { "access-control-allow-origin": "*", "cache-control": "no-store", "content-type": "text/html; charset=utf-8" };
    if (u.pathname !== "/swap/box/view.html" || v === "3") return res.writeHead(404, head).end();
    setTimeout(() => res.writeHead(200, head).end(`<!doctype html><p>Version ${v}</p>`), v === "2" ? 1500 : 0);
  });
  await new Promise<void>((ok) => box.listen(0, "127.0.0.1", ok));
  const boxAt = `http://127.0.0.1:${(box.address() as { port: number }).port}/`;

  const page = await serve({ root, watch: false });
  const profile = mkdtempSync(join(tmpdir(), "box-swap-"));
  const url = `${page.url}test/browser/box-swap.html?bridge=${encodeURIComponent(bridgeAt)}&box=${encodeURIComponent(boxAt)}`;
  const chrome = spawn(browser!, ["--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check", "--remote-debugging-port=0", "--enable-logging=stderr", "--log-level=0", `--user-data-dir=${profile}`, url], { stdio: ["ignore", "ignore", "pipe"] });
  let log = "";
  chrome.stderr!.on("data", (c: Buffer) => (log = (log + c.toString("utf8")).slice(-20000)));
  try {
    let late: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([got, new Promise((_, no) => (late = setTimeout(() => no(new Error(`no report in time\nbrowser ${browser}, its log:\n${log}`)), 120000)))]).finally(() => clearTimeout(late));
    const { seen, frames, error } = report!;
    assert.equal(error, undefined, `${error}\n${seen.join("\n")}`);
    const at = (prefix: string) => seen.findIndex((s) => s.startsWith(prefix));
    // Hidden until the first has loaded, then shown; frames take no scheme of their own, so they stay see-through.
    assert.ok(at("front 1 | behind - | hidden") <= at("front 1 | behind - | shown"));
    assert.ok(seen.every((s) => s.endsWith("| light") || s.startsWith("front - ")), seen.join("\n"));
    const first = at("front 1 | behind - | shown");
    const after = seen.slice(first);
    // From then on, a frame is always visible in front: never a blank.
    for (const s of after) assert.match(s, /\| shown \|/, `a frame not shown:\n${seen.join("\n")}`);
    // Version 2 loads behind version 1, which stays, with the line; then it is in front, alone.
    assert.ok(after.includes("front 1 | behind 2 | shown | loading |  | light"), seen.join("\n"));
    const two = after.indexOf("front 2 | behind - | shown |  |  | light");
    assert.ok(two > after.indexOf("front 1 | behind 2 | shown | loading |  | light"), seen.join("\n"));
    // Version 3 isn't there: 2 stays in front, with the note.
    assert.equal(after.at(-1), "front 2 | behind - | shown |  | note | light", seen.join("\n"));
    assert.ok(frames > 30, "it watched the page draw, frame by frame");
  } finally {
    chrome.kill();
    await new Promise((r) => chrome.once("exit", r).once("error", r));
    await page.close();
    await new Promise<void>((ok) => bridge.close(() => ok()));
    await new Promise<void>((ok) => box.close(() => ok()));
    try {
      rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // A browser that still holds a file of its profile: the system's temp folder clears it.
    }
  }
});
