/**
 * The share plugin, page side: "Share…" on the item page, in its slot
 * `item.actions`. It says who the item is shared with and what each may
 * do, directly or through what it is part of (`share.who`); with share on
 * it, a person or group and a level to share it with (`share.grant`), and
 * Remove on each share made on it (`share.revoke`). Each runs as the person
 * at the page, and says what happened, with Undo (`history.undo`).
 *
 * Injects here.read, slot.fill, action.invoke.
 */
import { h } from "preact";
import { useEffect, useState } from "preact/hooks";
import htm from "htm";
import type { ActionInvoke, Outcome } from "../../spec/action.ts";
import type { Id, Json } from "../../spec/common.ts";
import type { HereRead } from "../../spec/here.ts";
import { KEYS } from "../../spec/here.ts";
import type { Level } from "../../spec/share.ts";
import type { SlotFill } from "../../spec/slot.ts";
import { sheet } from "../../spec/style.ts";
import { addUi, Button, Choice, Field } from "../../sdk/ui.ts";
import type { Context, Plugin } from "../../runtime/core.ts";

const html: (s: TemplateStringsArray, ...v: unknown[]) => any = (htm as unknown as { bind(f: typeof h): any }).bind(h);

/** What `share.who` answers. */
export interface Who {
  item: Id;
  you: Level | null;
  owner: boolean;
  enforced: boolean;
  shared: { link: Id; to: Id; name: string; can: Level; through?: Id; through_name?: string }[];
  choices?: { id: Id; name: string; kind: string }[];
}

/** What each level lets someone do, in a few words. */
export const CAN: Record<Level, string> = { see: "can see", add: "can add to", edit: "can edit", share: "can share" };
const LEVEL_CHOICES: readonly (readonly [Level, string])[] = [
  ["see", "See"],
  ["add", "Add to"],
  ["edit", "Edit"],
  ["share", "Share"],
];

/** The panel's one line: who sees the item, in words. */
export function sayWho(w: Who): string {
  if (!w.enforced) return "Everyone on this map sees everything. Shares made here count once the map is shared with sign-in.";
  if (!w.shared.length) return w.you === "share" ? "Only the map's owners see this." : `You ${CAN[w.you ?? "see"]} this.`;
  const n = w.shared.length;
  return `Shared with ${n === 1 ? "one" : n} ${n === 1 ? "person or group" : "people and groups"}${w.you === "share" ? "" : ` you can know of. You ${CAN[w.you ?? "see"]} this`}.`;
}

const STYLE = sheet(`
.sh { width:100%; border:1px solid var(--line); border-radius:var(--radius); padding:var(--space-3); display:flex; flex-direction:column; gap:var(--space-2); font-size:var(--text-s); }
.sh-head { display:flex; gap:var(--space-2); align-items:center; }
.sh-head span:first-child { font-weight:var(--bold); }
.sh-list { display:flex; flex-direction:column; }
.sh-row { display:flex; gap:var(--space-2); align-items:baseline; padding:var(--space-1) 0; border-top:1px solid var(--line); }
.sh-row:first-child { border-top:0; }
.sh-name { min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.sh-dim { color:var(--dim); }
.sh-row .ui-btn { margin-left:auto; }
.sh select { font:inherit; background:var(--control); border:1px solid var(--control-line); color:var(--control-fg); border-radius:var(--radius); padding:var(--space-1) var(--space-2); }
.sh-said { color:var(--dim); display:flex; gap:var(--space-2); align-items:baseline; }
.sh-no { color:var(--failed); }
.sh .ui-field { grid-template-columns:minmax(0, 1fr); gap:var(--space-1); margin:var(--space-2) 0; }
.sh .ui-hint { grid-column:1; }
.sh .ui-choice { display:flex; }
.sh .ui-choice button { flex:1; padding:var(--space-2) var(--space-2); }
`);

const view: Plugin = {
  id: "share",
  about: "Share an item with people and groups, from its page.",
  category: "system",
  inject: ["here.read", "slot.fill", "action.invoke"],
  apply(ctx: Context) {
    const here = ctx.get<HereRead>("here.read");
    const invoke = ctx.get<ActionInvoke>("action.invoke");
    const call = (action: string, input: Json, reason: string): Promise<Outcome> =>
      invoke.invoke({ action, input, authority: { of: "human", basis: "chosen on the item page" }, reason });

    const Panel = ({ id, close }: { id: Id; close: () => void }) => {
      const [who, setWho] = useState<Who | string | undefined>();
      const [to, setTo] = useState<Id>("");
      const [can, setCan] = useState<Level>("see");
      const [said, setSaid] = useState<{ text: string; undo?: string; bad?: boolean } | undefined>();
      const [n, again] = useState(0);
      useEffect(() => {
        let gone = false;
        void call("share.who", { item: id }, "Show who this item is shared with")
          .then((out) => !gone && setWho(out.ok ? (out.output as unknown as Who) : out.refused.message))
          .catch(() => !gone && setWho("Who it is shared with couldn't be read: the server didn't answer. Try again."));
        return () => void (gone = true);
      }, [id, n]);
      const done = (out: Outcome, text: string) => {
        if (!out.ok) return setSaid({ text: out.refused.message, bad: true });
        setSaid({ text, ...(out.committed ? { undo: out.committed.id } : {}) });
        again((x) => x + 1);
      };
      const undo = async (change: string) => {
        const out = await call("history.undo", { change }, "Take back the share just made on the item page");
        setSaid(out.ok ? { text: "Taken back." } : { text: out.refused.message, bad: true });
        again((x) => x + 1);
      };

      const head = html`<div class="sh-head"><span>Who can see this</span><span style="margin-left:auto"><${Button} link onClick=${close}>Close</${Button}></span></div>`;
      if (who === undefined) return html`<div class="sh">${head}<span class="sh-dim">Looking…</span></div>`;
      if (typeof who === "string") return html`<div class="sh">${head}<span class="sh-no">${who}</span></div>`;
      const mine = who.you === "share";
      const nameOf = (i: Id) => who.choices?.find((c) => c.id === i)?.name ?? i;
      const grant = async () => {
        const out = await call("share.grant", { item: id, to, can }, `Share it with ${nameOf(to)}, who ${CAN[can]} it`);
        done(out, `Shared with ${nameOf(to)}, who ${CAN[can]} it.`);
        if (out.ok) setTo("");
      };
      const remove = async (s: Who["shared"][number]) =>
        done(await call("share.revoke", { link: s.link }, `Stop sharing it with ${s.name}`), `${s.name} no longer has it from here.`);
      return html`<div class="sh">
        ${head}
        <div>${sayWho(who)}</div>
        ${who.shared.length > 0 &&
        html`<div class="sh-list">
          ${who.shared.map(
            (s) => html`<div class="sh-row">
              <span class="sh-name" title=${s.to}>${s.name}</span>
              <span>${CAN[s.can]}</span>
              ${s.through ? html`<span class="sh-dim" title=${s.through}>through ${s.through_name ?? s.through}</span>` : null}
              ${mine && !s.through ? html`<${Button} link onClick=${() => remove(s)}>Remove</${Button}>` : null}
            </div>`,
          )}
        </div>`}
        ${mine && who.choices && !who.choices.length
          ? html`<div class="sh-dim">No people or groups on this map yet. People are added when they are invited to sign in.</div>`
          : mine && who.choices
          ? html`<${Field} label="Share with" hint="They see it and everything part of it.">${(fid: string) => html`<select id=${fid} value=${to} onChange=${(e: Event) => setTo((e.target as HTMLSelectElement).value)}>
              <option value="">Choose a person or group</option>
              ${who.choices!.map((c) => html`<option value=${c.id}>${c.name}${c.kind === "group" ? " (group)" : c.kind === "agent" ? " (agent)" : ""}</option>`)}
            </select>`}</${Field}>
            <${Field} label="They">${(fid: string) => html`<${Choice} id=${fid} options=${LEVEL_CHOICES} value=${can} onPick=${setCan} />`}</${Field}>
            <div class="sh-head"><${Button} primary disabled=${!to} onClick=${grant}>Share</${Button}>${!to && html`<span class="sh-dim">Choose who first.</span>`}</div>`
          : html`<div class="sh-dim">To share it with someone else, ask an owner of this map.</div>`}
        ${said &&
        html`<div class=${said.bad ? "sh-no" : "sh-said"} role="status">${said.text}${said.undo ? html`<${Button} link onClick=${() => undo(said.undo!)}>Undo</${Button}>` : null}</div>`}
      </div>`;
    };

    const Share = () => {
      const [id, setId] = useState<Id | undefined>(here.get<Id>(KEYS.item));
      useEffect(() => here.watch(KEYS.item, (c) => setId(c.value as Id | undefined)) as () => void, []);
      const [open, setOpen] = useState(false);
      useEffect(() => setOpen(false), [id]);
      if (!id) return null;
      if (!open) return html`<${Button} onClick=${() => setOpen(true)}>Share…</${Button}>`;
      return html`<${Panel} key=${id} id=${id} close=${() => setOpen(false)} />`;
    };

    addUi(ctx);
    ctx.effect(() => {
      const style = document.createElement("style");
      style.textContent = STYLE;
      document.head.append(style);
      return () => style.remove();
    });
    ctx.get<SlotFill>("slot.fill").fill({ slot: "item.actions", name: "share", title: "Share", view: Share });
  },
};

export default view;
