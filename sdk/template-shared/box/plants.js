// The Plants view, in a sandboxed frame. It reads the map and runs the
// plugin's action through /@box/frame.js, as the plugin, never as the
// person at the page. It has no network of its own and no live watch, so
// it reads again after each action and every 15 seconds.
//
// It is built from the map's parts, /@box/ui.js (sdk/box-ui.ts in the
// core): the same markup and look as every other view, following the map's
// theme, with no styles of its own. If a part doesn't fit, read the map's
// rules for a view in AGENTS.md before writing CSS: only the style's tokens.
import { call, invoke } from "/@box/frame.js";
import { button, el, field, head, list, notice, page, row, status, toast } from "/@box/ui.js";

const PLANT = "my-plugin.plant";
/** The most plants shown. */
const SHOWN = 100;
/** After this many days without water, a plant needs it. */
const DAYS = 7;
const DAY = 86_400_000;

const thirsty = (p) => !(Date.now() - Date.parse(String(p.fields.watered_at)) <= DAYS * DAY);
function ago(p) {
  const days = Math.floor((Date.now() - Date.parse(String(p.fields.watered_at))) / DAY);
  return Number.isNaN(days) ? "never" : days <= 0 ? "today" : days === 1 ? "yesterday" : `${days} days ago`;
}

/** What the view shows: kept here, drawn again whole by `draw`. */
const state = { plants: undefined, more: false, open: new Set(), name: "", last: undefined, problem: "" };

async function read() {
  try {
    const page = await call("graph.read", "of", [PLANT, { limit: SHOWN }]);
    state.plants = page.items;
    state.more = !!page.next;
  } catch (e) {
    state.problem = `The plants couldn't be read: ${e.message}`;
  }
  draw();
}

/** Runs an action; keeps its change for Undo, or shows why it was refused. */
async function run(action, input, reason, said) {
  const out = await invoke({ action, input, reason, authority: { basis: "clicked in the Plants view" } });
  state.problem = out.ok ? "" : out.refused?.message ?? "That was refused.";
  if (out.ok) state.last = said ? { change: out.change, said } : undefined;
  await read();
  return out.ok;
}

async function water(p, dry) {
  if (await run("my-plugin.water", { plant: p.id }, "Watered a plant", `Watered ${p.fields.title}.`)) {
    // Move on: the next plant that needs water opens.
    const next = dry.find((d) => d.id !== p.id)?.id;
    state.open = new Set(next ? [next] : []);
    draw();
  }
}

function draw() {
  const shown = [...(state.plants ?? [])].sort((a, b) => Number(thirsty(b)) - Number(thirsty(a)) || String(a.fields.watered_at).localeCompare(String(b.fields.watered_at)));
  const dry = shown.filter(thirsty);
  const lead = !state.plants ? "Reading the map…"
    : !shown.length ? "No plants yet. Name one below to add it, watered now."
    : dry.length ? [el("b", {}, `${dry.length} of ${shown.length}`), ` need water: none for ${DAYS} days or more.`]
    : (shown.length === 1 ? "It is watered." : `All ${shown.length} are watered.`);

  // A box's frame has no forms (its sandbox never submits one): Enter in the field adds.
  const add = async (e) => {
    if (e.key !== "Enter") return;
    const title = state.name.trim();
    if (title && (await run("my-plugin.water", { name: title }, "Added a plant", `Added ${title}, watered now.`))) {
      state.name = "";
      draw();
    }
  };
  const form = field("A new plant", (id) => el("input", { id, placeholder: "Fern", maxlength: 60, value: state.name, onInput: (e) => (state.name = e.target.value), onKeyDown: add }), "Press Enter to add it, watered now.");

  const rows = shown.map((p) => row({
    status: thirsty(p) ? status("todo", "Needs water") : status("done", "Watered"),
    title: String(p.fields.title),
    aside: ago(p),
    open: state.open.has(p.id),
    onToggle: () => {
      if (!state.open.delete(p.id)) state.open.add(p.id);
      draw();
    },
    body: el("div", {},
      el("p", { class: "ui-why" }, `Last watered ${new Date(String(p.fields.watered_at)).toLocaleString()}.`),
      el("div", { class: "ui-actions" }, button(`Water ${p.fields.title}`, () => water(p, dry)))),
  }));

  const undo = () => run("history.undo", { change: state.last.change }, "Took back the last change");
  document.getElementById("view").replaceChildren(page(
    head("Plants", el("span", {}, ...[lead].flat())),
    state.problem ? notice(state.problem, true) : null,
    form,
    rows.length ? list(...rows) : null,
    state.more ? el("p", { class: "ui-why" }, `Only the first ${SHOWN} are shown.`) : null,
    state.last ? toast(state.last.said, { onClose: () => ((state.last = undefined), draw()) }, button("Undo", undo, { link: true })) : null,
  ));
  // Typing in the name keeps its place when the view is drawn again.
  const input = document.querySelector(".ui-field input");
  if (input && state.name && document.activeElement === document.body) input.focus();
}

draw();
setInterval(() => void read(), 15_000);
await read();
