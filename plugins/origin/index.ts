/**
 * The origin plugin, server side: where an item came from. The action
 * `origin.of` finds the change that first made it, in the journal
 * (`history.list`), and, when `mcp.remember` (or, on an older map,
 * `mcp.tell`) made it in a run, the call in that run's events
 * (`exchange.read`).
 *
 * The run is the one the journal names, never one found by its calls: a
 * replay's run holds a copy of them. The call is the one whose result names
 * both the item and the change.
 *
 * It keeps nothing and writes nothing. It answers with ids, times, places
 * and who: never a reason, a basis, or the words of a prompt, a reply or a
 * call. The search runs here so that those never go to the page for it.
 * It says where a claim was made, not what it rests on or whether it holds.
 *
 * Injects action.register, exchange.read and graph.read.
 */
import type { ActionContext, ActionRegister } from "../../spec/action.ts";
import type { Actor, Id, Json, Page, Time } from "../../spec/common.ts";
import { Refused } from "../../spec/common.ts";
import type { ExchangeRead } from "../../spec/exchange.ts";
import type { GraphRead } from "../../spec/graph.ts";
import { LIMIT_MAX } from "../../spec/graph.ts";
import type { Context, Plugin } from "../../runtime/core.ts";
import { EVENTS_MAX, firstMade, isTell, JOURNAL_MAX, type JournalEntry } from "./find.ts";

/** The actions that bring items in from another map or file: their change sets don't name the first run. */
const COPIES = ["sync.apply", "interchange.import"];
/** The actions an agent makes an item with in a run: `mcp.tell` is the older tools' (#129). */
const TOLD = ["mcp.remember", "mcp.tell"];
/** What an item says. A change to anything else, such as its status, isn't an edit. */
const SAYS = ["title", "note", "value"];
const JOURNAL_PAGE = 100;

export interface Origin {
  item: Id;
  /**
   * `call`: told in a run, and the call was found. `run`: told in a run, and
   * the call wasn't (`read` says how much was looked through). `copied`: it
   * came from elsewhere. `other`: made another way. `unknown`: `why`.
   */
  state: "call" | "run" | "copied" | "other" | "unknown";
  /**
   * `journal_limit`: too many change sets to read. `journal_missing`: the
   * journal doesn't hold what made it. `no_journal`: there is no journal.
   */
  why?: "journal_limit" | "journal_missing" | "no_journal";
  /** The change that first made it. */
  made?: { change: string; time: Time; action: string; actor: Actor };
  /** The run that change names. A copy's is another map's, or none: never given. */
  run?: string;
  call?: { seq: number; place: string; time: Time };
  /** How many of the run's events were read, and whether that was all of them. */
  read?: { events: number; whole: boolean };
  /** Whether its title, note or value is now other than it was made with. Absent when it isn't on the map. */
  edited?: boolean;
}

const same = (a: Json | undefined, b: Json | undefined) => JSON.stringify(a) === JSON.stringify(b);

/** How far it reads: `JOURNAL_MAX` change sets and `EVENTS_MAX` events of a run, unless the config says fewer or more. */
export interface OriginConfig {
  journalMax?: number;
  eventsMax?: number;
}

const origin: Plugin<OriginConfig> = {
  id: "origin",
  about: "Finds where an item came from: who made it, and when.",
  category: "data",
  inject: ["action.register", "exchange.read", "graph.read"],
  apply(ctx: Context, config: OriginConfig = {}) {
    const journalMax = config.journalMax ?? JOURNAL_MAX;
    const eventsMax = config.eventsMax ?? EVENTS_MAX;
    const exchange = ctx.get<ExchangeRead>("exchange.read");
    const graph = ctx.get<GraphRead>("graph.read");

    /** Every set that touches the item, newest first, or undefined past journalMax. */
    const touching = async (item: Id, call: ActionContext): Promise<JournalEntry[] | undefined> => {
      const all: JournalEntry[] = [];
      let after: string | undefined;
      do {
        const page = (await call.call("history.list", { item, limit: JOURNAL_PAGE, ...(after ? { after } : {}) })) as unknown as Page<JournalEntry>;
        all.push(...page.items);
        after = page.next;
      } while (after && all.length < journalMax);
      return after ? undefined : all;
    };

    /** The call that told it, or how much of the run was looked through without finding it. */
    const callIn = async (run: string, item: Id, change: string): Promise<Pick<Origin, "call" | "read">> => {
      let events = 0;
      let after: string | undefined;
      do {
        const page = await exchange.events(run, { limit: Math.min(LIMIT_MAX, eventsMax - events), ...(after ? { after } : {}) });
        const e = page.items.find((x) => isTell(x, item, change));
        if (e) return { call: { seq: e.seq, place: e.place!, time: e.time } };
        events += page.items.length;
        after = page.next;
      } while (after && events < eventsMax);
      return { read: { events, whole: !after } };
    };

    ctx.get<ActionRegister>("action.register").register({
      name: "origin.of",
      title: "Where an item came from",
      doc:
        "The change that first made an item, who made it and how; when remember made it in a run, that run and the call. `state`: call, run (the call wasn't found: `read` says how much was looked through), " +
        "copied (by a sync or an import: the first run isn't in the copy), other, or unknown (`why`). `edited`: its title, note or value has changed since. Where it was made, not what it rests on. Ids, times and who only, no words. Writes nothing.",
      input: { type: "object", properties: { item: { type: "string", description: "An item's id." } }, required: ["item"] },
      async run({ item }: { item: Id }, call: ActionContext) {
        const answer = (o: Omit<Origin, "item">) => ({ item, ...o }) as unknown as Json;
        let sets: JournalEntry[] | undefined;
        try {
          sets = await touching(item, call);
        } catch (e) {
          if (e instanceof Refused && e.refusal.code === "action.unknown") return answer({ state: "unknown", why: "no_journal" });
          throw e;
        }
        if (!sets) return answer({ state: "unknown", why: "journal_limit" });
        const first = firstMade(item, sets);
        if (!first) return answer({ state: "unknown", why: "journal_missing" });

        const { action, actor, time, run } = first.header;
        const [now] = await graph.get([item]);
        const then = new Map(first.facts.filter((f) => f[0] === "+" && f[1] === item).map((f) => [f[2], f[3]]));
        const about = {
          made: { change: first.id, time, action, actor: { id: actor.id, kind: actor.kind } as Actor },
          ...(now ? { edited: SAYS.some((f) => !same(now.fields[f], then.get(f))) } : {}),
        };
        if (COPIES.includes(action)) return answer({ state: "copied", ...about });
        if (!TOLD.includes(action) || !run) return answer({ state: "other", ...about, ...(run ? { run } : {}) });
        const found = await callIn(run, item, first.id);
        return answer({ state: found.call ? "call" : "run", ...about, run, ...found });
      },
    });
  },
};

export default origin;
