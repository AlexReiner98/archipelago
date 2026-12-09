// A box that declares `download` (spec/box.md, edition 27): it gives the person a file, and still has no network.
import { call } from "/@box/frame.js";
import { save } from "./download.js";

save("saved.txt", "Made in the box.");
const out = { clicked: true };
try {
  await fetch("http://example.org/");
  out.fetchOut = "reached";
} catch {
  out.fetchOut = "blocked";
}
await call("graph.read", "get", [["saved", JSON.stringify(out)]]);
