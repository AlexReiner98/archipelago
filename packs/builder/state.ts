/**
 * `builder.state`: what the Profile builder view shows, in one read.
 *
 * - steps: the first moments, each done or not, read from the exchange
 *   (who heard which voice) and the map (profiles, nodes, benches).
 * - profiles: the person's own and their versions, each node with where it
 *   came from, its sources and evidence, and its standing (keep.review).
 * - feed: what improved: every trial node and every node decided by its
 *   record, newest first, with where it came from.
 * - sources: where research starts.
 * - benches: each with its versions and result.
 */
import type { ActionInvoke } from "../../spec/action.ts";
import type { Id, Json } from "../../spec/common.ts";
import type { Item } from "../../spec/graph.ts";
import { originOf, type Origin } from "./model.ts";
import { str, type Store } from "./store.ts";

export interface Step {
  key: string;
  title: string;
  done: boolean;
  tip: string;
}

export interface NodeRow {
  id: Id;
  title: string;
  kind: string;
  at: string[];
  status: string;
  origin: Origin;
  prevents?: string;
  sources?: { url: string; title?: string }[];
  evidence?: { claim: string; url: string }[];
  standing?: Json;
  decided?: Json;
}

interface Reviewed {
  item: Id;
  status: string;
  standing?: Json;
  decided?: Json;
  record?: Json;
}

const FEED_MAX = 30;

const rowOf = (it: Item, review: Map<Id, Reviewed>, refused: Set<Id>): NodeRow => {
  const r = review.get(it.id);
  const f = it.fields;
  return {
    id: it.id,
    title: str(f.title) || it.id,
    kind: str(f.kind) || "reflex",
    at: Array.isArray(f.at) ? (f.at as string[]) : [],
    status: str(f.status) || "kept",
    origin: originOf(f, refused.has(it.id)),
    ...(str(f.misses) ? { prevents: str(f.misses) } : {}),
    ...(Array.isArray(f.sources) ? { sources: f.sources as NodeRow["sources"] } : {}),
    ...(Array.isArray(f.evidence) ? { evidence: f.evidence as NodeRow["evidence"] } : {}),
    ...(r?.standing ? { standing: r.standing } : {}),
    ...(r?.decided ? { decided: r.decided } : {}),
  };
};

export async function state(store: Store, invoke: ActionInvoke) {
  const all = await store.profiles();
  const { starter, own } = await store.own(all);
  const out = await invoke.invoke({ action: "keep.review", input: {}, authority: { of: "agent", basis: "the builder's view reads standings" }, reason: "Show what improved" }).catch(() => undefined);
  const review = new Map<Id, Reviewed>((out && out.ok ? ((out.output as unknown as { nodes: Reviewed[] }).nodes ?? []) : []).map((n) => [n.item, n]));

  // A grow trial came from a refusal when the event at its seq was one: read for the newest few only.
  const feedItems = (await store.get([...review.keys()])).filter((i) => i.type === "node").sort((a, b) => (a.id < b.id ? 1 : -1)).slice(0, FEED_MAX);
  const refused = new Set<Id>();
  for (const it of feedItems) {
    const run = str(it.fields.from_run);
    const seq = it.fields.from_seq;
    if (!run || typeof seq !== "number" || it.fields.from) continue;
    const events = await store.events(run).catch(() => []);
    if (events.find((e) => e.seq === seq)?.kind === "refuse") refused.add(it.id);
  }
  const feed = feedItems.map((it) => rowOf(it, review, refused));

  const profiles = [];
  for (const p of own) {
    const nodes = await store.nodesIn(p.id);
    profiles.push({ id: p.id, title: str(p.fields.title) || p.id, status: str(p.fields.status), ...(str(p.fields.version_of) ? { version_of: str(p.fields.version_of) } : {}), ...(str(p.fields.note) ? { note: str(p.fields.note) } : {}), nodes: nodes.map((n) => rowOf(n, review, refused)) });
  }
  const sources = starter ? (await store.get(await store.linked(starter.id, "about", "in"))).filter((i) => i.type === "source").map((s) => ({ id: s.id, title: str(s.fields.title), url: str(s.fields.url), domain: str(s.fields.domain), note: str(s.fields.note) })) : [];
  const benches = (await store.benches()).map((b) => ({
    id: b.id,
    title: str(b.fields.title),
    status: str(b.fields.status),
    task: str(b.fields.task),
    check: str(b.fields.check),
    a: str(b.fields.a),
    b: str(b.fields.b),
    run_a: str(b.fields.run_a),
    run_b: str(b.fields.run_b),
    ...(b.fields.result ? { result: b.fields.result } : {}),
  }));

  const heard = async (n: number) => (await store.saidIn(`builder/tour-${n}`)).size > 0;
  const mine = profiles.filter((p) => !p.version_of);
  const ownNodes = mine.flatMap((p) => p.nodes);
  const steps: Step[] = [
    { key: "connected", title: "Claude Code connected", done: (await store.anyRun()), tip: "A session reported to this map." },
    { key: "told", title: "Told what the map does", done: await heard(1), tip: "The first session heard what the map records for it." },
    { key: "profile", title: "Told what a profile is", done: await heard(2), tip: "The second session heard what a profile is." },
    { key: "own", title: "A profile of your own", done: mine.length > 0, tip: "builder.make: used by your repository, part of the builder." },
    { key: "research", title: "A proven skill or hook", done: ownNodes.some((n) => n.origin === "research"), tip: "builder.adopt: brought in with its sources and evidence, as a trial." },
    { key: "feedback", title: "Improved from a run", done: feed.some((n) => n.origin === "miss" || n.origin === "refusal" || n.origin === "correction"), tip: "A miss, a refusal or a correction became a trial node." },
    { key: "bench", title: "Benchmarked a change", done: benches.some((b) => b.status === "done"), tip: "The same task under two versions, compared." },
  ];

  return { starter: starter ? { id: starter.id, title: str(starter.fields.title) } : null, steps, profiles, feed, sources, benches };
}
