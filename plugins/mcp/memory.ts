/**
 * The memory tools (spec/memory.md, edition 22, proposed): `recall`,
 * `remember`, `forget` and `do`, the small surface any client reaches a map
 * through, and the standing note every client is given at `initialize`.
 * Served by the mcp plugin.
 *
 * `remember` and `forget` write only through the actions `mcp.remember` and
 * `mcp.forget`, so each is one change set with its actor and reason, and
 * `history.undo` takes it back. `recall` reads the mcp plugin's copy of the
 * map to find, then reads what it found again as the run: what the run can't
 * read isn't answered. It also finds the map's declared actions by words,
 * each with whether the run may run it (`action.may`), and `do` runs one
 * through the run's own `action.invoke`: every check a person's call passes,
 * the agent's passes too.
 */
import type { ActionContext, ActionDef, ActionHints, ActionInfo, ActionMay, InputRefusal, May } from "../../spec/action.ts";
import type { Authority, Id, Json, Refusal } from "../../spec/common.ts";
import { Refused } from "../../spec/common.ts";
import type { GraphRead, Item } from "../../spec/graph.ts";
import { LIMIT_MAX } from "../../spec/graph.ts";
import {
  ABOUT_MAX,
  ACTION_TYPE,
  ACTIONS,
  ACTIONS_SHOWN,
  GONE,
  NEAR_MAX,
  RECALL_LIMIT,
  TEXT_MAX,
  TEXT_SHOWN,
  TITLE_MAX,
  type ActionFound,
  type Done,
  type Memory,
  type Near,
  type Recalled,
} from "../../spec/memory.ts";
import type { TypeInfo } from "../../spec/types.ts";
import { closed, parse, run as find, type Index, type Row } from "../find/query.ts";
import type { ToolDef, ToolResult, ToolRun } from "./host.ts";
import { DO_OUTPUT, FORGET_OUTPUT, RECALL_OUTPUT, REMEMBER_OUTPUT } from "./shapes.ts";

/**
 * What a client is told at `initialize`, and with its first
 * tool's answer (a script reads no instructions). At most INSTRUCTIONS_MAX.
 */
export const MEMORY_INSTRUCTIONS =
  "This server is the shared memory a team and its agents keep: decisions, conventions, facts. " +
  "Before a task, recall what it holds about it (its subject, the files and systems it touches) " +
  "and follow it unless told otherwise. " +
  "When you learn something others will need, or are told what it lacks or has wrong (a decision, a rename), " +
  "remember it before you finish; replaces when it corrects an item. forget what is wrong. " +
  "It also has actions, found by recall (type:action lists all): do one when the task asks for it, input per its schema. " +
  "plugins: what is installed. " +
  "Never store secrets or personal data.";

/** Each memory tool's description: short, for an agent that has never heard of the map. Never a map's own actions. */
export const MEMORY_DESCRIPTIONS: Record<"recall" | "remember" | "forget" | "do", string> = {
  recall:
    "Search the team's shared memory (decisions, conventions, facts, open work) before you start on a task. " +
    "find: a few words on what the task is about (its subject, not only file names), or ids. Answers items, " +
    "and actions the words match (input, whether you may); next → cursor. No action fits? find \"type:action\" lists all.",
  remember:
    "Keep something the team and later agents will need: a decision and why, a fact, a convention, a correction. " +
    "title: one line; text: the whole of it. about: ids it concerns; replaces: an item it corrects. Never a secret (key, password, token).",
  forget: "Retire an item that is wrong or no longer holds, with the reason. It stops being recalled; the change can be undone.",
  do:
    "Do one of the map's actions, found by recall, when the task asks for it: action, its name; input, fitting its input schema; reason, why in one line. " +
    "It acts as you, with your rights and the map's rules; a refusal says why. The change can be undone.",
};

const STOP = new Set("a an and are as at be by for from has have how i in is it its of on or our that the this to was we what when where which who why with you your".split(" "));

/** The words of a find line to look for, each with the word as given: lower case, no terms, no stop words, a plural's s dropped. */
function pairsOf(find: string): [string, string][] {
  const out = new Map<string, string>();
  for (const w of parse(find).words) {
    const clean = w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
    if (clean.length < 2 || STOP.has(clean)) continue;
    const stem = clean.length > 3 && clean.endsWith("s") && !clean.endsWith("ss") ? clean.slice(0, -1) : clean;
    if (!out.has(stem)) out.set(stem, clean);
  }
  return [...out];
}
export const wordsOf = (find: string): string[] => pairsOf(find).map(([stem]) => stem);

/** An item's text: a node's words, else its note. */
export const textOf = (fields: Record<string, Json>): string =>
  typeof fields.words === "string" && fields.words.trim() ? fields.words : typeof fields.note === "string" ? fields.note : "";

/** The status a forgotten item of this type is given. */
export function goneStatus(t: TypeInfo | undefined): string | undefined {
  if (!t) return undefined;
  return GONE.find((s) => t.statuses.closed.includes(s)) ?? t.statuses.closed.at(-1);
}

/** Text that looks like a secret: a private key, a provider's key or token, a password given in place. */
const SECRET = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\b(?:sk|rk|pk)-[A-Za-z0-9_-]{20,}/,
  /\bgh[pousr]_[A-Za-z0-9]{30,}/,
  /\bgithub_pat_[A-Za-z0-9_]{30,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/,
  /\b(?:password|passwd|pwd|secret|api[_-]?key|access[_-]?token)\s*[:=]\s*\S{6,}/i,
];
export const looksSecret = (text: string): boolean => SECRET.some((r) => r.test(text));

const ok = (value: unknown): ToolResult => ({ text: JSON.stringify(value) });
const no = (text: string): ToolResult => ({ text, isError: true });
const idList = (v: Json | undefined): Id[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && !!x) : typeof v === "string" && v ? [v] : []);
const refuse = (code: string, message: string): never => {
  throw new Refused({ code, message, by: { plugin: "mcp" } });
};
const newId = () => `i_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

export interface MemoryDeps {
  /** The mcp plugin's copy of the map. */
  index: Index;
  /** The graph as this plugin reads it. */
  graph: GraphRead;
  /** The graph as the run reads it. */
  readAs(run: ToolRun | undefined): GraphRead;
  type(name: string): TypeInfo | undefined;
  /** Whether an item is the harness's own (a tool's description, a refusal's node): never recalled. */
  internal(row: Row): boolean;
  /** The authority a run's call carries. */
  authority(run: ToolRun): Authority;
  /** The actions declared now. */
  actions(): ActionInfo[];
  /** The hints each action was declared with (`action.hints`). */
  hints(names: string[]): (ActionHints | null)[];
  /** Whether the run may run actions, as `action.may` answers the run. */
  mayAs(run: ToolRun | undefined): ActionMay;
  noRun: string;
}

/** A word, as an action's name holds it: `books.approve_invoice` → books approve invoice. */
const nameWords = (name: string) => name.toLowerCase().replace(/[._-]+/g, " ");

/** The actions some words match, best first: most words, then title before name before doc; no words, every action by name. */
export function matchActions(all: ActionInfo[], words: string[]): ActionInfo[] {
  const byName = [...all].sort((a, b) => a.name.localeCompare(b.name));
  if (!words.length) return byName;
  const scored: { a: ActionInfo; hits: number; score: number }[] = [];
  // A joined word is found written apart or as one: on-call is "on call" in a title and oncall in a name.
  const forms = (w: string) => [...new Set([w, w.replace(/[-_.]+/g, ""), w.replace(/[-_.]+/g, " ")])];
  const has = (field: string, fs: string[]) => fs.some((f) => field.includes(f));
  for (const a of byName) {
    const title = a.title.toLowerCase();
    const name = nameWords(a.name);
    const doc = (a.doc ?? "").toLowerCase();
    let hits = 0;
    let score = 0;
    for (const w of words) {
      const fs = forms(w);
      const s = (has(title, fs) ? 3 : 0) + (has(name, fs) ? 2 : 0) + (has(doc, fs) ? 1 : 0);
      if (s) (hits++, (score += s));
    }
    if (hits) scored.push({ a, hits, score });
  }
  // Stable: equal ones stay by name.
  scored.sort((x, y) => y.hits - x.hits || y.score - x.score);
  return scored.map((s) => s.a);
}

/** A refusal of `do`, in words: what stopped it, and for an input that didn't fit, the input fixed. */
export function doRefusal(action: string, r: Refusal): string {
  const lead = `Not done (${r.code}): ${r.message}`;
  if (r.code === "action.unknown") return `${lead} Recall what you want to do, in a few words, to find an action's name.`;
  const fixed = r.code === "action.input" ? (r.detail as unknown as InputRefusal | undefined)?.input : undefined;
  if (fixed !== undefined) return `${lead} Send instead: {"action":${JSON.stringify(action)},"input":${JSON.stringify(fixed)}}, with real values for any <placeholder>.`;
  return lead;
}

/** The actions `mcp.remember` and `mcp.forget`: one change set each. */
export function memoryActions(d: Pick<MemoryDeps, "graph" | "type">): ActionDef[] {
  return [
    {
      name: ACTIONS.remember,
      title: "Remember something",
      doc: "One item made, linked about the items it concerns; replaces retires an earlier item, which the new one supersedes.",
      input: {
        type: "object",
        properties: {
          title: { type: "string", description: `One line, at most ${TITLE_MAX} characters.` },
          text: { type: "string", description: `The whole of it, at most ${TEXT_MAX} characters.` },
          about: { type: "array", items: { type: "string" }, description: `Ids it concerns, at most ${ABOUT_MAX}.` },
          replaces: { type: "string", description: "An item it replaces." },
          type: { type: "string", description: "A base or flavour; default record." },
        },
        required: ["title", "text"],
      },
      async run(input: { title: string; text: string; about?: Id[]; replaces?: Id; type?: string }, call: ActionContext) {
        const title = typeof input.title === "string" ? input.title.trim() : "";
        const text = typeof input.text === "string" ? input.text.trim() : "";
        if (!title) refuse("mcp.title", "Give a title: one line saying what this is.");
        if (title.length > TITLE_MAX) refuse("mcp.title", `The title is ${title.length} characters; keep it to ${TITLE_MAX}, and put the rest in text.`);
        if (!text) refuse("mcp.text", "Give the text: the decision and why, the fact, or the correction.");
        if (text.length > TEXT_MAX) refuse("mcp.text", `The text is ${text.length} characters; keep it to ${TEXT_MAX}: the gist, and where the rest is.`);
        if (looksSecret(`${title}\n${text}`)) {
          refuse("mcp.secret", "That looks like a secret (a key, token or password). Others read this memory, so it isn't kept: remember where the secret is kept, never the secret.");
        }
        const typeName = input.type || "record";
        const t = d.type(typeName);
        if (!t) refuse("mcp.type", `There is no type ${typeName}. Leave type out for a record.`);
        if (t!.base === "node" || t!.base === "actor") refuse("mcp.type", `remember doesn't make a ${typeName}: leave type out for a record.`);
        const old = input.replaces || undefined;
        const about = [...new Set(input.about ?? [])].filter((id) => id !== old);
        if (about.length > ABOUT_MAX) refuse("mcp.about", `about names ${about.length} items; at most ${ABOUT_MAX}.`);
        const ends = old ? [old, ...about] : about;
        const there = ends.length ? await d.graph.get(ends) : [];
        const gone = ends.filter((_, i) => !there[i]);
        if (gone.length) refuse("mcp.missing", `There is no item ${gone.join(", ")}.`);
        const linkEnd = there.find((it) => it && typeof it.fields.from === "string");
        if (linkEnd) refuse("mcp.missing", `${linkEnd.id} is a link, not an item.`);
        let oldStatus: string | undefined;
        if (old) {
          const was = there[0]!;
          oldStatus = goneStatus(d.type(was.type));
          if (!oldStatus) refuse("mcp.replaces", `${old} is of type ${was.type}, which has no status to retire it with.`);
          if (was.fields.status === oldStatus) refuse("mcp.replaces", `${old} is already ${oldStatus}: replace what holds now.`);
        }
        const { id } = await call.call<{ id: Id }>("items.create", { type: typeName, title, fields: { note: text } });
        if (old) await call.call("items.set", { id: old, fields: { status: oldStatus! } });
        // items.link reads its ends from the graph, where the new item isn't yet: its links are written here.
        const tie = (type: string, to: Id) => {
          const link = newId();
          call.write([["+", link, "type", type], ["+", link, "from", id], ["+", link, "to", to]]);
        };
        if (old) {
          const both = t!.base === "record" && d.type(there[0]!.type)?.base === "record";
          tie(both ? "supersedes" : "about", old);
        }
        for (const to of about) tie("about", to);
        return { id, ...(old ? { replaced: old } : {}) };
      },
    },
    {
      name: ACTIONS.forget,
      title: "Forget something",
      doc: "An item given its base's gone status (superseded, retired or dropped). Not a hard delete: undo brings it back.",
      input: {
        type: "object",
        properties: { id: { type: "string" }, reason: { type: "string", description: "Why, in one line." } },
        required: ["id", "reason"],
      },
      async run(input: { id: Id; reason: string }, call: ActionContext) {
        const reason = typeof input.reason === "string" ? input.reason.trim() : "";
        if (!reason) refuse("mcp.reason", "Say why it is forgotten, as reason: one line.");
        const [item] = typeof input.id === "string" && input.id ? await d.graph.get([input.id]) : [null];
        if (!item) refuse("mcp.missing", `There is no item ${String(input.id)}.`);
        if (typeof item!.fields.from === "string") refuse("mcp.missing", `${item!.id} is a link, not an item.`);
        const status = goneStatus(d.type(item!.type));
        if (!status) refuse("mcp.forget", `${item!.id} is of type ${item!.type}, which has no status to retire it with.`);
        if (item!.fields.status === status) refuse("mcp.forget", `${item!.id} is already ${status}.`);
        await call.call("items.set", { id: item!.id, fields: { status: status! } });
        return { id: item!.id, title: (item!.fields.title as string | undefined) ?? null, status: status! };
      },
    },
  ];
}

/** The four tools, `ToolDef`s without their descriptions' source (the constants above). */
export function memoryTools(d: MemoryDeps): ToolDef[] {
  /** The items' memory form: their text cut, their nearest links with the item at the other end, read as the run. */
  const shape = async (found: Item[], run: ToolRun | undefined): Promise<Memory[]> => {
    const near = new Map<Id, { type: string; dir: "to" | "from"; id: Id }[]>();
    const more = new Set<Id>();
    const want = new Set(found.map((it) => it.id));
    for (const l of d.index.links.values()) {
      for (const [at, other, dir] of [[l.from, l.to, "to"], [l.to, l.from, "from"]] as const) {
        if (!want.has(at)) continue;
        const list = near.get(at) ?? [];
        if (list.length >= NEAR_MAX) more.add(at);
        else list.push({ type: l.type, dir, id: other });
        near.set(at, list);
      }
    }
    const ends = [...new Set([...near.values()].flat().map((n) => n.id))];
    const read = new Map<Id, Item>();
    for (let i = 0; i < ends.length; i += LIMIT_MAX) {
      const part = ends.slice(i, i + LIMIT_MAX);
      (await d.readAs(run).get(part)).forEach((it) => it && read.set(it.id, it));
    }
    return found.map((it) => {
      const text = textOf(it.fields);
      const links: Near[] = (near.get(it.id) ?? []).flatMap((n) => {
        const end = read.get(n.id);
        // An end the run can't read isn't named.
        if (!end) return [];
        return [{ ...n, title: (end.fields.title as string | undefined) ?? null, ...(typeof end.fields.status === "string" ? { status: end.fields.status } : {}) }];
      });
      return {
        id: it.id,
        type: it.type,
        title: (it.fields.title as string | undefined) ?? null,
        ...(text ? { text: text.length > TEXT_SHOWN ? `${text.slice(0, TEXT_SHOWN)}…` : text } : {}),
        ...(typeof it.fields.status === "string" ? { status: it.fields.status } : {}),
        links,
        ...(more.has(it.id) ? { more_links: true } : {}),
      };
    });
  };

  /** Actions as recall answers them: with whether the run may run each, as `action.may` tells the run. */
  const foundActions = async (list: ActionInfo[], run: ToolRun | undefined): Promise<ActionFound[]> => {
    if (!list.length) return [];
    const may: (May | null)[] = [];
    const hints = d.hints(list.map((a) => a.name));
    for (let i = 0; i < list.length; i += LIMIT_MAX) may.push(...(await d.mayAs(run).may(list.slice(i, i + LIMIT_MAX).map((a) => a.name))));
    return list.flatMap((a, i) => {
      const m = may[i];
      // Gone since it was listed.
      if (!m) return [];
      return [
        {
          action: a.name,
          title: a.title,
          ...(a.doc ? { doc: a.doc } : {}),
          input: a.input,
          ...(hints[i] ?? {}),
          may: m,
        },
      ];
    });
  };

  /** The rows a find line names, best first: every word somewhere, then most words, title before text, newest first. */
  const search = (q: string): { rows: Row[]; unknown?: string[] } => {
    const p = parse(q);
    const termsOnly = q.split(/\s+/).filter((t) => /^(is|status|type|in|near|id|as_of):/.test(t)).join(" ");
    // A pool by the terms; no terms, every item. The newest last in the copy: reversed, newest first.
    const pool = (termsOnly ? find(d.index, termsOnly, Number.MAX_SAFE_INTEGER).items : [...d.index.items.values()]).filter((r) => !d.internal(r));
    const byStatus = !!(p.is || p.status);
    const kept = byStatus ? pool : pool.filter((r) => !(closed(d.type(r.type), r.fields.status) && GONE.includes(String(r.fields.status))));
    const pairs = pairsOf(q);
    const words = pairs.map(([stem]) => stem);
    const order = new Map(kept.map((r, i) => [r.id, i]));
    if (!words.length) return { rows: kept.reverse() };
    const scored: { r: Row; hits: number; score: number }[] = [];
    const heard = new Set<string>();
    for (const r of kept) {
      const title = String(r.fields.title ?? "").toLowerCase();
      const text = textOf(r.fields).toLowerCase();
      let hits = 0;
      let score = 0;
      for (const w of words) {
        const inTitle = title.includes(w);
        const inText = text.includes(w);
        if (inTitle || inText) (hits++, heard.add(w));
        score += (inTitle ? 3 : 0) + (inText ? 1 : 0);
      }
      if (hits) scored.push({ r, hits, score });
    }
    scored.sort((a, b) => b.hits - a.hits || b.score - a.score || order.get(b.r.id)! - order.get(a.r.id)!);
    const unknown = pairs.filter(([stem]) => !heard.has(stem)).map(([, given]) => given);
    return { rows: scored.map((s) => s.r), ...(scored.length ? {} : { unknown }) };
  };

  return [
    {
      name: "recall",
      annotations: { readOnlyHint: true, openWorldHint: false },
      outputSchema: RECALL_OUTPUT,
      description: () => MEMORY_DESCRIPTIONS.recall,
      inputSchema: {
        type: "object",
        properties: {
          find: { type: "string", description: "A few words about what you are working on. Terms narrow it: type:<type>, status:<status>, is:open, is:closed." },
          ids: { type: "array", items: { type: "string" }, description: "Items to read, by id." },
          limit: { type: "number", description: `Default ${RECALL_LIMIT}, at most ${LIMIT_MAX}.` },
          cursor: { type: "string", description: "The next of the page before." },
        },
      },
      async call(args, run) {
        const limit = Math.max(1, Math.min(typeof args.limit === "number" && Number.isFinite(args.limit) ? Math.floor(args.limit) : RECALL_LIMIT, LIMIT_MAX));
        const from = typeof args.cursor === "string" && /^\d+$/.test(args.cursor) ? Number(args.cursor) : 0;
        if (args.cursor !== undefined && (typeof args.cursor !== "string" || !/^\d+$/.test(args.cursor))) return no("That cursor isn't one recall gave: give the next of the page before, or none.");
        const asked = idList(args.ids);
        if (args.ids !== undefined && !asked.length) return no("ids takes item ids, such as [\"i_abc123\"].");
        if (args.find !== undefined && typeof args.find !== "string") return no("find takes words, as one string.");
        const graph = d.readAs(run);
        if (asked.length) {
          const want = [...new Set(asked)];
          const page = want.slice(from, from + limit);
          const got = await graph.get(page);
          const found = got.filter((it): it is Item => !!it && typeof it.fields.from !== "string");
          const missing = page.filter((id) => !found.some((it) => it.id === id));
          const items = await shape(found, run);
          const next = from + limit < want.length ? String(from + limit) : undefined;
          const out: Recalled = { count: items.length, items, ...(next ? { next } : {}), ...(missing.length ? { missing } : {}) };
          return ok(out);
        }
        const q = typeof args.find === "string" ? args.find : "";
        const words = wordsOf(q);
        if (parse(q).type === ACTION_TYPE) {
          // Actions only, a page at a time.
          const all = matchActions(d.actions(), words);
          const page = all.slice(from, from + limit);
          const actions = await foundActions(page, run);
          const out: Recalled = {
            count: actions.length,
            items: [],
            actions,
            ...(from + limit < all.length ? { next: String(from + limit) } : {}),
            ...(!all.length && words.length ? { unknown: pairsOf(q).map(([, given]) => given) } : {}),
          };
          return ok(out);
        }
        const { rows, unknown } = search(q);
        // Read again as the run a page at a time, past what it can't read, until the page is full or the rows end.
        const found: Item[] = [];
        let at = from;
        while (found.length < limit && at < rows.length) {
          const part = rows.slice(at, at + Math.min(LIMIT_MAX, limit - found.length));
          const got = await graph.get(part.map((r) => r.id));
          for (const it of got) if (it) found.push(it);
          at += part.length;
        }
        const items = await shape(found, run);
        // The actions the words match, beside the items, on the first page only.
        const matched = !from && words.length ? matchActions(d.actions(), words) : [];
        const actions = await foundActions(matched.slice(0, ACTIONS_SHOWN), run);
        const out: Recalled = {
          count: items.length,
          items,
          ...(actions.length ? { actions } : {}),
          ...(matched.length > ACTIONS_SHOWN ? { more_actions: true } : {}),
          ...(at < rows.length ? { next: String(at) } : {}),
          ...(unknown?.length && !actions.length ? { unknown } : {}),
        };
        return ok(out);
      },
    },
    {
      name: "remember",
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      outputSchema: REMEMBER_OUTPUT,
      description: () => MEMORY_DESCRIPTIONS.remember,
      inputSchema: {
        type: "object",
        properties: {
          title: { type: "string", description: "One line: what it is." },
          text: { type: "string", description: "The whole of it: the decision and why, the fact, the correction." },
          about: { type: "array", items: { type: "string" }, description: "Ids of items it concerns." },
          replaces: { type: "string", description: "The id of an item it corrects or replaces." },
          type: { type: "string", description: "Leave out for a record; or a type the map has (work, question...)." },
        },
        required: ["title", "text"],
      },
      async call(args, run) {
        if (!run) return no(d.noRun);
        const other = Object.keys(args).filter((k) => !["title", "text", "about", "replaces", "type"].includes(k));
        if (typeof args.title !== "string" || typeof args.text !== "string") {
          return no(`remember takes title (one line) and text (the whole of it)${other.length ? `, not ${other.join(", ")}` : ""}.`);
        }
        const input: { [key: string]: Json } = { title: args.title, text: args.text };
        const about = idList(args.about);
        if (about.length) input.about = about;
        if (typeof args.replaces === "string" && args.replaces) input.replaces = args.replaces;
        if (typeof args.type === "string" && args.type) input.type = args.type;
        const out = await run.invoke.invoke<{ id: Id; replaced?: Id }>({
          action: ACTIONS.remember,
          input,
          authority: d.authority(run),
          reason: `Remembered: ${args.title.trim().slice(0, 120)}`,
        });
        if (!out.ok) return no(`Not remembered (${out.refused.code}): ${out.refused.message}`);
        return ok({ id: out.output.id, change: out.change ?? null, ...(out.output.replaced ? { replaced: out.output.replaced } : {}) });
      },
    },
    {
      name: "forget",
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      outputSchema: FORGET_OUTPUT,
      description: () => MEMORY_DESCRIPTIONS.forget,
      inputSchema: {
        type: "object",
        properties: {
          id: { type: "string", description: "The item to retire." },
          reason: { type: "string", description: "Why, in one line." },
        },
        required: ["id", "reason"],
      },
      async call(args, run) {
        if (!run) return no(d.noRun);
        if (typeof args.id !== "string" || !args.id) return no("forget takes id: the item to retire.");
        if (typeof args.reason !== "string" || !args.reason.trim()) return no("forget takes reason: why, in one line.");
        const [item] = await d.readAs(run).get([args.id]);
        const title = item && typeof item.fields.title === "string" ? item.fields.title : args.id;
        const out = await run.invoke.invoke<{ id: Id; title: string | null; status: string }>({
          action: ACTIONS.forget,
          input: { id: args.id, reason: args.reason },
          authority: d.authority(run),
          reason: `Forgot: ${title.slice(0, 80)}: ${args.reason.trim().slice(0, 120)}`,
        });
        if (!out.ok) return no(`Not forgotten (${out.refused.code}): ${out.refused.message}`);
        return ok({ ...out.output, change: out.change ?? null });
      },
    },
    {
      name: "do",
      // It may change or retire anything an action does, and an action may reach outside the map.
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
      outputSchema: DO_OUTPUT,
      description: () => MEMORY_DESCRIPTIONS.do,
      inputSchema: {
        type: "object",
        properties: {
          action: { type: "string", description: "The action's name, as recall gives it." },
          input: { type: "object", description: "Its input, fitting the input schema recall gives." },
          reason: { type: "string", description: "Why, in one line." },
        },
        required: ["action"],
      },
      async call(args, run) {
        if (!run) return no(d.noRun);
        const action = typeof args.action === "string" ? args.action.trim() : "";
        if (!action) return no("do takes action: an action's name, as recall gives it. Recall what you want to do, in a few words, to find one.");
        let input: Json = args.input === undefined ? {} : args.input;
        // A client that sends the input as JSON text: read it.
        if (typeof input === "string") {
          try {
            input = JSON.parse(input) as Json;
          } catch {
            return no("do takes input as an object, fitting the action's input schema, not as text.");
          }
        }
        const info = d.actions().find((a) => a.name === action);
        const given = typeof args.reason === "string" ? args.reason.trim() : "";
        const reason = (given || info?.title || action).slice(0, 200);
        const out = await run.invoke.invoke({ action, input, authority: d.authority(run), reason });
        if (!out.ok) return no(doRefusal(action, out.refused));
        const done: Done = { action, output: out.output, ...(out.change ? { change: out.change } : {}) };
        return ok(done);
      },
    },
  ];
}

