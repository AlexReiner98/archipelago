/**
 * exchange: one event per say, refusal and act. See exchange.md.
 */
import type { Act, Place, RunId, RunInfo } from "./agent.ts";
import type { Capability, Dispose, Json, Page, PageRequest, PluginId, Term, Time } from "./common.ts";

/** `to_agent`: the map spoke. `from_agent`: the agent (or the person at its prompt) did. */
export type ExchangeDirection = "to_agent" | "from_agent";

/** Open vocabulary: a consumer skips events of a kind it doesn't know. */
export const EVENT_KINDS: Term[] = [
  { term: "begin", since: 1, doc: "The run started." },
  { term: "end", since: 1, doc: "The run ended." },
  { term: "say", since: 1, doc: "A node gave words at a place (to_agent)." },
  { term: "refuse", since: 1, doc: "A node stopped what was happening at a place (to_agent)." },
  { term: "act", since: 1, doc: "The agent, or the person at its prompt, did something (from_agent)." },
  { term: "miss", since: 1, doc: "The exchange itself went wrong: a node threw, or refused where it couldn't." },
  { term: "compact", since: 3, doc: "The run's context is being compacted (from_agent, at `compact`, detail the moment's input): a node said again after it is re-said (its say's `detail.resaid`)." },
  { term: "gated", since: 5, doc: "A gate held a node back from the run (to_agent, at the place it listened at, `node` the node, text why, detail `{gate}`), once per run and node: it wasn't quiet, it wasn't asked. With `detail.trial` the hold was only recorded, and the node was asked." },
];

export interface ExchangeEvent {
  id: string;
  run: RunId;
  /** Per run, from 1, no gaps: the order things happened in. */
  seq: number;
  time: Time;
  /** Where in the run. Absent for `begin`, `end`, and a miss about the run itself. */
  place?: Place;
  direction: ExchangeDirection;
  kind: string;
  /** The node that spoke (say, refuse, miss). */
  node?: string;
  /** The plugin the node or the act's action belongs to. */
  plugin?: PluginId;
  /** What was said, or a refusal's words, or a miss's error. */
  text?: string;
  /** For `act`: what the agent did. */
  act?: Omit<Act, "run" | "place" | "time">;
  detail?: Json;
}

export interface ExchangeFilter {
  run?: RunId;
  node?: string;
  plugin?: PluginId;
  kinds?: string[];
}

/** `exchange.append`: only the provider of `agent.run` should be given it, and (edition 22, proposed) whatever records runs read from transcripts. */
export interface ExchangeAppend {
  /** Records an event and gives it its id and seq. */
  append(event: Omit<ExchangeEvent, "id" | "seq">): Promise<ExchangeEvent>;
}

/** `exchange.read`. */
export interface ExchangeRead {
  /** Runs, newest first. */
  runs(page?: PageRequest): Promise<Page<RunInfo>>;
  /** One run's events in seq order. */
  events(run: RunId, page?: PageRequest): Promise<Page<ExchangeEvent>>;
  /** A node's events across runs, newest first: what the node page shows. */
  said(node: string, page?: PageRequest): Promise<Page<ExchangeEvent>>;
}

/** `exchange.watch`. */
export interface ExchangeWatch {
  /** Live: each event as it is appended. */
  watch(filter: ExchangeFilter, on: (event: ExchangeEvent) => void): Dispose;
}

/**
 * `exchange.person`, edition 17: the record as one person sees it, on a map
 * several people share behind a host that names each person. A run is a
 * person's when its fact `person` (agent.ts, `FACTS`) is that person's id as
 * the host names it (`acc_pat`, not `person:acc_pat`); a run without the fact
 * is no one's, and is never given here. What another person's run said is
 * not given at all: an empty page, a watch that never fires for it.
 *
 * It is for whatever serves the record to people (a bridge to their pages),
 * which names the person asking; `exchange.read` and `exchange.watch` stay
 * whole for the map's own plugins.
 */
export interface ExchangePerson {
  /** The person's runs, newest first by their last event. */
  runs(person: string, page?: PageRequest): Promise<Page<RunInfo>>;
  /** One run's events in seq order; an empty page when the run isn't the person's. */
  events(person: string, run: RunId, page?: PageRequest): Promise<Page<ExchangeEvent>>;
  /** A node's events in the person's runs, newest first. */
  said(person: string, node: string, page?: PageRequest): Promise<Page<ExchangeEvent>>;
  /** Live: each event of the person's runs that the filter matches. */
  watch(person: string, filter: ExchangeFilter, on: (event: ExchangeEvent) => void): Dispose;
}

export interface Capabilities {
  "exchange.append": ExchangeAppend;
  "exchange.read": ExchangeRead;
  "exchange.watch": ExchangeWatch;
  "exchange.person": ExchangePerson;
}

export const capabilities: Capability[] = [
  { key: "exchange.append", since: 1, doc: "Records an exchange event, numbering it within its run." },
  { key: "exchange.read", since: 1, doc: "Runs, a run's events, a node's events: bounded pages." },
  { key: "exchange.watch", since: 1, doc: "Each event as it is appended, by run, node, plugin or kind." },
  { key: "exchange.person", since: 17, doc: "The record as one person sees it on a shared map: only the runs whose fact person is theirs." },
];
