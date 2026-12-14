// Shows a link to a page outside the map, as a box that lists a paper's references would (test/box-browser.test.ts).
// The map gives its address. Whether the person's click opens it is the frame's `sandbox` to say: `allow-popups
// allow-popups-to-escape-sandbox` only for a box that declares `links` (spec/box.md, edition 30).
import { call } from "/@box/frame.js";

export const showLink = async (who) => {
  const [item] = await call("graph.read", "get", [["outside", who]]);
  const a = document.createElement("a");
  a.href = item.fields.url;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  a.textContent = "A page outside the map";
  a.style.cssText = "display: block; margin: 0; padding: 12px; height: 24px;";
  document.body.prepend(a);
};
