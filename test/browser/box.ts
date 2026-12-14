/**
 * Fixture page for test/box-browser.test.ts: the real box host in the real
 * browser runtime, filling the region `right` with the probe box and `left`
 * with the one that compiles WebAssembly, `bottom` with the one that
 * saves a file, and `top` with the one that opens links. The page
 * holds a cookie and a storage key the box must not reach, and says what it
 * sees of the frame to the test's bridge (`/report`).
 */
import { startBrowser } from "../../runtime/browser.ts";

const q = new URLSearchParams(location.search);
const bridge = q.get("bridge")!;
document.cookie = "session=the-persons-session; path=/";
localStorage.setItem("token", "the-persons-token");

await startBrowser({
  base: new URL("../../", location.href).href,
  hmr: false,
  tree: [
    { id: "here", plugin: "plugins/here/index.ts" },
    { id: "renderer", plugin: "plugins/renderer/index.ts" },
    { id: "regions", plugin: "test/browser/plugins/regions.ts" },
    { id: "box-probe", plugin: "plugins/box/host.ts", config: { plugin: "probe", boxes: [{ name: "probe", slot: "right", title: "Probe", src: "box/probe.html" }, { name: "compile", slot: "left", title: "Compile", src: "box/compile.html", wasm: true }, { name: "save", slot: "bottom", title: "Save", src: "box/save.html", download: true }, { name: "refs", slot: "top", title: "References", src: "box/refs.html", links: true }], origin: q.get("box"), bridge } },
  ],
});

// Once the probe and the box above it have said how tall they are, what the page sees of them: where each is, for
// the test's clicks on their links.
const at = (f: HTMLIFrameElement) => {
  const r = f.getBoundingClientRect();
  return { x: r.left, y: r.top };
};
for (let i = 0; i < 200; i++) {
  const el = document.querySelector<HTMLIFrameElement>("#right iframe[data-box]");
  const refs = document.querySelector<HTMLIFrameElement>("#top iframe[data-box]");
  if (el?.style.height.endsWith("px") && refs?.style.height.endsWith("px")) {
    let inside = "blocked";
    try {
      inside = el.contentDocument ? "reached" : "blocked";
    } catch {
      // Cross-origin.
    }
    await fetch(bridge + "report", {
      method: "POST",
      body: JSON.stringify({ sandbox: el.getAttribute("sandbox"), box: el.dataset.box, height: el.style.height, scrolls: getComputedStyle(el.closest("[data-box-view]")!).overflowY, inside, at: at(el), refs: { sandbox: refs.getAttribute("sandbox"), at: at(refs) } }),
    });
    break;
  }
  await new Promise((r) => setTimeout(r, 50));
}
