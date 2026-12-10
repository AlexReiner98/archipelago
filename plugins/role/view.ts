/**
 * The role plugin, page side: the view "Roles and rules" (center). Roles
 * give the people in them what they may see and do, under conditions;
 * rules refuse a change, in the words they say. Each role is a row: who is
 * in it and what it grants, in words; opened, its grants and members, each
 * with Remove, and forms to add a grant or a person. Each rule is a row:
 * its words, what it applies to and when; opened, Stop or Start again. A
 * form makes a role, or a rule. Each change runs as the person at the
 * page and says what happened in the foot, with Undo.
 *
 * Reads `share.roles` (the roles the person sees, whether they may change
 * them) and `rule.list` (admins and owners only). Owners and admins change
 * them; anyone else sees the roles they are in.
 *
 * Injects action.invoke, graph.watch, types.read, slot.fill.
 */
import { h } from "preact";
import { useEffect, useState } from "preact/hooks";
import htm from "htm";
import type { ActionInfo, ActionInvoke, ActionList, Outcome } from "../../spec/action.ts";
import type { Id, Json } from "../../spec/common.ts";
import type { GraphWatch } from "../../spec/graph.ts";
import { LEVELS, OPS, type Grant, type Level, type Op, type When } from "../../spec/share.ts";
import type { SlotFill } from "../../spec/slot.ts";
import { sheet } from "../../spec/style.ts";
import type { TypesRead } from "../../spec/types.ts";
import { addUi, Button, Choice, Field, Notice, Page, Row, Status, Tabs, Toast } from "../../sdk/ui.ts";
import type { Context, Plugin } from "../../runtime/core.ts";

const html: (s: TemplateStringsArray, ...v: unknown[]) => any = (htm as unknown as { bind(f: typeof h): any }).bind(h);

/** What `share.roles` answers. */
export interface Roles {
  may: boolean;
  roles: { id: Id; name: string; admin: boolean; grants: (Grant & { words: string })[]; members: { link: Id; id: Id; name: string; you: boolean }[] }[];
  people: { id: Id; name: string; kind: string }[];
}
/** What `rule.list` answers. */
export interface Rules {
  rules: { id: Id; says: string; applies: string; on?: Json; when: When; words: string; stopped: boolean }[];
}

/** A role's people, in a few words: "Ari, Lee and 3 more". */
export function sayMembers(names: string[]): string {
  if (!names.length) return "No one yet";
  if (names.length <= 3) return names.length === 1 ? names[0]! : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  return `${names.slice(0, 2).join(", ")} and ${names.length - 2} more`;
}

/** A value typed in a form, as a condition holds it: a number, a list for "one of", else the words. */
export function valueOf(text: string, op: Op): Json {
  const t = text.trim();
  if (op === "in" && !t.startsWith("$")) return t.split(",").map((x) => valueOf(x, "=")).filter((x) => x !== "");
  return t !== "" && !Number.isNaN(Number(t)) ? Number(t) : t;
}

/** A condition of one test from a form, or none when its field is empty. */
export function whenOf(field: string, op: Op, value: string): When | undefined {
  const f = field.trim();
  if (!f) return undefined;
  return { [f]: op === "=" ? valueOf(value, op) : { [op]: valueOf(value, op) } };
}

const OP_WORDS: Record<Op, string> = { "=": "is", "!=": "isn't", "<": "under", "<=": "at most", ">": "over", ">=": "at least", in: "one of" };
const LEVEL_CHOICES = [...LEVELS.map((l) => [l, { see: "See", add: "Add to", edit: "Edit", share: "Share" }[l]] as const), ["action", "Run an action"] as const] as const;

const STYLE = sheet(`
.rr h2 { font-size:calc(var(--text-l) + 6px); letter-spacing:-0.015em; font-weight:var(--bold); margin:var(--space-3) 0 var(--space-2); }
.rr-lead { color:var(--dim); margin:0 0 var(--space-5); max-width:65ch; line-height:var(--leading); }
.rr-dim { color:var(--dim); }
.rr-part { font-weight:var(--bold); margin:var(--space-4) 0 var(--space-2); }
.rr-part:first-child { margin-top:0; }
.rr-line { display:flex; gap:var(--space-3); align-items:baseline; padding:var(--space-1) 0; border-top:1px solid var(--line); }
.rr-line:first-of-type { border-top:0; }
.rr-line > span:first-child { flex:1 1 auto; min-width:0; }
.rr-when { display:grid; grid-template-columns:minmax(0, 1fr) auto minmax(0, 1fr); gap:var(--space-2); }
.rr input[type=text], .rr select { font:inherit; background:var(--control); border:1px solid var(--control-line); color:var(--control-fg); border-radius:var(--radius); padding:var(--space-1) var(--space-2); min-width:0; }
.rr-new { margin-top:var(--space-5); }
.rr-no { color:var(--failed); }
`);

const view: Plugin = {
  id: "role",
  about: "Make roles and rules, and see who is in each.",
  category: "system",
  inject: ["action.invoke", "action.list", "graph.watch", "types.read", "slot.fill"],
  apply(ctx: Context) {
    const invoke = ctx.get<ActionInvoke>("action.invoke");
    const watch = ctx.get<GraphWatch>("graph.watch");
    const types = ctx.get<TypesRead>("types.read");
    const call = (action: string, input: Json, reason: string): Promise<Outcome> =>
      invoke.invoke({ action, input, authority: { of: "human", basis: "chosen in Roles and rules" }, reason });

    const actions = ctx.get<ActionList>("action.list");

    /**
     * An action as a choice in words, grouped by the plugin that declared it: each plugin's "Anything in …" first
     * (`plugin.*`), then its actions by title. The name stays the value, never the words shown (guide/ui.md).
     */
    const ActionPick = ({ id, value, none, set }: { id: string; value: string; none: string; set: (v: string) => void }) => {
      const [, tick] = useState(0);
      useEffect(() => actions.watch(() => tick((x) => x + 1)) as () => void, []);
      const by = new Map<string, ActionInfo[]>();
      for (const a of actions.list()) by.set(a.plugin, [...(by.get(a.plugin) ?? []), a]);
      const named = (p: string) => p.charAt(0).toUpperCase() + p.slice(1).replace(/[-_]+/g, " ");
      return html`<select id=${id} value=${value} onChange=${(e: Event) => set((e.target as HTMLSelectElement).value)}>
        <option value="">${none}</option>
        ${[...by]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(
            ([p, list]) => html`<optgroup key=${p} label=${named(p)}>
              <option value=${`${p}.*`}>Anything in ${named(p)}</option>
              ${list.sort((a, b) => a.title.localeCompare(b.title)).map((a) => html`<option key=${a.name} value=${a.name}>${a.title}</option>`)}
            </optgroup>`,
          )}
      </select>`;
    };

    /** The kinds of item a grant or a rule may be on. */
    const kinds = () => types.all().types.map((t) => t.name).sort();

    /** The when of a form: a field, a test, a value. */
    const WhenField = ({ field, op, value, set }: { field: string; op: Op; value: string; set: (f: string, o: Op, v: string) => void }) =>
      html`<${Field} label="When" hint="Leave the field empty for always.">${(id: string) => html`<div class="rr-when">
        <input id=${id} type="text" placeholder="amount" value=${field} onInput=${(e: Event) => set((e.target as HTMLInputElement).value, op, value)} />
        <select value=${op} onChange=${(e: Event) => set(field, (e.target as HTMLSelectElement).value as Op, value)}>${OPS.map((o) => html`<option value=${o}>${OP_WORDS[o]}</option>`)}</select>
        <input type="text" placeholder="10000" value=${value} onInput=${(e: Event) => set(field, op, (e.target as HTMLInputElement).value)} />
      </div>`}</${Field}>`;

    const View = () => {
      const [tab, setTab] = useState<"roles" | "rules">("roles");
      const [roles, setRoles] = useState<Roles | string | undefined>();
      const [rules, setRules] = useState<Rules | string | undefined>();
      const [open, setOpen] = useState<Id | undefined>();
      const [said, setSaid] = useState<{ text: string; undo?: string; bad?: boolean } | undefined>();
      const [n, again] = useState(0);
      // The forms: a new role; a grant and a member for the open role; a new rule.
      const [name, setName] = useState("");
      const [can, setCan] = useState<Level | "action">("see");
      const [action, setAction] = useState("");
      const [kind, setKind] = useState("");
      const [w, setW] = useState<{ field: string; op: Op; value: string }>({ field: "", op: "<", value: "" });
      const [who, setWho] = useState<Id>("");
      const [says, setSays] = useState("");
      const [applies, setApplies] = useState("");
      const [ruleKind, setRuleKind] = useState("");
      const [rw, setRw] = useState<{ field: string; op: Op; value: string }>({ field: "", op: ">=", value: "" });

      useEffect(() => {
        let gone = false;
        void call("share.roles", {}, "Show the roles")
          .then((out) => !gone && setRoles(out.ok ? (out.output as unknown as Roles) : out.refused.message))
          .catch(() => !gone && setRoles("The roles couldn't be read: the server didn't answer. Try again."));
        void call("rule.list", {}, "Show the rules")
          .then((out) => !gone && setRules(out.ok ? (out.output as unknown as Rules) : "Only the map's owners and admins see its rules. A rule that stops you says why, in its words."))
          .catch(() => !gone && setRules("The rules couldn't be read: the server didn't answer. Try again."));
        return () => void (gone = true);
      }, [n]);
      // Read again when the map changes: a role or a rule may have.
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
        const out = await call("history.undo", { change }, "Take back the change just made in Roles and rules");
        setSaid(out.ok ? { text: "Taken back." } : { text: out.refused.message, bad: true });
        again((x) => x + 1);
      };

      const head = html`<h2>Roles and rules</h2>`;
      const foot = said && html`<${Toast} bad=${said.bad} onClose=${() => setSaid(undefined)}><span>${said.text}</span>${said.undo ? html`<${Button} link onClick=${() => undo(said.undo!)}>Undo</${Button}>` : null}</${Toast}>`;
      if (roles === undefined) return html`<${Page}><div class="rr">${head}<p class="rr-lead">Looking…</p></div></${Page}>`;
      if (typeof roles === "string") return html`<${Page}><div class="rr">${head}<${Notice} bad>${roles}</${Notice}></div></${Page}>`;
      const may = roles.may;

      const makeRole = async () => {
        const out = await call("role.make", { title: name.trim() }, `Make the role ${name.trim()}`);
        done(out, `${name.trim()} is made. Open it to say what it grants, and who is in it.`);
        if (out.ok) {
          setName("");
          setOpen((out.output as { role: Id }).role);
        }
      };
      const grant = async (r: Roles["roles"][number]) => {
        const when = whenOf(w.field, w.op, w.value);
        const input = { role: r.id, can: can === "action" ? action.trim() : can, ...(kind ? { on: { kind } } : {}), ...(when ? { when } : {}) };
        const out = await call("role.grant", input as unknown as Json, `Give ${r.name} a grant`);
        done(out, `${r.name} grants it now.`);
        if (out.ok) setW({ field: "", op: "<", value: "" });
      };
      const ungrant = async (r: Roles["roles"][number], i: number) => done(await call("role.ungrant", { role: r.id, grant: i }, `Take a grant from ${r.name}`), `${r.name} no longer grants it.`);
      const join = async (r: Roles["roles"][number]) => {
        const p = roles.people.find((x) => x.id === who);
        done(await call("role.join", { actor: who, role: r.id }, `Add ${p?.name ?? who} to ${r.name}`), `${p?.name ?? who} is in ${r.name} now, with what it grants.`);
        setWho("");
      };
      const leave = async (r: Roles["roles"][number], m: Roles["roles"][number]["members"][number]) =>
        done(await call("role.leave", { actor: m.id, role: r.id }, `Take ${m.name} out of ${r.name}`), `${m.name} is out of ${r.name}: what it granted is gone from now on.`);

      const grantReady = (can !== "action" || /^[a-z][\w-]*\.[\w.*-]+$/.test(action.trim())) && (can === "action" || !!kind);
      const RoleBody = ({ r }: { r: Roles["roles"][number] }) => {
        const inIt = new Set(r.members.map((m) => m.id));
        const joinable = roles.people.filter((p) => p.id !== r.id && !inIt.has(p.id));
        return html`<div>
          <div class="rr-part">What it grants</div>
          ${r.grants.length ? r.grants.map((g, i) => html`<div class="rr-line"><span>${g.words}</span>${may && !r.admin ? html`<${Button} link onClick=${() => ungrant(r, i)}>Remove</${Button}>` : null}</div>`) : html`<div class="rr-dim">Nothing yet.</div>`}
          ${r.admin && html`<div class="rr-dim">The admin role's grants stay as they are. To give admins more, make another role and add them to it.</div>`}
          ${may &&
          html`<${Field} label="They">${(id: string) => html`<${Choice} id=${id} options=${LEVEL_CHOICES} value=${can} onPick=${setCan} />`}</${Field}>
            ${can === "action" && html`<${Field} label="Action">${(id: string) => html`<${ActionPick} id=${id} value=${action} none="Choose an action" set=${setAction} />`}</${Field}>`}
            <${Field} label="On" hint=${can === "action" ? "Leave it on any item to let them run it anywhere." : "Which kind of item."}>${(id: string) => html`<select id=${id} value=${kind} onChange=${(e: Event) => setKind((e.target as HTMLSelectElement).value)}>
              <option value="">${can === "action" ? "Any item" : "Choose a kind"}</option>
              ${kinds().map((k) => html`<option value=${k}>${k}</option>`)}
            </select>`}</${Field}>
            <${WhenField} ...${w} set=${(field: string, op: Op, value: string) => setW({ field, op, value })} />
            <div class="ui-actions"><${Button} why=${grantReady ? undefined : can === "action" ? "Choose the action first." : "Choose a kind first."} onClick=${() => grant(r)}>Add the grant</${Button}></div>`}
          <div class="rr-part">Who is in it</div>
          ${r.members.length ? r.members.map((m) => html`<div class="rr-line"><span title=${m.id}>${m.you ? "You" : m.name}</span>${may ? html`<${Button} link onClick=${() => leave(r, m)}>Remove</${Button}>` : null}</div>`) : html`<div class="rr-dim">No one yet.</div>`}
          ${may &&
          (joinable.length
            ? html`<${Field} label="Add someone">${(id: string) => html`<select id=${id} value=${who} onChange=${(e: Event) => setWho((e.target as HTMLSelectElement).value)}>
                  <option value="">Choose a person, agent, group or role</option>
                  ${joinable.map((p) => html`<option value=${p.id}>${p.name}${p.kind === "person" ? "" : ` (${p.kind})`}</option>`)}
                </select>`}</${Field}>
                <div class="ui-actions"><${Button} why=${who ? undefined : "Choose who first."} onClick=${() => join(r)}>Add to the role</${Button}></div>`
            : html`<div class="rr-dim">${r.members.length ? "Everyone you can see is in it." : "No one else is on the map yet: a person is, once something is shared with them or they sign in."}</div>`)}
        </div>`;
      };

      const rolesTab = html`
        <p class="rr-lead">Roles give the people in them what they may see and do, under conditions you set.${may ? "" : " Only the map's owners and admins change them: these are the ones you are in."}</p>
        ${roles.roles.length
          ? html`<div class="ui-list">${roles.roles.map(
              (r) => html`<${Row} key=${r.id}
                status=${r.members.length ? html`<${Status} tone="done">In use</${Status}>` : html`<${Status} tone=${may ? "todo" : "off"}>No one yet</${Status}>`}
                title=${r.name}
                detail=${r.grants.length ? r.grants.map((g) => g.words).join("; ") : "Grants nothing yet"}
                answer=${sayMembers(r.members.map((m) => (m.you ? "You" : m.name)))}
                open=${open === r.id}
                onToggle=${() => setOpen(open === r.id ? undefined : r.id)}>
                <${RoleBody} r=${r} />
              </${Row}>`,
            )}</div>`
          : html`<p class="rr-lead">${may ? "No roles yet. Make one below: say what it grants, then add people to it." : "You are in no role."}</p>`}
        ${may &&
        html`<div class="rr-new"><${Field} label="A new role" hint="A name for what its people do: Approvers, Advisors.">${(id: string) => html`<input id=${id} type="text" value=${name} placeholder="Approvers" onInput=${(e: Event) => setName((e.target as HTMLInputElement).value)} />`}</${Field}>
          <div class="ui-actions"><${Button} primary why=${name.trim() ? undefined : "Name it first."} onClick=${makeRole}>Make the role</${Button}></div></div>`}`;

      const ruleList = typeof rules === "object" ? rules.rules : [];
      const makeRule = async () => {
        const when = whenOf(rw.field, rw.op, rw.value) ?? {};
        const out = await call("rule.make", { says: says.trim(), applies: applies.trim() || "*", ...(ruleKind ? { on: { kind: ruleKind } } : {}), when } as unknown as Json, `Make the rule: ${says.trim()}`);
        done(out, `The rule is on: “${says.trim()}”`);
        if (out.ok) {
          setSays("");
          setApplies("");
          setRuleKind("");
          setRw({ field: "", op: ">=", value: "" });
        }
      };
      const ruleReady = !!says.trim() && (!applies.trim() || applies.trim() === "*" || /^[a-z][\w-]*\.[\w.*-]+$/.test(applies.trim()));
      const rulesTab = html`
        <p class="rr-lead">Rules refuse a change, in the words they say, whoever makes it: the map's owners too.</p>
        ${typeof rules === "string"
          ? html`<p class="rr-lead">${rules}</p>`
          : rules === undefined
          ? html`<p class="rr-lead">Looking…</p>`
          : ruleList.length
          ? html`<div class="ui-list">${ruleList.map(
              (r) => html`<${Row} key=${r.id}
                status=${r.stopped ? html`<${Status} tone="off">Stopped</${Status}>` : html`<${Status} tone="check">On</${Status}>`}
                title=${r.says}
                detail=${r.words}
                wide
                open=${open === r.id}
                onToggle=${() => setOpen(open === r.id ? undefined : r.id)}>
                <div class="rr-dim">${r.words}.</div>
                <div class="ui-actions">${r.stopped
                  ? html`<${Button} onClick=${async () => done(await call("rule.start", { rule: r.id }, `Start the rule again: ${r.says}`), "The rule is on again.")}>Start again</${Button}>`
                  : html`<${Button} onClick=${async () => done(await call("rule.stop", { rule: r.id }, `Stop the rule: ${r.says}`), "The rule is stopped: it refuses nothing now.")}>Stop it</${Button}>`}</div>
              </${Row}>`,
            )}</div>`
          : html`<p class="rr-lead">No rules yet. Make one below.</p>`}
        ${typeof rules === "object" &&
        html`<div class="rr-new">
          <${Field} label="It says" hint="What a person is told when it stops them.">${(id: string) => html`<input id=${id} type="text" value=${says} placeholder="An invoice over 10,000 needs two approvals." onInput=${(e: Event) => setSays((e.target as HTMLInputElement).value)} />`}</${Field}>
          <${Field} label="It stops">${(id: string) => html`<${ActionPick} id=${id} value=${applies} none="Any change" set=${setApplies} />`}</${Field}>
          <${Field} label="On">${(id: string) => html`<select id=${id} value=${ruleKind} onChange=${(e: Event) => setRuleKind((e.target as HTMLSelectElement).value)}>
            <option value="">Any item</option>
            ${kinds().map((k) => html`<option value=${k}>${k}</option>`)}
          </select>`}</${Field}>
          <${WhenField} ...${rw} set=${(field: string, op: Op, value: string) => setRw({ field, op, value })} />
          <div class="ui-actions"><${Button} primary why=${ruleReady ? undefined : "Say what it tells people first."} onClick=${makeRule}>Make the rule</${Button}></div>
        </div>`}`;

      return html`<${Page}><div class="rr">
        ${head}
        <${Tabs} items=${[["roles", `Roles (${roles.roles.length})`], ["rules", `Rules${ruleList.length ? ` (${ruleList.filter((r) => !r.stopped).length} on)` : ""}`]]} value=${tab} onPick=${(t: "roles" | "rules") => (setTab(t), setOpen(undefined))} />
        ${tab === "roles" ? rolesTab : rulesTab}
      </div>${foot}</${Page}>`;
    };

    addUi(ctx);
    ctx.effect(() => {
      const style = document.createElement("style");
      style.textContent = STYLE;
      document.head.append(style);
      return () => style.remove();
    });
    ctx.get<SlotFill>("slot.fill").fill({ slot: "center", name: "roles", title: "Roles and rules", view: View });
  },
};

export default view;
