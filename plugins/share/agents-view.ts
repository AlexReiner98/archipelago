/**
 * The share plugin, page side: the view "Your agents" (center). The AI
 * clients and other agents that work with the person's rights on this map,
 * one row each: where it stands (Working, Ended, Stopped) and what it may
 * do, in words. Opened: what it may do and until when, saved with
 * `share.act_for` (the same lending, changed); Take back (`share.revoke`);
 * a stopped one is lent again with `share.act_for`. Each runs as the
 * person at the page and says what happened in the foot, with Undo.
 *
 * Reads `share.agents`: only the person's own agents.
 *
 * With none, it leads with `share-agents.empty`: how to connect one, filled by the
 * connect plugin while the map has had no run.
 *
 * Injects action.invoke, graph.watch, slot.declare, slot.fill, slot.read.
 */
import { h } from "preact";
import { useEffect, useState } from "preact/hooks";
import htm from "htm";
import type { ActionInvoke, Outcome } from "../../spec/action.ts";
import type { Id, Json } from "../../spec/common.ts";
import type { GraphWatch } from "../../spec/graph.ts";
import type { Level } from "../../spec/share.ts";
import type { SlotDeclare, SlotFill, SlotRead } from "../../spec/slot.ts";
import { sheet } from "../../spec/style.ts";
import { addUi, Button, Choice, Field, Notice, Page, Row, Status, Toast } from "../../sdk/ui.ts";
import type { Context, Plugin } from "../../runtime/core.ts";

const html: (s: TemplateStringsArray, ...v: unknown[]) => any = (htm as unknown as { bind(f: typeof h): any }).bind(h);

/** What `share.agents` answers: one agent each; one with no `link` lends nothing now. */
export interface Agents {
  agents: { id: Id; name: string; client?: string; link?: Id; can?: Level; until?: string; ended?: boolean; on?: number; on_ids?: Id[] }[];
}
type Agent = Agents["agents"][number];

/** A date as the person reads it; a bare date (2026-12-31) is that day where they are. */
const dayOf = (iso: string) => {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  return (d ? new Date(Number(d[1]), Number(d[2]) - 1, Number(d[3])) : new Date(iso)).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
};

const DOES: Record<Level, string> = {
  see: "Sees what you may",
  add: "Sees what you may, and adds to it",
  edit: "Sees and changes what you may, and shares nothing",
  share: "Does what you may, sharing included",
};

/** What an agent may do, in words: "Sees what you may, on 2 items and what is in them, until 31 Dec 2026". */
export function sayAgent(a: Agent): string {
  if (!a.link) return "Works for no one: you took your rights back";
  if (a.ended && a.until) return `Worked for you until ${dayOf(a.until)}`;
  const on = a.on ? `, on ${a.on === 1 ? "one item and what is in it" : `${a.on} items and what is in them`}` : "";
  const until = a.until ? `, until ${dayOf(a.until)}` : "";
  return `${DOES[a.can ?? "share"]}${on}${until}`;
}

const stateOf = (a: Agent) => (!a.link ? "Stopped" : a.ended ? "Ended" : "Working");

const LEVEL_CHOICES: readonly (readonly [Level, string])[] = [
  ["see", "See"],
  ["add", "Add to"],
  ["edit", "Edit"],
  ["share", "Everything"],
];

const STYLE = sheet(`
.ag h2 { font-size:calc(var(--text-l) + 6px); letter-spacing:-0.015em; font-weight:var(--bold); margin:var(--space-3) 0 var(--space-2); }
.ag-lead { color:var(--dim); margin:0 0 var(--space-5); max-width:65ch; line-height:var(--leading); }
.ag-dim { color:var(--dim); }
.ag-no { color:var(--failed); }
.ag input[type=date] { font:inherit; background:var(--control); border:1px solid var(--control-line); color:var(--control-fg); border-radius:var(--radius); padding:var(--space-1) var(--space-2); }
`);

const view: Plugin = {
  id: "share-agents",
  about: "The agents that work with your rights: what each may do, narrowed or taken back.",
  category: "system",
  inject: ["action.invoke", "graph.watch", "slot.declare", "slot.fill", "slot.read"],
  apply(ctx: Context) {
    const invoke = ctx.get<ActionInvoke>("action.invoke");
    const watch = ctx.get<GraphWatch>("graph.watch");
    const call = (action: string, input: Json, reason: string): Promise<Outcome> =>
      invoke.invoke({ action, input, authority: { of: "human", basis: "chosen in Your agents" }, reason });
    ctx.get<SlotDeclare>("slot.declare").declare({ name: "share-agents.empty", merge: "many", doc: "Your agents with none: how to connect one." });
    const { Slot } = ctx.get<SlotRead>("slot.read");

    const View = () => {
      const [list, setList] = useState<Agents | string | undefined>();
      const [open, setOpen] = useState<Id | undefined>();
      const [can, setCan] = useState<Level>("share");
      const [until, setUntil] = useState("");
      const [said, setSaid] = useState<{ text: string; undo?: string; bad?: boolean } | undefined>();
      const [n, again] = useState(0);
      useEffect(() => {
        let gone = false;
        void call("share.agents", {}, "Show the agents that work for me")
          .then((out) => !gone && setList(out.ok ? (out.output as unknown as Agents) : out.refused.message))
          .catch(() => !gone && setList("Your agents couldn't be read: the server didn't answer. Try again."));
        return () => void (gone = true);
      }, [n]);
      // Read again when the map changes: an agent's first call lends it your rights.
      useEffect(() => {
        let t: ReturnType<typeof setTimeout> | undefined;
        const stop = watch.watch({}, () => {
          clearTimeout(t);
          t = setTimeout(() => again((x) => x + 1), 300);
        });
        return () => (clearTimeout(t), stop());
      }, []);

      const done = (out: Outcome, text: string) => {
        if (!out.ok) return setSaid({ text: out.refused.message, bad: true });
        setSaid({ text, ...(out.committed ? { undo: out.committed.id } : {}) });
        again((x) => x + 1);
      };
      const undo = async (change: string) => {
        const out = await call("history.undo", { change }, "Take back the change just made in Your agents");
        setSaid(out.ok ? { text: "Taken back." } : { text: out.refused.message, bad: true });
        again((x) => x + 1);
      };
      const toggle = (a: Agent) => {
        if (open === a.id) return setOpen(undefined);
        setOpen(a.id);
        setCan(a.link ? (a.can ?? "share") : "edit");
        setUntil(a.until && !a.ended ? a.until.slice(0, 10) : "");
      };

      const head = html`<h2>Your agents</h2>`;
      const foot = said && html`<${Toast} bad=${said.bad} onClose=${() => setSaid(undefined)}><span>${said.text}</span>${said.undo ? html`<${Button} link onClick=${() => undo(said.undo!)}>Undo</${Button}>` : null}</${Toast}>`;
      if (list === undefined) return html`<${Page}><div class="ag">${head}<p class="ag-lead">Looking…</p></div></${Page}>`;
      if (typeof list === "string") return html`<${Page}><div class="ag">${head}<${Notice} bad>${list}</${Notice}></div>${foot}</${Page}>`;

      /** What the person calls it: the client's name, else the agent's title. */
      const nameOf = (a: Agent) => a.client ?? a.name;
      const save = async (a: Agent) => {
        const lending = { can, ...(until ? { until } : {}), ...(a.on_ids?.length ? { on: a.on_ids } : {}) };
        const out = await call("share.act_for", { agent: a.id, ...lending } as unknown as Json, a.link ? `Change what ${nameOf(a)} may do` : `Lend my rights to ${nameOf(a)} again`);
        done(out, `${nameOf(a)}: ${sayAgent({ ...a, link: a.link ?? "new", can, ended: false, ...(until ? { until } : { until: undefined }) }).toLowerCase()}.`);
        if (out.ok) setOpen(undefined);
      };
      const takeBack = async (a: Agent) => {
        done(await call("share.revoke", { link: a.link! }, `Take my rights back from ${nameOf(a)}`), `${nameOf(a)} works for no one now. Its next session gets nothing until you lend your rights again.`);
        setOpen(undefined);
      };

      // Working first, then ended, then stopped: what still acts for the person leads.
      const order = { Working: 0, Ended: 1, Stopped: 2 } as const;
      const agents = [...list.agents].sort((a, b) => order[stateOf(a)] - order[stateOf(b)]);
      const working = agents.filter((a) => stateOf(a) === "Working").length;
      return html`<${Page}><div class="ag">
        ${head}
        <p class="ag-lead">The AI clients and agents that work with your rights on this map. Each may do what you may, never more, and only as much as you let it.</p>
        ${agents.length
          ? html`<p class="ag-dim">${working === 1 ? "One works" : working ? `${working} work` : "None works"} for you now.</p>
            <div class="ui-list">${agents.map((a) => {
              const st = stateOf(a);
              return html`<${Row} key=${a.id}
                status=${html`<${Status} tone=${st === "Working" ? "done" : "off"}>${st}</${Status}>`}
                title=${html`<span title=${a.id}>${nameOf(a)}</span>`}
                detail=${sayAgent(a)}
                wide
                open=${open === a.id}
                onToggle=${() => toggle(a)}>
                <${Field} label="It may" hint="What you may do, it may do too, no more. Everything includes sharing your items with others.">${(fid: string) => html`<${Choice} id=${fid} options=${LEVEL_CHOICES} value=${can} onPick=${setCan} />`}</${Field}>
                <${Field} label="Until" hint="Leave it empty to keep it until you take it back.">${(fid: string) => html`<input id=${fid} type="date" value=${until} onInput=${(e: Event) => setUntil((e.target as HTMLInputElement).value)} />`}</${Field}>
                ${a.on ? html`<div class="ag-dim">It stays on the ${a.on === 1 ? "one item" : `${a.on} items`} you lent it.</div>` : null}
                <div class="ui-actions">
                  <${Button} primary onClick=${() => save(a)}>${a.link ? "Save" : "Lend my rights again"}</${Button}>
                  ${a.link ? html`<${Button} onClick=${() => takeBack(a)}>Take back</${Button}>` : null}
                </div>
              </${Row}>`;
            })}</div>`
          : html`<p class="ag-lead">No agent works for you yet. When you connect your AI to this map, it shows here after its first call, with your rights.</p><${Slot} name="share-agents.empty" />`}
      </div>${foot}</${Page}>`;
    };

    addUi(ctx);
    ctx.effect(() => {
      const style = document.createElement("style");
      style.textContent = STYLE;
      document.head.append(style);
      return () => style.remove();
    });
    ctx.get<SlotFill>("slot.fill").fill({ slot: "center", name: "agents", title: "Your agents", view: View });
  },
};

export default view;
