/**
 * Fixture page for test/box-swap.test.ts: the real box host and renderer
 * in the browser, the box's entry changed as an open page changes it
 * (app/folders.ts): a new version, then one that isn't there. What the page
 * shows of the box is noted at every frame it draws, and sent to the
 * test's bridge (`/report`).
 */
import { startBrowser } from "../../runtime/browser.ts";
import { followFolders } from "../../app/folders.ts";
import type { Entry } from "../../runtime/loader.ts";

const q = new URLSearchParams(location.search);
const bridge = q.get("bridge")!;
const entry = (version: number): Entry => ({
  id: "box-swap",
  plugin: "plugins/box/host.ts",
  config: { plugin: "swap", boxes: [{ name: "view", slot: "right", title: "Swap", src: "box/view.html" }], origin: q.get("box"), version },
});
const own: Entry[] = [
  { id: "here", plugin: "plugins/here/index.ts" },
  { id: "renderer", plugin: "plugins/renderer/index.ts" },
  { id: "regions", plugin: "test/browser/plugins/regions.ts" },
];
let served = [entry(1)];
const host = await startBrowser({ base: new URL("../../", location.href).href, hmr: false, tree: [...own, ...served] });
const folders = followFolders({ loader: { tree: () => host.loader.tree, swap: (c) => host.loader.swap(c) }, first: served, read: async () => served });

// What shows, each frame: the versions of the frame in front and the one behind, whether the front one is visible,
// and whether the loading line or the note is there. Said once each time it changes.
const seen: string[] = [];
const version = (el: Element | null | undefined) => (el ? new URL((el as HTMLIFrameElement).src).searchParams.get("v") : "-");
const look = () => {
  const frames = Array.from(document.querySelectorAll<HTMLIFrameElement>("#right iframe[data-box]"));
  const front = frames.find((f) => f.hasAttribute("data-front"));
  const back = frames.find((f) => !f.hasAttribute("data-front"));
  const now = [
    `front ${version(front)}`,
    `behind ${version(back)}`,
    front && getComputedStyle(front).visibility === "visible" ? "shown" : "hidden",
    document.querySelector("#right [aria-label='Loading the new version']") ? "loading" : "",
    document.querySelector("#right [role=status] button") ? "note" : "",
    front ? getComputedStyle(front).colorScheme : "",
  ].join(" | ");
  if (seen.at(-1) !== now) seen.push(now);
  return now;
};
const until = async (what: (now: string) => boolean) => {
  for (let i = 0; i < 1200; i++) {
    if (what(look())) return;
    await new Promise((r) => requestAnimationFrame(r));
  }
  throw new Error(`never: ${seen.join("; ")}`);
};
let frames = 0;
const watch = () => {
  look();
  frames++;
  requestAnimationFrame(watch);
};
requestAnimationFrame(watch);

try {
  await until((s) => s.startsWith("front 1 | behind - | shown"));
  // An update: version 2 takes the server a moment.
  served = [entry(2)];
  await folders.check();
  await until((s) => s.startsWith("front 2 | behind - | shown"));
  // One that isn't there.
  served = [entry(3)];
  await folders.check();
  await until((s) => s.includes("note"));
  await fetch(bridge + "report", { method: "POST", body: JSON.stringify({ seen, frames }) });
} catch (err) {
  await fetch(bridge + "report", { method: "POST", body: JSON.stringify({ seen, frames, error: String(err) }) });
}
