/**
 * The forget, page side: a control on the item page, in its slot
 * `item.actions`. "Forget for good…" reads `history.forgetting` and shows what
 * would go (each field of the item and of its links) and what stays (its
 * id, type, clear fields and links' ends), the change sets whose reason
 * names the item, each to tick so it goes too, and that a copy outside
 * the map is out of reach. Forgetting asks for the item's title typed
 * again, then runs `history.forget` as the person at the page. It can't
 * be undone, and says so.
 *
 * Injects find.index, here.read, slot.fill, action.invoke.
 */
import { h } from "preact";
import { useEffect, useState } from "preact/hooks";
import htm from "htm";
import type { ActionInvoke } from "../../spec/action.ts";
import type { Id, Json } from "../../spec/common.ts";
import type { HereRead } from "../../spec/here.ts";
import { KEYS } from "../../spec/here.ts";
import type { SlotFill } from "../../spec/slot.ts";
import { addUi, Button } from "../../sdk/ui.ts";
import { sheet } from "../../spec/style.ts";
import { FORGET } from "../../spec/vault.ts";
import type { Context, Plugin } from "../../runtime/core.ts";
import type { ForgetPlan, Mention } from "./forget.ts";

const html: (s: TemplateStringsArray, ...v: unknown[]) => any = (htm as unknown as { bind(f: typeof h): any }).bind(h);

interface Row {
  id: Id;
  type: string;
  fields: Record<string, Json>;
}
/** What this reads of `find.index` (the find plugin's own key). */
interface FindIndex {
  item(id: Id): Row | undefined;
  watch(on: () => void): () => void;
}

type Plan = ForgetPlan & { mentions: { items: Mention[]; read: number; next?: string } };

/** The lines a plan reads as, for the confirm: what goes and what stays, by item. Pure. */
export function planLines(p: ForgetPlan): { goes: string[]; stays: string[] } {
  const name = (id: Id) => (id === p.item.id ? "this item" : `link ${p.links.find((l) => l.id === id)?.type.replace(/_/g, " ") ?? id}`);
  const group = (xs: { id: Id; field: string }[]) => {
    const by = new Map<Id, string[]>();
    for (const x of xs) by.set(x.id, [...(by.get(x.id) ?? []), x.field]);
    return [...by].map(([id, fields]) => `${name(id)}: ${fields.join(", ")}`);
  };
  return { goes: group(p.goes), stays: group(p.stays) };
}

/** Whether what the person typed is the title, give or take case and spaces. Pure. */
export function confirmed(typed: string, title: string): boolean {
  const norm = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();
  return norm(typed) !== "" && norm(typed) === norm(title);
}

const STYLE = sheet(`
.fg { width:100%; border:1px solid var(--mark-gone); border-radius:var(--radius); padding:var(--space-3); display:flex; flex-direction:column; gap:var(--space-2); font-size:var(--text-s); }
.fg input[type=text] { font:inherit; background:var(--control); border:1px solid var(--control-line); color:var(--control-fg); border-radius:var(--radius); padding:var(--space-1) var(--space-2); }
.fg-row { display:flex; gap:var(--space-2); align-items:center; }
.fg-two { display:grid; grid-template-columns:1fr 1fr; gap:var(--space-3); }
.fg-side { border-left:2px solid var(--line); padding-left:var(--space-2); min-width:0; }
.fg-side.goes { border-color:var(--mark-gone); }
.fg-side.stays { border-color:var(--mark-done); }
.fg-say { margin:0; padding-left:1.2em; }
.fg-pick { display:flex; gap:var(--space-2); align-items:flex-start; }
.fg-pick span { overflow:hidden; text-overflow:ellipsis; }
.fg-dim { color:var(--dim); }
.fg-warn { color:var(--failed); }
`);

const forgetView: Plugin = {
  id: "forget",
  about: "Forgets an item from its page: what goes, what stays, which reasons go with it, confirmed by its title. Never undone.",
  category: "system",
  inject: ["find.index", "here.read", "slot.fill", "action.invoke"],
  apply(ctx: Context) {
    const index = ctx.get<FindIndex>("find.index");
    const here = ctx.get<HereRead>("here.read");
    const invoke = ctx.get<ActionInvoke>("action.invoke");
    const as = { of: "human" as const, basis: "forgotten on the item page, its title typed to confirm" };

    const Forget = () => {
      const [, tick] = useState(0);
      useEffect(() => index.watch(() => tick((x) => x + 1)) as () => void, []);
      const [id, setId] = useState<Id | undefined>(here.get<Id>(KEYS.item));
      useEffect(() => here.watch(KEYS.item, (c) => setId(c.value as Id | undefined)) as () => void, []);
      const [plan, setPlan] = useState<Plan | undefined>();
      const [picked, setPicked] = useState<Set<string>>(new Set());
      const [typed, setTyped] = useState("");
      const [why, setWhy] = useState("");
      const [said, setSaid] = useState<string | undefined>();
      const close = () => (setPlan(undefined), setPicked(new Set()), setTyped(""), setWhy(""));
      useEffect(() => (close(), setSaid(undefined)), [id]);
      const row = id ? index.item(id) : undefined;
      if (!row || typeof row.fields.from === "string") return null;
      // Forgotten already: its field says so among the marks.
      if (row.fields.forgotten === true) return null;

      const open = async () => {
        setSaid(undefined);
        const r = await invoke.invoke<Json>({ action: "history.forgetting", input: { item: row.id }, authority: as, reason: "to see what a forget would take" });
        if (!r.ok) return setSaid(r.refused.code === "action.unknown" ? "This map keeps no keys to forget with." : r.refused.message);
        setPlan(r.output as unknown as Plan);
      };
      if (!plan) return html`<${Button} onClick=${open}>Forget for good…</${Button}>${said && html`<span class="fg-dim">${said}</span>`}`;

      const more = async () => {
        const r = await invoke.invoke<Json>({ action: "history.forgetting", input: { item: row.id, after: plan.mentions.next! }, authority: as, reason: "to see more reasons that name it" });
        if (!r.ok) return setSaid(r.refused.message);
        const m = (r.output as unknown as { mentions: Plan["mentions"] }).mentions;
        setPlan({ ...plan, mentions: { items: [...plan.mentions.items, ...m.items], read: plan.mentions.read + m.read, ...(m.next ? { next: m.next } : {}) } });
      };
      const toggle = (c: string) => {
        const next = new Set(picked);
        next.has(c) ? next.delete(c) : next.add(c);
        setPicked(next);
      };
      const title = String(row.fields.title ?? row.id);
      const lines = planLines(plan);
      const go = async () => {
        const r = await invoke.invoke({ action: FORGET, input: { item: row.id, sets: [...picked] }, authority: as, reason: why.trim() || "asked to be forgotten" });
        if (!r.ok) return setSaid(r.refused.message);
        close();
        setSaid(`Forgotten: ${lines.goes.length ? lines.goes.join("; ") : "its mark"}${picked.size ? `, and the reasons of ${picked.size} change(s)` : ""}.`);
      };
      return html`<div class="fg">
        <div class="fg-row"><strong>Forget “${title}”</strong><span style="margin-left:auto"><${Button} link onClick=${close}>Close</${Button}></span></div>
        <div class="fg-two">
          <div class="fg-side goes"><div class="fg-dim">Goes, for good</div><ul class="fg-say">${lines.goes.map((l) => html`<li>${l}</li>`)}${!lines.goes.length && html`<li class="fg-dim">nothing sealed: only its mark</li>`}</ul></div>
          <div class="fg-side stays"><div class="fg-dim">Stays</div><ul class="fg-say"><li>its id, ${row.id}</li>${lines.stays.map((l) => html`<li>${l}</li>`)}</ul></div>
        </div>
        <div>
          <div class="fg-dim">Reasons that name it (${plan.mentions.read} change(s) read). Each ticked goes too; the rest keep why they were made.</div>
          ${plan.mentions.items.map((m) => html`<label class="fg-pick" title=${`${m.id} · ${m.action} · ${m.actor} · ${m.committed}`}>
            <input type="checkbox" checked=${picked.has(m.id)} onChange=${() => toggle(m.id)} />
            <span>${m.reason ?? ""}${m.basis ? html` <span class="fg-dim">(${m.basis})</span>` : ""} <span class="fg-dim">${m.id}</span></span>
          </label>`)}
          ${!plan.mentions.items.length && html`<div class="fg-dim">None among these.</div>`}
          ${plan.mentions.next && html`<${Button} link onClick=${more}>Read further back</${Button}>`}
        </div>
        <div class="fg-warn">This can't be undone. Copies outside the map are out of its reach: an export, a file an agent was given, a skill or memory file the map wrote, what a peer read before, a backup.</div>
        <input type="text" placeholder="Why (kept, so don't name it)" value=${why} onInput=${(e: Event) => setWhy((e.target as HTMLInputElement).value)} />
        <input type="text" placeholder=${`Type its title to confirm: ${title}`} value=${typed} onInput=${(e: Event) => setTyped((e.target as HTMLInputElement).value)} />
        <div class="fg-row">
          <${Button} primary disabled=${!confirmed(typed, title)} onClick=${go}>Forget it</${Button}>
          <${Button} link onClick=${close}>Keep it</${Button}>
        </div>
        ${said && html`<span class="fg-warn">${said}</span>`}
      </div>`;
    };

    addUi(ctx);
    ctx.effect(() => {
      const style = document.createElement("style");
      style.textContent = STYLE;
      document.head.append(style);
      return () => style.remove();
    });
    ctx.get<SlotFill>("slot.fill").fill({ slot: "item.actions", name: "forget", title: "Forget", view: Forget });
  },
};

export default forgetView;
