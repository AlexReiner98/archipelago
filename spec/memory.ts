/**
 * memory: the four tools any client reaches a map through, the same in every
 * AI tool that speaks MCP (Claude Code, Codex, Cursor, ChatGPT, Grok...).
 * Edition 22, proposed (#129). See memory.md.
 *
 * A format, not a capability: nothing is injected. Whatever serves a map's
 * MCP tools serves these four under these names, with these inputs and
 * these answers (the JSON in a tool result's text), and writes only through
 * declared actions, so history and undo hold. However many actions a map
 * declares, the tools stay four: its actions are recalled, and run by `do`.
 */
import type { JsonSchema, May } from "./action.ts";
import type { Id, Json, Term } from "./common.ts";

/** The tools' names, as served. */
export const TOOLS = { recall: "recall", remember: "remember", forget: "forget", do: "do" } as const;

/** Actions `recall` answers by words, at most, beside the items: past them, `more_actions`. */
export const ACTIONS_SHOWN = 5;
/** A find line that asks for actions only, a page at a time: `type:action`, with words or none. */
export const ACTION_TYPE = "action";

/** `recall`'s page when no `limit` is given; at most `LIMIT_MAX` (graph.ts). */
export const RECALL_LIMIT = 20;
/** Links shown with each item recalled, at most; past them, `more_links`. */
export const NEAR_MAX = 5;
/** An item's text as `recall` shows it, at most, in characters: the rest is `…`. */
export const TEXT_SHOWN = 1200;
/** A title `remember` takes, at most, in characters. */
export const TITLE_MAX = 200;
/** A text `remember` takes, at most, in characters. */
export const TEXT_MAX = 8000;
/** Items `remember`'s `about` links to, at most. */
export const ABOUT_MAX = 20;
/** The standing note a client is given at `initialize` (MCP's `instructions`), at most, in characters. */
export const INSTRUCTIONS_MAX = 600;

/** `recall`: by words (and the find line's terms), or by ids; a page at a time. */
export interface RecallInput {
  /** Words to look for in titles and texts, any of them; the find line's terms (`type:`, `status:`, `is:`...) narrow it. */
  find?: string;
  /** Items by id, at most `limit`. With `find`, `ids` wins. */
  ids?: Id[];
  /** Default `RECALL_LIMIT`, at most `LIMIT_MAX`. */
  limit?: number;
  /** The `next` of the page before. */
  cursor?: string;
}

/** An item at the other end of a link, from the item recalled. */
export interface Near {
  /** The link's kind: `about`, `part_of`, `supersedes`... */
  type: string;
  /** `to`: the item recalled links to it; `from`: it links to the item recalled. */
  dir: "to" | "from";
  id: Id;
  title?: string | null;
  status?: string;
}

/** One item, as `recall` answers it. */
export interface Memory {
  id: Id;
  /** Its type (a base or a flavour): `record`, `work`, `question`, `decision`... */
  type: string;
  title: string | null;
  /** Its text: a node's `words`, else its `note`; cut at `TEXT_SHOWN`. */
  text?: string;
  status?: string;
  /** Its nearest links, at most `NEAR_MAX`. */
  links: Near[];
  /** More links than shown. */
  more_links?: boolean;
}

/** A declared action, as `recall` answers it: what to give `do`, and whether this session may. */
export interface ActionFound {
  /** Its name, for `do`'s `action`: `books.approve`. */
  action: string;
  title: string;
  doc?: string;
  /** Its input's JSON Schema: what `do`'s `input` must fit. */
  input: JsonSchema;
  /** Its hints, as the action declares them (`ActionDef`, edition 22): ask the person before a destructive `do`. Absent: unsaid. */
  readOnly?: boolean;
  destructive?: boolean;
  /** Whether this session's agent may run it (`action.may`): where and when, or why not, in words. */
  may: May;
}

/** What `recall` answers. `count` comes first, so a line cut short still says it. */
export interface Recalled {
  /** Items on this page (or, for `type:action`, actions). */
  count: number;
  items: Memory[];
  /**
   * Declared actions the words match, best first, at most `ACTIONS_SHOWN`,
   * on the first page only; with `type:action`, the page itself.
   */
  actions?: ActionFound[];
  /** More actions match than shown: recall `type:action` with the same words for all of them. */
  more_actions?: boolean;
  /** Where the next page starts, when there is one: give it as `cursor`. */
  next?: string;
  /** Ids asked for that no item has (or the caller can't read). */
  missing?: Id[];
  /** Words no title or text holds, when nothing was found. */
  unknown?: string[];
}

/** `remember`: one item made, through a declared action. */
export interface RememberInput {
  /** One line: what it is. At most `TITLE_MAX`. */
  title: string;
  /** What is so, in full: the decision and why, the fact, the correction. At most `TEXT_MAX`. */
  text: string;
  /** Ids of items it is about, at most `ABOUT_MAX`: linked `about`. */
  about?: Id[];
  /** An item it replaces: that one is retired (`superseded` for a record), and the new one supersedes it. */
  replaces?: Id;
  /** Its type, a base or a flavour; default `record`. */
  type?: string;
}

/** What `remember` answers. */
export interface Remembered {
  id: Id;
  /** The change set: `history.undo` takes it back. */
  change: string;
  /** What it replaced, now retired. */
  replaced?: Id;
}

/** `forget`: an item retired, through a declared action. Not a hard delete: undo brings it back. */
export interface ForgetInput {
  id: Id;
  /** Why, in one line: kept with the change. */
  reason: string;
}

/** What `forget` answers. */
export interface Forgot {
  id: Id;
  title: string | null;
  /** The status it was given: `superseded` for a record, `retired` for a node, `dropped` for work or a question. */
  status: string;
  change: string;
}

/** `do`: a declared action run by name, as the session's agent. */
export interface DoInput {
  /** The action's name, as `recall` gives it. */
  action: string;
  /** Its input, fitting its schema. Default `{}`. */
  input?: Json;
  /** Why, in one line: the change set's reason. Default: the action's title. */
  reason?: string;
}

/** What `do` answers: the action's own output, and the change set when it wrote one. */
export interface Done {
  action: string;
  output: Json;
  /** The change set: `history.undo` takes it back. Absent when it wrote nothing. */
  change?: string;
}

/** The statuses a forgotten item is given, by preference: the first its base has, else its base's last closed one. */
export const GONE: readonly string[] = ["superseded", "retired", "dropped"];

/** The actions the tools write through, registered by the plugin that serves them. */
export const ACTIONS = { remember: "mcp.remember", forget: "mcp.forget" } as const;

export const TERMS: Term[] = [
  { term: "memory", doc: "What a map holds for the people and agents who share it, reached by recall, remember, forget and do.", since: 22 },
  { term: "forgotten", doc: "An item given its base's gone status by forget: no longer recalled unless asked by status; undo brings it back.", since: 22 },
];
