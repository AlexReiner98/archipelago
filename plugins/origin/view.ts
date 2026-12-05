/**
 * The origin plugin, page side: "Origin" on the item page, in its slot
 * `item.more`, folded until opened and read only then (`origin.of`). It says
 * who made the item, when and how, and what is known of the run and the call
 * it was told in. "Show the run" sets the run in focus (`here.run`) and opens the
 * Landscape, where the trail plugin draws it. It shows no prompt, reply or
 * call, and writes nothing.
 *
 * Injects find.index, here.read, here.set, slot.fill and action.invoke.
 */
import { h } from "preact";
import { useEffect, useState } from "preact/hooks";
import htm from "htm";
import type { ActionInvoke } from "../../spec/action.ts";
import type { Id, Json } from "../../spec/common.ts";
import type { HereRead, HereSet } from "../../spec/here.ts";
import { KEYS } from "../../spec/here.ts";
import type { SlotFill } from "../../spec/slot.ts";
import { addUi, Button, MARKS } from "../../sdk/ui.ts";
import { sheet } from "../../spec/style.ts";
import type { Context, Plugin } from "../../runtime/core.ts";
import type { Origin } from "./index.ts";
import { limit, words } from "./words.ts";

const html: (s: TemplateStringsArray, ...v: unknown[]) => any = (htm as unknown as { bind(f: typeof h): any }).bind(h);

/** Where the trail of the run in focus is drawn. */
const LANDSCAPE = "field/field";

/** What this reads of `find.index` (the find plugin's own key). */
interface FindIndex {
  item(id: Id): { fields: Record<string, Json> } | undefined;
  watch(on: () => void): () => void;
}

const STYLE = sheet(`
.or { padding:0 var(--space-4) var(--space-2); display:flex; flex-direction:column; gap:var(--space-1); font-size:var(--text-s); overflow-wrap:anywhere; }
.or-dim { color:var(--dim); }
.or-run { display:flex; gap:var(--space-2); align-items:baseline; }
.or-run code { min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-family:var(--mono); }
.or-run span { flex:none; }
.or-run button { margin-left:auto; flex:none; }
`);

const view: Plugin = {
  id: "origin",
  about: "On the item page: who made an item, and the run and call it was told in.",
  category: "data",
  inject: ["find.index", "here.read", "here.set", "slot.fill", "action.invoke"],
  apply(ctx: Context) {
    const index = ctx.get<FindIndex>("find.index");
    const here = ctx.get<HereRead>("here.read");
    const set = ctx.get<HereSet>("here.set");
    const invoke = ctx.get<ActionInvoke>("action.invoke");

    const Answer = ({ id }: { id: Id }) => {
      const [said, setSaid] = useState<Origin | string | undefined>();
      // Read again when the item itself changes: an edit, or an undo of one.
      const fields = () => JSON.stringify(index.item(id)?.fields);
      const [seen, setSeen] = useState(fields);
      useEffect(() => index.watch(() => setSeen(fields())) as () => void, [id]);
      useEffect(() => {
        let gone = false;
        void invoke
          .invoke<Json>({ action: "origin.of", input: { item: id }, authority: { of: "human", basis: "opened Origin on the item page" }, reason: "Show where this item came from" })
          .then((out) => !gone && setSaid(out.ok ? (out.output as unknown as Origin) : out.refused.message))
          .catch(() => !gone && setSaid("Origin couldn't be read: the server didn't answer."));
        return () => void (gone = true);
      }, [id, seen]);

      if (said === undefined) return html`<div class="or or-dim">Looking…</div>`;
      if (typeof said === "string") return html`<div class="or">${said}</div>`;
      const { made, run, call } = said;
      const show = () => {
        set.set(KEYS.run, run);
        set.set(KEYS.view, LANDSCAPE);
      };
      return html`
        <div class="or">
          ${made && html`<div title=${`${made.action} · change ${made.change} · ${made.time}`}>
            ${said.state === "copied" ? "Copied here by" : "By"} ${made.actor.id.replace(/^person:/, "")} <span class="or-dim">(${made.actor.kind}) · ${new Date(made.time).toLocaleString()}</span>
          </div>`}
          <div title=${call ? `${call.place} · ${call.time}` : undefined}>${words(said)}</div>
          ${run && html`<div class="or-run">
            <span class="or-dim">run</span><code title=${run}>${run}</code>
            <${Button} onClick=${show}>Show the run</${Button}>
          </div>`}
          ${said.edited && html`<div class="or-dim">${said.state === "copied" ? "It has been edited here since it was copied." : "It has been edited since it was made, so it may not say what it first did."}</div>`}
          ${made && html`<div class="or-dim">${limit(said)}</div>`}
        </div>`;
    };

    const Fold = () => {
      const [id, setId] = useState<string | undefined>(here.get<string>(KEYS.item));
      const [open, setOpen] = useState(false);
      useEffect(() => here.watch(KEYS.item, (c) => setId(c.value as string | undefined)) as () => void, []);
      // Each item opens folded, so nothing is searched for until it is asked.
      useEffect(() => setOpen(false), [id]);
      if (!id) return null;
      return html`
        <button class="ip-label ip-fold" aria-expanded=${open} title=${open ? "Fold the origin" : "Show where this item came from"} onClick=${() => setOpen(!open)}>Origin ${MARKS.fold()}</button>
        ${open && html`<${Answer} key=${id} id=${id} />`}`;
    };

    addUi(ctx);
    ctx.effect(() => {
      const style = document.createElement("style");
      style.textContent = STYLE;
      document.head.append(style);
      return () => style.remove();
    });
    ctx.get<SlotFill>("slot.fill").fill({ slot: "item.more", name: "origin", title: "Origin", view: Fold });
  },
};

export default view;
