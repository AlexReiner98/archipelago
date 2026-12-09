/**
 * Fixture page for test/box-state.test.ts: the real box host and renderer
 * in the browser, and a box view with a text field that keeps its draft in
 * the view's state (spec/box.md "A view's state"). The person types in
 * version 1; version 2 loads behind it, reads the draft, and while it is
 * still loading (a slow picture holds its load) more is typed in version 1.
 * What version 2 shows, as it starts and once in front, goes to the test's
 * bridge (`/report`).
 *
 * The page speaks to a view on its own channel (`test`), which the box
 * host doesn't answer: "type" puts words in the field as a person would.
 */
import { startBrowser } from "../../runtime/browser.ts";
import { followFolders } from "../../app/folders.ts";
import type { Entry } from "../../runtime/loader.ts";

const q = new URLSearchParams(location.search);
const bridge = q.get("bridge")!;
const entry = (version: number): Entry => ({
  id: "box-state",
  plugin: "plugins/box/host.ts",
  config: { plugin: "draft", boxes: [{ name: "view", slot: "right", title: "Draft", src: "box/view.html" }], origin: q.get("box"), bridge, version },
});
const own: Entry[] = [
  { id: "here", plugin: "plugins/here/index.ts" },
  { id: "renderer", plugin: "plugins/renderer/index.ts" },
  { id: "regions", plugin: "test/browser/plugins/regions.ts" },
];
let served = [entry(1)];
const host = await startBrowser({ base: new URL("../../", location.href).href, hmr: false, tree: [...own, ...served] });
const folders = followFolders({ loader: { tree: () => host.loader.tree, swap: (c) => host.loader.swap(c) }, first: served, read: async () => served });

/** What each version of the view said, in order: `<version> <what> <text>`. */
const said: string[] = [];
const waiters: (() => void)[] = [];
addEventListener("message", (e) => {
  const m = e.data as { channel?: string; v?: string; what?: string; text?: string };
  if (m?.channel !== "test") return;
  said.push(`${m.v} ${m.what} ${m.text}`);
  for (const w of waiters.splice(0)) w();
});
const hear = async (line: string) => {
  for (let i = 0; i < 600 && !said.includes(line); i++) await new Promise<void>((ok) => (waiters.push(ok), setTimeout(ok, 50)));
  if (!said.includes(line)) throw new Error(`never heard "${line}": ${said.join("; ")}`);
};
const frameOf = (v: string) =>
  Array.from(document.querySelectorAll<HTMLIFrameElement>("#right iframe[data-box]")).find((f) => new URL(f.src).searchParams.get("v") === v)!;
const type = (v: string, text: string) => frameOf(v).contentWindow!.postMessage({ channel: "test", type: text }, "*");

try {
  await hear("1 started ");
  type("1", "half a sentence");
  await hear("1 typed half a sentence");
  // A new version: it reads the draft as it starts, and its picture holds its load a moment.
  served = [entry(2)];
  await folders.check();
  await hear("2 started half a sentence");
  // Typed in the one that still shows, while the new one loads behind it.
  type("1", "half a sentence, and more");
  await hear("1 typed half a sentence, and more");
  await hear("2 changed half a sentence, and more");
  const front = document.querySelector<HTMLIFrameElement>("#right iframe[data-front]");
  await fetch(bridge + "report", { method: "POST", body: JSON.stringify({ said, front: front ? new URL(front.src).searchParams.get("v") : null }) });
} catch (err) {
  await fetch(bridge + "report", { method: "POST", body: JSON.stringify({ said, error: String(err) }) });
}
