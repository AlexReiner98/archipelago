/**
 * The parts (sdk/ui.ts, as a box draws them with sdk/box-ui.ts) at the
 * widths a view is read at (guide/ui.md, "The check"): 300 px (a dock pane
 * beside a model), 400 and 560 px, and 1600 px. Narrow, every title and
 * line of a row wraps rather than cuts, a row's status and what is on its
 * right move under its text when there is no room, and nothing runs off
 * the side; wide, a row is the one line it always was.
 *
 * Runs headless Chrome or Edge, found where they install or at `CHROME`;
 * skipped on a machine with neither. With `UI_WIDTHS_SHOTS` set to a
 * folder, it saves a screenshot of each width there, for the check by eye.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { stripTypeScriptTypes } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { boxSheet } from "../plugins/box/server.ts";
import { css, FACES } from "../plugins/style/tokens.ts";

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

/** A view as a plugin draws one: long titles, a figure and a button on the right, an open row holding a list, and the rest of the parts. */
const VIEW = `
import { page, head, status, button, list, row, notice, progress, foot, toast, field, el } from "/ui.js";
const long = "Dimensions show their units on every sheet of the set, as the office standard asks";
const rows = (n) => [
  row({ status: status("bad", "Fails"), title: "Rooms have a name and a number on every level", detail: "3 need you · 12 decided", answer: "15 elements", wide: false, onToggle() {}, open: true,
    body: el("div", {},
      el("div", { class: "ui-actions" }, button("Show in model", () => {}, { primary: true }), button("Select all 15", () => {})),
      el("p", { class: "ui-why" }, "Answer each group: set its Number for the fix, or leave it as is with a reason."),
      list(
        row({ status: status("todo", "Needs you"), title: "Number is empty on Level 2 and Level 3 rooms", aside: "8 rooms", onToggle() {} }),
        row({ status: status("done", "Decided"), title: "Left as is: storage rooms are numbered by the landlord", detail: "Left as is · numbered elsewhere", aside: "4 rooms", onToggle() {} }),
      )) }),
  row({ status: status("bad", "Fails"), title: long, detail: "Overall dimensions, gridline dimensions, and the dimensions of every door opening", answer: "212 elements", wide: false, onToggle() {} }),
  row({ status: status("todo", "Needs you"), title: "Wall types match the schedule", aside: button("Open the schedule", () => {}, { link: true }), onToggle() {} }),
  row({ status: status("done", "Passes"), title: "a-very-long-identifier-with-no-spaces-in-it-at-all-0123456789abcdef", aside: el("b", {}, "$1,234.56"), onToggle() {} }),
  ...Array.from({ length: n }, (_, i) => row({ status: status("check", "To look over"), title: \`Check \${i + 1} · \${long}\`, aside: "1 element" })),
];
document.body.append(page(
  head("Findings", el("span", {}, el("b", {}, "3 of 9 checks"), " fail on Example tower, against the office standard.")),
  notice("The model changed since this check: check again to see it as it is."),
  el("div", { class: "ui-filter", role: "radiogroup" }, ...["All", "Needs you", "Fails", "Passes", "Decided"].map((w, i) => el("button", { role: "radio", "aria-checked": String(i === 0) }, w, el("span", { class: "ui-count" }, String(i + 3))))),
  progress(6, 9, el("span", {}, el("b", {}, "6 of 9"), " checks decided, 3 still need you")),
  list(...rows(3)),
  field("Reason for leaving it as is", (id) => el("input", { id, value: "Numbered by the landlord, not by us" }), "Saved with the decision, for whoever checks next."),
  el("span", { class: "ui-choice", role: "radiogroup" }, ...["Set it", "Leave as is", "Ask the architect"].map((w, i) => el("button", { role: "radio", "aria-checked": String(i === 0) }, w))),
  foot("3 checks still need you before this can be published to the map.", false, button("Publish", () => {}, { primary: true })),
  toast("Left 4 rooms as they are.", { onClose() {} }, button("Undo", () => {}, { link: true })),
));
document.body.dataset.drawn = "1";
`;

/** The page: the box's sheet with the tokens and typeface, the parts, the view. */
function site() {
  const fonts = fileURLToPath(new URL("../plugins/style/fonts/", import.meta.url));
  const files: Record<string, [string, string | Buffer]> = {
    "/": ["text/html; charset=utf-8", `<!doctype html><html lang="en"><meta charset="utf-8"><link rel="stylesheet" href="/ui.css"><style>html,body{height:100%}</style><body><script type="module" src="/view.js"></script></body></html>`],
    "/ui.css": ["text/css", css() + "\n" + boxSheet()],
    "/ui.js": ["text/javascript", stripTypeScriptTypes(readFileSync(join(root, "sdk/box-ui.ts"), "utf8"), { mode: "strip" })],
    "/view.js": ["text/javascript", VIEW],
  };
  for (const f of FACES) files[`/@box/fonts/${f.file}`] = ["font/woff2", readFileSync(join(fonts, f.file))];
  return createServer((req, res) => {
    const file = files[new URL(req.url ?? "/", "http://x").pathname];
    if (!file) return res.writeHead(404).end();
    res.writeHead(200, { "content-type": file[0] }).end(file[1]);
  });
}

/** The browser's DevTools protocol at its browser target; `send` with a session speaks to a page. */
async function devtools(profile: string) {
  const file = join(profile, "DevToolsActivePort");
  for (let i = 0; i < 600 && !existsSync(file); i++) await new Promise((r) => setTimeout(r, 100));
  // Read once the browser has written it: on Windows it is locked while being written.
  let said = "";
  for (let i = 0; i < 50 && !said.includes("\n"); i++) {
    try {
      said = readFileSync(file, "utf8");
    } catch {
      // Still being written.
    }
    if (!said.includes("\n")) await new Promise((r) => setTimeout(r, 100));
  }
  const [port, path] = said.split(/\r?\n/);
  const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`);
  await new Promise((ok, no) => ((ws.onopen = ok), (ws.onerror = no)));
  let n = 0;
  const waiting = new Map<number, (m: { result?: unknown; error?: unknown }) => void>();
  ws.onmessage = (e) => {
    const m = JSON.parse(String(e.data));
    if (typeof m.id === "number") waiting.get(m.id)?.(m);
  };
  return {
    send: <T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}, sessionId?: string) =>
      new Promise<T>((ok, no) => {
        const id = ++n;
        waiting.set(id, (m) => (m.error ? no(new Error(`${method}: ${JSON.stringify(m.error)}`)) : ok(m.result as T)));
        ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
      }),
    close: () => ws.close(),
  };
}

/** What the page measures at a width: what runs off the side, what is cut, and where a row's parts sit. */
const MEASURE = `(async () => {
  await document.fonts.ready;
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const vw = document.documentElement.clientWidth;
  const scrollers = ".ui-tabs, .ui-filter, .ui-choice";
  const name = (e) => e.className && typeof e.className === "string" ? "." + e.className.split(" ").join(".") : e.tagName.toLowerCase();
  const wide = [...document.querySelectorAll(".ui-page *")]
    .filter((e) => !e.closest(scrollers) || e.matches(scrollers))
    .filter((e) => { const r = e.getBoundingClientRect(); return r.width && (r.left < -0.5 || r.right > vw + 0.5); })
    .map((e) => name(e) + " " + JSON.stringify((e.textContent || "").slice(0, 30)));
  const cut = [...document.querySelectorAll(".ui-row-title, .ui-row-detail, .ui-row-said, .ui-head h2, .ui-lead, .ui-notice > span, .ui-foot > span, .ui-toast > span")]
    .filter((e) => e.getClientRects().length && e.scrollWidth > e.clientWidth + 1)
    .map((e) => name(e) + " " + JSON.stringify(e.textContent.slice(0, 30)));
  const rows = [...document.querySelectorAll(".ui-row-head")].map((h) => {
    const [text, , st, aside] = h.children;
    const box = (e) => e.getBoundingClientRect();
    return { title: h.querySelector(".ui-row-title").textContent.slice(0, 30), under: box(st).top >= box(text).bottom - 0.5 && (!aside.childNodes.length || box(aside).top >= box(text).bottom - 0.5), oneLine: getComputedStyle(h.querySelector(".ui-row-title")).whiteSpace === "nowrap" };
  });
  return { vw, sideways: document.documentElement.scrollWidth > vw, wide, cut, rows };
})()`;

test("ui: the parts read at 300, 400 and 560 px, wrapping rather than cutting, and are unchanged wide", { skip: !browser && "no Chrome or Edge here", timeout: 120000 }, async () => {
  const server = site();
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
  const profile = mkdtempSync(join(tmpdir(), "ui-widths-"));
  const chrome = spawn(browser!, ["--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check", "--remote-debugging-port=0", "--hide-scrollbars", `--user-data-dir=${profile}`, "about:blank"], { stdio: "ignore" });
  const shots = process.env.UI_WIDTHS_SHOTS;
  let cdp: Awaited<ReturnType<typeof devtools>> | undefined;
  try {
    cdp = await devtools(profile);
    const { targetId } = await cdp.send<{ targetId: string }>("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await cdp.send<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true });
    const at = (method: string, params: Record<string, unknown> = {}) => cdp!.send<Record<string, unknown>>(method, params, sessionId);
    const measure = async () => ((await at("Runtime.evaluate", { expression: MEASURE, awaitPromise: true, returnByValue: true })).result as { value: Measured }).value;
    type Measured = { vw: number; sideways: boolean; wide: string[]; cut: string[]; rows: { title: string; under: boolean; oneLine: boolean }[] };

    for (const width of [300, 400, 560, ...(process.env.UI_WIDTHS_ALSO ?? "").split(",").filter(Boolean).map(Number), 1600]) {
      await at("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: false });
      await at("Page.navigate", { url });
      for (let i = 0; i < 200; i++) {
        const drawn = (await at("Runtime.evaluate", { expression: "document.body?.dataset.drawn === '1'", returnByValue: true })).result as { value: boolean };
        if (drawn.value) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      const m = await measure();
      assert.equal(m.vw, width);
      assert.equal(m.sideways, false, `${width} px: the page scrolls sideways`);
      assert.deepEqual(m.wide, [], `${width} px: runs off the side`);
      if (width <= 560) assert.deepEqual(m.cut, [], `${width} px: cut, not wrapped`);
      assert.ok(m.rows.length >= 7);
      if (width <= 400) for (const r of m.rows) assert.ok(r.under, `${width} px: "${r.title}" keeps its status beside its text`);
      if (width === 1600) for (const r of m.rows) assert.ok(r.oneLine && !r.under, `1600 px: "${r.title}" is no longer one line`);
      if (shots) {
        mkdirSync(shots, { recursive: true });
        const { data } = (await at("Page.captureScreenshot", { format: "png", captureBeyondViewport: false })) as { data: string };
        writeFileSync(join(shots, `parts-${width}.png`), Buffer.from(data, "base64"));
      }
    }
  } finally {
    cdp?.close();
    chrome.kill();
    await new Promise((r) => chrome.once("exit", r).once("error", r));
    await new Promise<void>((ok) => server.close(() => ok()));
    try {
      rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // A browser that still holds a file of its profile: the system's temp folder clears it.
    }
  }
});
