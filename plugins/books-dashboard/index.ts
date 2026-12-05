/**
 * The books dashboard, server side: conversations about a figure. The
 * figures themselves are worked out on the page from the books' items
 * (figures.ts) and written nowhere; what this half keeps is what people say
 * about them.
 *
 * Two flavours, on trial (spec/types.md, "Fitting a new idea"):
 * `books_talk`, a question about one figure (`figure` is its key, `shown`
 * what it read when asked), linked `about` the items behind it; and
 * `books_note`, a reply, `part_of` its talk. Settling a talk decides the
 * question, with its outcome. Each action is one change set that
 * history.undo takes back; nothing is deleted.
 *
 * Actions: books-dashboard.ask, books-dashboard.reply, books-dashboard.settle.
 */
import type { ActionContext, ActionRegister } from "../../spec/action.ts";
import type { Fact } from "../../spec/changeset.ts";
import type { Id, Json } from "../../spec/common.ts";
import { Refused } from "../../spec/common.ts";
import type { GraphRead, Item } from "../../spec/graph.ts";
import type { FieldDef, TypesDefine } from "../../spec/types.ts";
import type { Context, Plugin } from "../../runtime/core.ts";
import { newId } from "../items/index.ts";

import { NOTE, TALK } from "./figures.ts";

export { NOTE, TALK };
/** At most this many items a talk is linked about: the figure's key finds the rest. */
export const ABOUT_MAX = 50;

const text = (doc: string): FieldDef => ({ kind: "text", doc });

export const FLAVOURS = [
  {
    name: TALK,
    base: "question",
    doc: "A conversation about one figure of the books dashboard. Open until settled (decided, with its outcome).",
    fields: {
      figure: text("Which figure: its key, `<chart>:<what>` (`out:2026-03`, `kind:Software`)."),
      shown: text("What the figure read when the question was asked, in words (“$4,210.00 · money out · March 2026”)."),
      asked: text("The question, whole (the title is its first line)."),
      by: text("Who asked: the actor's id."),
    },
  },
  {
    name: NOTE,
    base: "record",
    doc: "A reply in a conversation about a figure, part_of its talk.",
    fields: {
      text: text("What was said, whole."),
      talk: { kind: "id", doc: "The conversation it is in (also its part_of link)." } as FieldDef,
      by: text("Who said it: the actor's id."),
    },
  },
];

const refuse = (code: string, message: string): never => {
  throw new Refused({ code: `books-dashboard.${code}`, message, by: { plugin: "books-dashboard" } });
};

/** A new item's facts. */
function make(type: string, title: string, fields: Record<string, Json | undefined>): { id: Id; facts: Fact[] } {
  const id = newId();
  const facts: Fact[] = [];
  for (const [k, v] of Object.entries({ type, title, ...fields })) if (v !== undefined && v !== null) facts.push(["+", id, k, v]);
  return { id, facts };
}
function link(kind: string, from: Id, to: Id): Fact[] {
  const id = newId();
  return [["+", id, "type", kind], ["+", id, "from", from], ["+", id, "to", to]];
}
/** Facts that set fields on an item as it is now; `null` clears. */
function set(item: Item, fields: Record<string, Json | null | undefined>): Fact[] {
  const facts: Fact[] = [];
  for (const [k, v] of Object.entries(fields)) {
    if (v === undefined) continue;
    const old = item.fields[k];
    if (JSON.stringify(old) === JSON.stringify(v ?? undefined)) continue;
    if (old !== undefined) facts.push(["-", item.id, k, old]);
    if (v !== null) facts.push(["+", item.id, k, v]);
  }
  return facts;
}

/** A title from what was said: its first line, cut at a word near 80 characters. */
export function titleOf(said: string): string {
  const line = said.trim().split(/\r?\n/)[0]!.trim();
  if (line.length <= 80) return line;
  const cut = line.slice(0, 80);
  const at = cut.lastIndexOf(" ");
  return `${(at > 40 ? cut.slice(0, at) : cut).trimEnd()}…`;
}

const who = (call: ActionContext) => call.caller.actor?.id ?? `plugin:${call.caller.plugin}`;

const dashboard: Plugin = {
  id: "books-dashboard",
  about: "Talk about a figure of the business dashboard: questions, replies and what was settled.",
  category: "apps",
  inject: ["action.register", "graph.read", "types.define"],
  apply(ctx: Context) {
    const register = ctx.get<ActionRegister>("action.register");
    const graph = ctx.get<GraphRead>("graph.read");
    const define = ctx.get<TypesDefine>("types.define");
    for (const f of FLAVOURS) define.flavour(f as never);

    const talkOf = async (id: Id): Promise<Item> => {
      const [t] = await graph.get([id]);
      return t && t.type === TALK ? t : refuse("missing", `There is no conversation ${id}.`);
    };
    const said = (v: string, most: number, what: string) => {
      const t = v.trim();
      if (!t) refuse("empty", `Say ${what}.`);
      if (t.length > most) refuse("long", `Keep it under ${most} characters.`);
      return t;
    };

    register.register({
      name: "books-dashboard.ask",
      title: "Start a conversation about a figure",
      doc: "Asks a question about one figure of the business dashboard. It is linked about the items behind the figure (at most 50, the figure's key finds the rest), and keeps what the figure read when it was asked, so a later reader sees whether it has changed since.",
      input: {
        type: "object",
        properties: {
          figure: { type: "string", minLength: 3, maxLength: 200 },
          shown: { type: "string", minLength: 1, maxLength: 200 },
          ask: { type: "string", minLength: 1, maxLength: 500 },
          about: { type: "array", items: { type: "string" }, maxItems: ABOUT_MAX },
        },
        required: ["figure", "shown", "ask"],
        additionalProperties: false,
      },
      async run(input: { figure: string; shown: string; ask: string; about?: Id[] }, call: ActionContext) {
        const ask = said(input.ask, 500, "what you want to ask");
        if (!/^[a-z]+:.+/.test(input.figure)) refuse("figure", "Name the figure as <chart>:<what>, such as out:2026-03.");
        const ids = [...new Set(input.about ?? [])];
        if (ids.length > ABOUT_MAX) refuse("too_many", `Link it to at most ${ABOUT_MAX} items: the figure itself finds the rest.`);
        const got = ids.length ? await graph.get(ids) : [];
        const missing = ids.filter((_, k) => !got[k]);
        if (missing.length) refuse("missing", `There is no item ${missing.slice(0, 3).join(", ")}.`);
        const t = make(TALK, titleOf(ask), { status: "open", kind: "figure", figure: input.figure, shown: input.shown.trim(), by: who(call), asked: ask });
        call.write([...t.facts, ...ids.flatMap((id) => link("about", t.id, id))]);
        return { talk: t.id, about: ids.length };
      },
    });

    register.register({
      name: "books-dashboard.reply",
      title: "Reply in a conversation about a figure",
      doc: "Adds a reply, part_of the conversation. A reply to a settled conversation opens it again.",
      input: { type: "object", properties: { talk: { type: "string" }, say: { type: "string", minLength: 1, maxLength: 4000 } }, required: ["talk", "say"], additionalProperties: false },
      async run(input: { talk: Id; say: string }, call: ActionContext) {
        const t = await talkOf(input.talk);
        const say = said(input.say, 4000, "your reply");
        const note = make(NOTE, titleOf(say), { status: "current", kind: "note", text: say, talk: t.id, by: who(call), as_of: new Date().toISOString().slice(0, 10) });
        const reopened = t.fields.status !== "open";
        call.write([...note.facts, ...link("part_of", note.id, t.id), ...(reopened ? set(t, { status: "open", outcome: null, decided_on: null }) : [])]);
        return { note: note.id, reopened };
      },
    });

    register.register({
      name: "books-dashboard.settle",
      title: "Settle a conversation about a figure",
      doc: "Decides the question with its outcome in a line (“A one-off: the yearly plan renewed in March”). A reply later opens it again.",
      input: { type: "object", properties: { talk: { type: "string" }, outcome: { type: "string", minLength: 1, maxLength: 500 } }, required: ["talk", "outcome"], additionalProperties: false },
      async run(input: { talk: Id; outcome: string }, call: ActionContext) {
        const t = await talkOf(input.talk);
        const outcome = said(input.outcome, 500, "what was settled");
        call.write(set(t, { status: "decided", outcome, decided_on: new Date().toISOString().slice(0, 10) }));
        return { talk: t.id };
      },
    });
  },
};

export default dashboard;
