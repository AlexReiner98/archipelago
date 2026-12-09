/**
 * Fixture page for test/box-browser.test.ts: the real box host in the real
 * browser runtime, filling the region `right` with the probe box and `left`
 * with the one that compiles WebAssembly, and `bottom` with the one that
 * saves a file. The page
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
    { id: "box-probe", plugin: "plugins/box/host.ts", config: { plugin: "probe", boxes: [{ name: "probe", slot: "right", title: "Probe", src: "box/probe.html" }, { name: "compile", slot: "left", title: "Compile", src: "box/compile.html", wasm: true }, { name: "save", slot: "bottom", title: "Save", src: "box/save.html", download: true }], origin: q.get("box"), bridge } },
  ],
});

// Once the box has said how tall it is, what the page sees of it.
for (let i = 0; i < 200; i++) {
  const el = document.querySelector<HTMLIFrameElement>("#right iframe[data-box]");
  if (el?.style.height.endsWith("px")) {
    let inside = "blocked";
    try {
      inside = el.contentDocument ? "reached" : "blocked";
    } catch {
      // Cross-origin.
    }
    await fetch(bridge + "report", {
      method: "POST",
      body: JSON.stringify({ sandbox: el.getAttribute("sandbox"), box: el.dataset.box, height: el.style.height, scrolls: getComputedStyle(el.closest("[data-box-view]")!).overflowY, inside }),
    });
    break;
  }
  await new Promise((r) => setTimeout(r, 50));
}
