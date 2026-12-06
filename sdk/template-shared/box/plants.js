// The Plants view, in a sandboxed frame: it reads the map and runs the
// plugin's action through /@box/frame.js, as the plugin, never as the
// person at the page. It has no network of its own and no live watch, so
// it reads again after each action and every 15 seconds.
import { call, invoke } from "/@box/frame.js";

const PLANT = "my-plugin.plant";
/** The most plants shown. */
const SHOWN = 100;

const list = document.getElementById("plants");
const problem = document.getElementById("problem");
const name = document.getElementById("name");

async function show() {
  const page = await call("graph.read", "of", [PLANT, { limit: SHOWN }]);
  const rows = page.items.map((p) => {
    const li = document.createElement("li");
    const title = Object.assign(document.createElement("span"), { textContent: String(p.fields.title) });
    const when = Object.assign(document.createElement("time"), { textContent: new Date(String(p.fields.watered_at)).toLocaleString() });
    const water = Object.assign(document.createElement("button"), { type: "button", textContent: "Water" });
    water.onclick = () => run({ plant: p.id });
    li.append(title, when, water);
    return li;
  });
  list.replaceChildren(...(rows.length ? rows : [Object.assign(document.createElement("li"), { className: "dim", textContent: "No plants yet." })]));
}

async function run(input) {
  const out = await invoke({ action: "my-plugin.water", input, reason: "Watered a plant", authority: { basis: "clicked in the Plants view" } });
  problem.textContent = out.ok ? "" : out.refused?.message ?? "Refused.";
  await show();
  return out.ok;
}

document.getElementById("add").onsubmit = async (event) => {
  event.preventDefault();
  if (await run({ name: name.value })) name.value = "";
};

setInterval(() => void show().catch(() => {}), 15_000);
await show();
