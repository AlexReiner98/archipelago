// A box that declares `wasm` (spec/box.md, edition 25): it compiles WebAssembly, and still has no network.
import { call } from "/@box/frame.js";
import { tryWasm } from "./wasm.js";

const out = { wasm: await tryWasm() };
try {
  await fetch("http://example.org/");
  out.fetchOut = "reached";
} catch {
  out.fetchOut = "blocked";
}
await call("graph.read", "get", [["compiled", JSON.stringify(out)]]);
