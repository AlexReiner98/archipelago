/**
 * A box view's state across a reload of its plugin, in a real browser
 * (spec/box.md "A view's state", plugins/box/host.ts and frame.ts): what
 * the person typed in the view that showed is in the new version as it
 * starts, and what they typed while it loaded behind reaches it as it comes
 * to the front. Nothing of it goes to the map: the test's bridge hears no
 * call.
 *
 * The box's server here is the test's own, serving the real `frame.js`.
 * Runs headless Chrome or Edge, found where they install or at `CHROME`;
 * skipped on a machine with neither.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { stripTypeScriptTypes } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { serve } from "../runtime/serve.ts";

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

/** The view: a field whose draft is the view's state, saying to the page what it shows. */
const view = (v: string) => `<!doctype html>
<textarea id="t"></textarea>
<img src="slow.png?v=${v}" alt="">
<script type="module">
  import { state } from "/@box/frame.js";
  const t = document.getElementById("t");
  const say = (what) => parent.postMessage({ channel: "test", v: ${JSON.stringify(v)}, what, text: t.value }, "*");
  t.oninput = () => void state.set({ draft: t.value });
  document.addEventListener("state:changed", (e) => {
    t.value = e.detail?.draft ?? "";
    say("changed");
  });
  addEventListener("message", async (e) => {
    if (e.source !== parent || e.data?.channel !== "test") return;
    t.value = e.data.type;
    t.dispatchEvent(new Event("input"));
    await new Promise((r) => setTimeout(r, 50));
    say("typed");
  });
  t.value = (await state.get())?.draft ?? "";
  say("started");
</script>`;

test("a box view's draft in a real browser: the new version takes it up, and what was typed while it loaded reaches it", { skip: !browser && "no Chrome or Edge here", timeout: 150000 }, async () => {
  let report: { said: string[]; front?: string | null; error?: string } | undefined;
  const calls: string[] = [];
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
      } else if (req.method === "POST") calls.push(req.url ?? "");
      res.writeHead(200).end("{}");
    });
  });
  await new Promise<void>((ok) => bridge.listen(0, "127.0.0.1", ok));
  const bridgeAt = `http://127.0.0.1:${(bridge.address() as { port: number }).port}/`;

  // The box's server: the view, the real frame.js, and a picture version 2 takes 2 s to give, which holds its load.
  const frameJs = stripTypeScriptTypes(readFileSync(join(root, "plugins/box/frame.ts"), "utf8"), { mode: "strip" });
  const pixel = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64");
  const box = createServer((req, res) => {
    const u = new URL(req.url ?? "/", "http://x");
    const v = u.searchParams.get("v") ?? "";
    const head = { "access-control-allow-origin": "*", "cache-control": "no-store" };
    if (u.pathname === "/@box/frame.js") return res.writeHead(200, { ...head, "content-type": "text/javascript; charset=utf-8" }).end(frameJs);
    if (u.pathname === "/draft/box/view.html") return res.writeHead(200, { ...head, "content-type": "text/html; charset=utf-8" }).end(req.method === "HEAD" ? undefined : view(v));
    if (u.pathname === "/draft/box/slow.png") return setTimeout(() => res.writeHead(200, { ...head, "content-type": "image/png" }).end(pixel), v === "2" ? 2000 : 0);
    res.writeHead(404, head).end();
  });
  await new Promise<void>((ok) => box.listen(0, "127.0.0.1", ok));
  const boxAt = `http://127.0.0.1:${(box.address() as { port: number }).port}/`;

  const page = await serve({ root, watch: false });
  const profile = mkdtempSync(join(tmpdir(), "box-state-"));
  const url = `${page.url}test/browser/box-state.html?bridge=${encodeURIComponent(bridgeAt)}&box=${encodeURIComponent(boxAt)}`;
  const chrome = spawn(browser!, ["--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check", "--remote-debugging-port=0", "--enable-logging=stderr", "--log-level=0", `--user-data-dir=${profile}`, url], { stdio: ["ignore", "ignore", "pipe"] });
  let log = "";
  chrome.stderr!.on("data", (c: Buffer) => (log = (log + c.toString("utf8")).slice(-20000)));
  try {
    let late: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([got, new Promise((_, no) => (late = setTimeout(() => no(new Error(`no report in time\nbrowser ${browser}, its log:\n${log}`)), 120000)))]).finally(() => clearTimeout(late));
    const { said, front, error } = report!;
    assert.equal(error, undefined, `${error}\n${said.join("\n")}`);
    // Version 2 started with what was typed in version 1, and got what was typed while it loaded once in front.
    const at = (line: string) => said.indexOf(line);
    assert.ok(at("2 started half a sentence") > at("1 typed half a sentence"), said.join("\n"));
    assert.ok(at("2 changed half a sentence, and more") > at("1 typed half a sentence, and more"), said.join("\n"));
    assert.equal(front, "2");
    // Kept in the page: nothing went to the map.
    assert.deepEqual(calls, []);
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
