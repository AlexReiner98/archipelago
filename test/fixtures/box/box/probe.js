// A box that tries what an untrusted plugin might, and says what got through (test/box-browser.test.ts).
import { call, invoke } from "/@box/frame.js";
import { tryWasm } from "./wasm.js";
import { save } from "./download.js";
import { showLink } from "./link.js";

const tokens = new Promise((ok) => document.addEventListener("style:changed", ok, { once: true }));
const out = {};
const attempt = async (name, f) => {
  try {
    await f();
    out[name] = "reached";
  } catch {
    out[name] = "blocked";
  }
};
const page = location.ancestorOrigins?.[0] ?? "";
// It never declared `links`: the person's click on it opens nothing (the test clicks it).
await showLink("probe");
await attempt("parentDom", () => parent.document.body.innerHTML);
await attempt("topDom", () => top.document.cookie);
await attempt("cookie", () => document.cookie);
await attempt("storage", () => localStorage.length);
await attempt("fetchPage", () => fetch(page + "/test/browser/box.html", { credentials: "include" }));
await attempt("fetchOut", () => fetch("http://example.org/"));
out.wasm = await tryWasm();
// It never declared `download`: the browser saves nothing (the test looks for the file).
save("not-saved.txt", "Should never be saved.");
out.origin = String(self.origin);
await tokens;
out.fg = getComputedStyle(document.documentElement).getPropertyValue("--fg").trim();
out.color = getComputedStyle(document.getElementById("drawn")).color;
const [item] = await call("graph.read", "get", [["i_1"]]);
out.read = item?.fields?.title ?? null;
out.invoked = (await invoke({ action: "items.create", input: { type: "work", title: "From a box" }, reason: "the probe made it", authority: { basis: "a person told me" } })).ok;
await call("graph.read", "get", [["report", JSON.stringify(out)]]);
