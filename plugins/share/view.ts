/**
 * The share plugin, page side: "Share…" on the item page, in its slot
 * `item.actions`. It says who the item is shared with and what each may
 * do, directly or through what it is part of (`share.who`); with share on
 * it, a person or group and a level to share it with (`share.grant`), and
 * Remove on each share made on it (`share.revoke`). On a group, its members
 * and Add to group (`share.join`); on an agent, whom it works for and Lend
 * my rights (`share.act_for`); a new group from the share form
 * (`share.group`). Each runs as the person at the page, and says what
 * happened, with Undo (`history.undo`).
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
  /** The roles whose grants reach it and hold of it: every one with share on it, else the caller's own. */
  roles?: { role: Id; name: string; can: Level; words: string; through?: Id; through_name?: string; yours: boolean }[];
  choices?: { id: Id; name: string; kind: string }[];
  /** What the item is, when it is a group, a role, or a person or agent. */
  kind?: string;
  /** A group's members, as you may know them. */
  members?: { link: Id; id: Id; name: string; mine: boolean }[];
  /** Whom an agent works for, as you may know it. */
  lent?: { link: Id; to: Id; name: string; can: Level; until?: string; on?: number; mine: boolean }[];
}

/** A date as the person reads it; a bare date (2026-12-31) is that day where they are, not in UTC. */
const dayOf = (iso: string) => {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  return (d ? new Date(Number(d[1]), Number(d[2]) - 1, Number(d[3])) : new Date(iso)).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
};

/** A lending in words: "can edit what you may, until 31 Dec 2026, on 2 items and what is in them". */
export function sayLent(l: { can: Level; until?: string; on?: number }, whose = "they"): string {
  const until = l.until ? `, until ${dayOf(l.until)}` : "";
  const on = l.on ? `, on ${l.on === 1 ? "one item" : `${l.on} items`} and what is in ${l.on === 1 ? "it" : "them"}` : "";
  return `${CAN[l.can]} what ${whose} may${until}${on}`;
}

/** What each level lets someone do, in a few words. */
export const CAN: Record<Level, string> = { see: "can see", add: "can add to", edit: "can edit", share: "can share" };
/** The share form's choice that makes a group first. */
const NEW = "share:new-group";
const LEVEL_CHOICES: readonly (readonly [Level, string])[] = [
  ["see", "See"],
  ["add", "Add to"],
  ["edit", "Edit"],
  ["share", "Share"],
];

/** The panel's one line: who sees the item, in words. */
export function sayWho(w: Who): string {
  if (!w.enforced) return "Everyone on this map sees everything. Shares made here count once the map is shared with sign-in.";
  const roles = w.roles ?? [];
  if (!w.shared.length && !roles.length) return w.you === "share" ? "Only the map's owners see this." : `You ${CAN[w.you ?? "see"]} this.`;
  const n = w.shared.length;
  const r = roles.length;
  const parts = [
    n ? `${n === 1 ? "one" : n} ${n === 1 ? "person or group" : "people and groups"}` : "",
    r ? `${r === 1 ? "one role" : `${r} roles`}` : "",
  ].filter(Boolean);
  return `Shared with ${parts.join(" and ")}${w.you === "share" ? "" : ` you can know of. You ${CAN[w.you ?? "see"]} this`}.`;
}

/** A role's line in "Who can see this": "Approvers, for invoices under 10,000. You're in it." */
export function sayRole(r: NonNullable<Who["roles"]>[number]): string {
  return `${r.name}: ${r.words}.${r.yours ? " You're in it." : ""}`;
}

const STYLE = sheet(`
.sh { width:100%; border:1px solid var(--line); border-radius:var(--radius); padding:var(--space-3); display:flex; flex-direction:column; gap:var(--space-2); font-size:var(--text-s); }
.sh-head { display:flex; gap:var(--space-2); align-items:center; }
.sh-head span:first-child { font-weight:var(--bold); }
.sh-list { display:flex; flex-direction:column; }
.sh-row { display:flex; gap:var(--space-2); align-items:baseline; padding:var(--space-1) 0; border-top:1px solid var(--line); }
.sh-row:first-child { border-top:0; }
.sh-name { flex:0 0 auto; max-width:50%; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.sh-row > .sh-dim { flex:1 1 auto; min-width:0; }
.sh-dim { color:var(--dim); }
.sh-row .ui-btn { margin-left:auto; }
.sh select { font:inherit; background:var(--control); border:1px solid var(--control-line); color:var(--control-fg); border-radius:var(--radius); padding:var(--space-1) var(--space-2); }
.sh-said { color:var(--dim); display:flex; gap:var(--space-2); align-items:baseline; }
.sh-no { color:var(--failed); }
.sh-part { font-weight:var(--bold); margin-top:var(--space-2); }
.sh input[type=date], .sh input[type=text] { font:inherit; background:var(--control); border:1px solid var(--control-line); color:var(--control-fg); border-radius:var(--radius); padding:var(--space-1) var(--space-2); }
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
      const [title, setTitle] = useState("");
      const [member, setMember] = useState<Id>("");
      const [lendCan, setLendCan] = useState<Level>("edit");
      const [until, setUntil] = useState("");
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
        let target = to;
        let named = nameOf(to);
        if (to === NEW) {
          const made = await call("share.group", { title: title.trim() }, `Make the group ${title.trim()}`);
          if (!made.ok) return done(made, "");
          target = (made.output as { group: Id }).group;
          named = title.trim();
        }
        const out = await call("share.grant", { item: id, to: target, can }, `Share it with ${named}, who ${CAN[can]} it`);
        done(out, `Shared with ${named}, who ${CAN[can]} it.`);
        if (out.ok) {
          setTo("");
          setTitle("");
        }
      };
      const join = async () => {
        const out = await call("share.join", { actor: member, group: id }, `Add ${nameOf(member)} to the group`);
        done(out, `${nameOf(member)} is in the group now: what is shared with it is shared with them.`);
        if (out.ok) setMember("");
      };
      const lend = async () => {
        const out = await call("share.act_for", { agent: id, can: lendCan, ...(until ? { until } : {}) }, "Let this agent work with my rights");
        done(out, `It works for you now: it ${sayLent({ can: lendCan, ...(until ? { until } : {}) }, "you")}.`);
        if (out.ok) setUntil("");
      };
      // A role is joined as a group is: its page lists its members.
      const isGroup = who.kind === "group" || who.kind === "role";
      const isAgent = who.kind === "agent";
      const ready = !!to && (to !== NEW || !!title.trim());
      const remove = async (s: Who["shared"][number]) =>
        done(await call("share.revoke", { link: s.link }, `Stop sharing it with ${s.name}`), `The share with ${s.name} is gone: from now on they don't see it from here.`);
      const unjoin = async (x: NonNullable<Who["members"]>[number]) =>
        done(await call("share.revoke", { link: x.link }, `Take ${x.name} out of the group`), x.mine ? "You left the group." : `${x.name} is out of the group.`);
      const takeBack = async (x: NonNullable<Who["lent"]>[number]) =>
        done(await call("share.revoke", { link: x.link }, `Take back the rights lent by ${x.name}`), `It no longer works with ${x.mine ? "your" : `${x.name}'s`} rights.`);
      const inGroup = new Set((who.members ?? []).map((x) => x.id));
      const joinable = (who.choices ?? []).filter((c) => c.id !== id && !inGroup.has(c.id));
      return html`<div class="sh">
        ${head}
        <div>${sayWho(who)}</div>
        ${isGroup &&
        html`<div class="sh-part">Members</div>
          ${who.members!.length
            ? html`<div class="sh-list">
                ${who.members!.map(
                  (x) => html`<div class="sh-row">
                    <span class="sh-name" title=${x.id}>${x.mine ? "You" : x.name}</span>
                    ${mine || x.mine ? html`<${Button} link onClick=${() => unjoin(x)}>${x.mine ? "Leave" : "Remove"}</${Button}>` : null}
                  </div>`,
                )}
              </div>`
            : html`<div class="sh-dim">No one is in it yet.</div>`}
          ${mine &&
          (joinable.length
            ? html`<${Field} label="Add to the group">${(fid: string) => html`<select id=${fid} value=${member} onChange=${(e: Event) => setMember((e.target as HTMLSelectElement).value)}>
                  <option value="">Choose a person or agent</option>
                  ${joinable.map((c) => html`<option value=${c.id}>${c.name}${c.kind === "group" ? " (group)" : c.kind === "agent" ? " (agent)" : ""}</option>`)}
                </select>`}</${Field}>
                <div class="sh-head"><${Button} primary disabled=${!member} onClick=${join}>Add to group</${Button}>${!member && html`<span class="sh-dim">Choose who first.</span>`}</div>`
            : html`<div class="sh-dim">Everyone on this map is in it.</div>`)}`}
        ${isAgent &&
        html`<div class="sh-part">Works for</div>
          ${who.lent!.length
            ? html`<div class="sh-list">
                ${who.lent!.map(
                  (x) => html`<div class="sh-row">
                    <span class="sh-name" title=${x.to}>${x.mine ? "You" : x.name}</span>
                    <span class="sh-dim">${sayLent(x, x.mine ? "you" : "they")}</span>
                    ${mine || x.mine ? html`<${Button} link onClick=${() => takeBack(x)}>Take back</${Button}>` : null}
                  </div>`,
                )}
              </div>`
            : html`<div class="sh-dim">No one: it sees only what is shared with it.</div>`}
          ${!(who.lent ?? []).some((x) => x.mine) &&
          html`<${Field} label="It" hint="What you may do, it may do too, no more.">${(fid: string) => html`<${Choice} id=${fid} options=${LEVEL_CHOICES} value=${lendCan} onPick=${setLendCan} />`}</${Field}>
            <${Field} label="Until" hint="Leave it empty to keep it until you take it back.">${(fid: string) => html`<input id=${fid} type="date" value=${until} onInput=${(e: Event) => setUntil((e.target as HTMLInputElement).value)} />`}</${Field}>
            <div class="sh-head"><${Button} primary onClick=${lend}>Lend my rights</${Button}></div>`}`}
        ${(isGroup || isAgent) && html`<div class="sh-part">Shared with</div>`}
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
        ${(who.roles ?? []).length > 0 &&
        html`<div class="sh-part">Through roles</div>
          <div class="sh-list">
            ${who.roles!.map(
              (r) => html`<div class="sh-row">
                <span class="sh-name" title=${r.role}>${r.name}</span>
                <span class="sh-dim">${r.words}${r.yours ? ". You're in it" : ""}</span>
              </div>`,
            )}
          </div>
          <div class="sh-dim">Roles are changed in Roles and rules.</div>`}
        ${mine && who.choices && !who.choices.length
          ? html`<div class="sh-dim">No people or groups on this map yet. People are added when they are invited to sign in.</div>`
          : mine && who.choices
          ? html`<${Field} label="Share with" hint="They see it and everything part of it.">${(fid: string) => html`<select id=${fid} value=${to} onChange=${(e: Event) => setTo((e.target as HTMLSelectElement).value)}>
              <option value="">Choose a person or group</option>
              ${who.choices!.map((c) => html`<option value=${c.id}>${c.name}${c.kind === "group" ? " (group)" : c.kind === "agent" ? " (agent)" : ""}</option>`)}
              <option value=${NEW}>A new group…</option>
            </select>`}</${Field}>
            ${to === NEW &&
            html`<${Field} label="Group name">${(fid: string) => html`<input id=${fid} type="text" value=${title} placeholder="Advisors" onInput=${(e: Event) => setTitle((e.target as HTMLInputElement).value)} />`}</${Field}>`}
            <${Field} label="They">${(fid: string) => html`<${Choice} id=${fid} options=${LEVEL_CHOICES} value=${can} onPick=${setCan} />`}</${Field}>
            <div class="sh-head"><${Button} primary=${!isGroup && !isAgent} disabled=${!ready} onClick=${grant}>${to === NEW ? "Make the group and share" : "Share"}</${Button}>${!ready && html`<span class="sh-dim">${to === NEW ? "Name the group first." : "Choose who first."}</span>`}</div>`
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
