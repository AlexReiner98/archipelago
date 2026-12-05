/**
 * The item plugin, page side: one page per item, in the region `right`, for
 * the item `here.item` names. Its mark and title, its fields as marks, its
 * note (the lead shown, sections folded), its neighbours by kind of link,
 * and its history, folded until opened: who changed what and when, each
 * change undoable.
 *
 * It only looks, and undoes. Nobody adds, links or edits items by hand
 * here: agents change the map through the items actions, and the page
 * follows live through `find.index`. Statuses are drawn by their base's
 * sides and fields by kind, never by a type's name. The history is read
 * through the action `history.list` (a page of 10 at a time) and undone
 * through `history.undo`, as the person at the page.
 */
import { h } from "preact";
import { useEffect, useState } from "preact/hooks";
import htm from "htm";
import type { ActionInvoke } from "../../spec/action.ts";
import type { Id, Json } from "../../spec/common.ts";
import type { HereRead, HereSet } from "../../spec/here.ts";
import { KEYS } from "../../spec/here.ts";
import type { SlotDeclare, SlotFill, SlotRead } from "../../spec/slot.ts";

/** The item page's slot for what other plugins offer to do with the item shown. */
export const ACTIONS = "item.actions";
/** The item page's slot for what other plugins tell about the item shown. */
export const MORE = "item.more";
import type { TypeInfo } from "../../spec/types.ts";
import type { Context, Plugin } from "../../runtime/core.ts";
import { markGlyph, markShape, onStyle, read, side, type MarkShape } from "../../spec/style.ts";
import { parts } from "./parts.ts";
import { kindWords, lines, marks, neighbours, standing, type Wire } from "./read.ts";
import { addUi, Button, MARKS, Status } from "../../sdk/ui.ts";
import { STYLE } from "./sheet.ts";

export { shown } from "./read.ts";

const html: (s: TemplateStringsArray, ...v: unknown[]) => any = (htm as unknown as { bind(f: typeof h): any }).bind(h);

/** What `find.index` answers (the find plugin's own key). */
interface Row {
  id: Id;
  type: string;
  fields: Record<string, Json>;
}
interface FindIndex {
  item(id: Id): Row | undefined;
  linksOf(id: Id): Wire[];
  types(): TypeInfo[];
  type(name: string): TypeInfo | undefined;
  /** Every base's mark shape (types.mark, edition 10). */
  marks(): Record<string, MarkShape>;
  watch(on: () => void): () => void;
}

const QUERY = "find.query";

const item: Plugin = {
  id: "item",
  about: "The page for one item: its note, its fields, what it is tied to, and its history with undo.",
  category: "views",
  inject: ["find.index", "here.read", "here.set", "slot.fill", "slot.read", "slot.declare", "action.invoke"],
  apply(ctx: Context) {
    const index = ctx.get<FindIndex>("find.index");
    const here = ctx.get<HereRead>("here.read");
    const set = ctx.get<HereSet>("here.set");
    const invoke = ctx.get<ActionInvoke>("action.invoke");
    // What other plugins offer to do with the item shown, under its head: each fill reads here.item itself.
    ctx.get<SlotDeclare>("slot.declare").declare({ name: ACTIONS, merge: "many", doc: "On the item page, at its foot: what another plugin offers to do with the item shown (here.item), such as opening a context filter's view." });
    ctx.get<SlotDeclare>("slot.declare").declare({ name: MORE, merge: "many", doc: "On the item page, above its history: what another plugin tells about the item shown (here.item), such as where it came from. A section that takes reading starts folded, and is read when opened." });
    const Slot = ctx.get<SlotRead>("slot.read").Slot;

    const useHere = <T extends Json>(key: string): T | undefined => {
      const [v, setV] = useState<T | undefined>(here.get<T>(key));
      useEffect(() => here.watch(key, (c) => setV(c.value as T | undefined)) as () => void, [key]);
      return v;
    };
    const useIndex = () => {
      const [, tick] = useState(0);
      useEffect(() => index.watch(() => tick((x) => x + 1)) as () => void, []);
      return index;
    };
    const markOf = (r: Row | undefined) => {
      const t = r && index.type(r.type);
      const at = side(t, r?.fields.status);
      return { glyph: read(markGlyph(markShape(index.marks(), t), at)), side: at };
    };
    const open = (id: Id) => set.set(KEYS.item, id);
    const P = parts({
      name: (id) => {
        const r = index.item(id);
        return r ? String(r.fields.title ?? id) : undefined;
      },
      mark: (id) => markOf(index.item(id)),
      open,
      invoke,
    });

    /** A section folded under its head until opened, and read only then: the page opens on what the item is. */
    const Fold = ({ label, children }: { label: string; children?: unknown }) => {
      const [open, setOpen] = useState(false);
      return html`
        <button class="ip-label ip-fold" aria-expanded=${open} title=${open ? `Fold the ${label.toLowerCase()}` : `Show the ${label.toLowerCase()}`} onClick=${() => setOpen(!open)}>${label} ${MARKS.fold()}</button>
        ${open && children}`;
    };

    const Page = () => {
      const idx = useIndex();
      const id = useHere<string>(KEYS.item);
      const [, restyle] = useState(0);
      useEffect(() => onStyle(() => restyle((n) => n + 1)), []);
      if (!id) return null;
      const row = idx.item(id);
      const close = html`<${Button} link onClick=${() => set.set(KEYS.item, undefined)}>Close</${Button}>`;
      if (!row) return html`<div class="ip"><div class="ip-head"><span class="t ip-dim">${id} isn't on the map now.</span>${close}</div></div>`;
      const t = idx.type(row.type);
      const wires = idx.linksOf(id);
      const groups = neighbours(id, wires);
      // The history is read again whenever the item or its links change.
      const seen = JSON.stringify([row.fields, wires.map((w) => w.id)]);
      const note = typeof row.fields.note === "string" ? row.fields.note.trim() : "";
      const st = standing(markOf(row).side, row.fields.status);
      return html`
        <div class="ip">
          <div class="ip-head">
            <span class="t" title=${String(row.fields.title ?? "")}>${String(row.fields.title ?? id)}</span>
            ${close}
          </div>
          <div class="ip-sub">
            <${Status} tone=${st.tone}>${st.words}</${Status}>
            <span title=${`${row.type}${t && t.base !== t.name ? `, a kind of ${t.base}` : ""}`}>${kindWords(row.type)}</span>
          </div>
          <${P.Marks} marks=${marks(row.fields, t?.fields ?? {})} />
          ${note && html`<${P.Note} key=${id} text=${note} />`}
          ${groups.length > 0 && html`<div class="ip-label">Tied to</div>`}
          <${P.Neighbours} key=${id} groups=${groups} />
          <${Slot} name=${MORE} />
          <${Fold} key=${id} label="History">
            <${P.History} id=${id} tick=${seen} lines=${lines} />
          <//>
          <div class="ip-foot">
            <${Button} onClick=${() => set.set(QUERY, `in:${id}`)}>Draw its parts</${Button}>
            <${Button} onClick=${() => set.set(QUERY, `near:${id}`)}>Draw what it's tied to</${Button}>
          </div>
          <div class="ip-acts"><${Slot} name=${ACTIONS} /></div>
          <div class="ip-id">${id}</div>
        </div>
      `;
    };

    addUi(ctx);
    ctx.effect(() => {
      const style = document.createElement("style");
      style.textContent = STYLE;
      document.head.append(style);
      return () => style.remove();
    });
    // Beside the views that open an item: Map, and Landscape.
    const fill = ctx.get<SlotFill>("slot.fill");
    fill.fill({ slot: "right", name: "page", title: "Item", when: { "here.item": true, "here.view": "map/map" }, view: Page });
    fill.fill({ slot: "right", name: "page-field", title: "Item", when: { "here.item": true, "here.view": "field/field" }, view: Page });
  },
};

export default item;
