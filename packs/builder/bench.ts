/**
 * Benchmarks: one task under two profile versions, compared by the record.
 *
 * - `builder.version` copies a profile into version B: the same nodes and
 *   parts, no `uses` links and no match, so no run lands in it unless placed.
 * - `builder.bench` makes a bench item: the task, a check command, A and B.
 * - `builder.side` says the next subagent the calling run starts is that
 *   side's: the fact source places it (`profiles` the side, every other
 *   profile but the side's parts dropped) and records the run on the bench.
 * - When both runs have ended, `builder.result` measures each from its
 *   events (the check's last call, failed calls, refusals, calls, time) and
 *   writes the comparison on the bench. It can be asked again at any time.
 */
import type { ActionContext, ActionInvoke, ActionRegister } from "../../spec/action.ts";
import type { AgentFacts, RunInfo } from "../../spec/agent.ts";
import type { Fact } from "../../spec/changeset.ts";
import type { Id, Json } from "../../spec/common.ts";
import { Refused } from "../../spec/common.ts";
import type { ExchangeWatch } from "../../spec/exchange.ts";
import type { BaseDef } from "../../spec/types.ts";
import type { Context } from "../../runtime/core.ts";
import { compare, measure, sideFacts } from "./model.ts";
import { link, newId } from "./seed.ts";
import { str, type Store } from "./store.ts";

export const BENCH: BaseDef = {
  name: "bench",
  doc: "One task run under two profile versions, compared by the record.",
  statuses: { open: ["ready", "running"], closed: ["done"] },
  fields: {
    task: { kind: "text", doc: "What each run is asked to do." },
    check: { kind: "text", doc: "A command whose last run in each run says whether it worked." },
    a: { kind: "text", doc: "Version A: a profile's id." },
    b: { kind: "text", doc: "Version B: a profile's id." },
    run_a: { kind: "text", doc: "The run placed in A." },
    run_b: { kind: "text", doc: "The run placed in B." },
    result: { kind: "json", doc: "Each run's measures and the comparison (builder.result)." },
  },
};

/** Where research starts: a page to read, for a domain. */
export const SOURCE: BaseDef = {
  name: "source",
  doc: "A page research starts from: official docs or a maintained project's own guidance.",
  statuses: { open: ["current"], closed: ["superseded"] },
  fields: {
    url: { kind: "text", doc: "Its web address." },
    domain: { kind: "text", doc: "The kind of work it is for: claude-code, typescript, python." },
  },
};

const by = { pack: "builder" };
const refuse = (code: string, message: string) => new Refused({ code, message, by });

type Side = "a" | "b";

export function benches(ctx: Context, store: Store, even?: number) {
  const register = ctx.get<ActionRegister>("action.register");
  const invoke = ctx.get<ActionInvoke>("action.invoke");
  /** Per parent run: the sides its next subagents are placed in, in order. */
  const pending = new Map<string, { bench: Id; side: Side; profile: Id }[]>();
  /** Runs placed, with their facts, so a later begin of the same run keeps them; and the bench each is on. */
  const placed = new Map<string, { facts: Record<string, string[]>; bench: Id }>();

  const benchItem = async (id: Id) => {
    const [it] = await store.get([id]);
    if (!it || it.type !== "bench") throw refuse("builder.no_bench", `There is no bench ${id}.`);
    return it;
  };
  const profileItem = async (id: Id) => {
    const [it] = await store.get([id]);
    if (!it || it.type !== "profile") throw refuse("builder.no_profile", `There is no profile ${id}.`);
    return it;
  };
  const setField = (facts: Fact[], id: Id, fields: Record<string, unknown>, field: string, value: Json) => {
    if (fields[field] !== undefined) facts.push(["-", id, field, fields[field] as Json]);
    facts.push(["+", id, field, value]);
  };

  register.register({
    name: "builder.version",
    title: "Copy a profile into a version to benchmark against",
    doc: "Version B holds the same nodes and is part of the same profiles; nothing uses it, so only a bench's run is placed in it. Change it, then bench it against the profile.",
    input: { type: "object", properties: { profile: { type: "string" }, title: { type: "string" } }, required: ["profile"] },
    async run(input: { profile: Id; title?: string }, call: ActionContext) {
      const a = await profileItem(input.profile);
      const b = newId("i_");
      const facts: Fact[] = [
        ["+", b, "type", "profile"],
        ["+", b, "title", input.title?.trim() || `${str(a.fields.title) || a.id} · B`],
        ["+", b, "status", "on"],
        ["+", b, "version_of", a.id],
      ];
      for (const part of await store.linked(a.id, "part_of", "out")) facts.push(...link("part_of", b, part));
      for (const node of await store.linked(a.id, "in_profile", "in")) facts.push(...link("in_profile", node, b));
      call.write(facts);
      return { profile: b };
    },
  });

  register.register({
    name: "builder.bench",
    title: "A task to run under two profile versions",
    input: {
      type: "object",
      properties: { task: { type: "string" }, check: { type: "string", description: "A command whose exit says it worked, such as npm test." }, a: { type: "string" }, b: { type: "string" }, title: { type: "string" } },
      required: ["task", "a", "b"],
    },
    async run(input: { task: string; check?: string; a: Id; b: Id; title?: string }, call: ActionContext) {
      if (!input.task?.trim()) throw refuse("builder.task", "A bench needs its task.");
      if (input.a === input.b) throw refuse("builder.same", "A and B must be two profiles.");
      const [a, b] = [await profileItem(input.a), await profileItem(input.b)];
      const id = newId("i_");
      const facts: Fact[] = [
        ["+", id, "type", "bench"],
        ["+", id, "title", (input.title?.trim() || `${str(a.fields.title)} vs ${str(b.fields.title)}: ${input.task.trim()}`).slice(0, 80)],
        ["+", id, "status", "ready"],
        ["+", id, "task", input.task.trim()],
        ["+", id, "a", a.id],
        ["+", id, "b", b.id],
        ...link("about", id, a.id),
        ...link("about", id, b.id),
      ];
      if (input.check?.trim()) facts.push(["+", id, "check", input.check.trim()]);
      call.write(facts);
      return { bench: id };
    },
  });

  register.register({
    name: "builder.side",
    title: "The next subagent this run starts runs a bench's side",
    doc: "Then start one subagent with the bench's task and check, and wait for it before the other side: subagents are placed in the order they begin.",
    input: { type: "object", properties: { bench: { type: "string" }, side: { enum: ["a", "b"] } }, required: ["bench", "side"] },
    async run(input: { bench: Id; side: Side }, call: ActionContext) {
      const run = call.caller.run;
      if (!run) throw refuse("builder.no_run", "Only a run can start a bench's side: its next subagent runs it.");
      if (input.side !== "a" && input.side !== "b") throw refuse("builder.side", "side is a or b.");
      const bench = await benchItem(input.bench);
      if (bench.fields.status === "done") throw refuse("builder.done", "That bench has its result already: make a new one.");
      const profile = str(bench.fields[input.side]);
      const queue = pending.get(run) ?? [];
      queue.push({ bench: bench.id, side: input.side, profile });
      pending.set(run, queue);
      if (bench.fields.status === "ready") call.write([["-", bench.id, "status", "ready"], ["+", bench.id, "status", "running"]]);
      return { bench: bench.id, side: input.side, profile, task: str(bench.fields.task), check: str(bench.fields.check) };
    },
  });

  register.register({
    name: "builder.ran",
    title: "Record the run placed in a bench's side",
    input: { type: "object", properties: { bench: { type: "string" }, side: { enum: ["a", "b"] }, run: { type: "string" } }, required: ["bench", "side", "run"] },
    async run(input: { bench: Id; side: Side; run: string }, call: ActionContext) {
      const bench = await benchItem(input.bench);
      const facts: Fact[] = [];
      setField(facts, bench.id, bench.fields, `run_${input.side}`, input.run);
      call.write(facts);
      return { bench: bench.id };
    },
  });

  const result = async (id: Id, call?: ActionContext) => {
    const bench = await benchItem(id);
    const [ra, rb] = [str(bench.fields.run_a), str(bench.fields.run_b)];
    const check = str(bench.fields.check) || undefined;
    const ma = ra ? measure(ra, await store.events(ra), check) : undefined;
    const mb = rb ? measure(rb, await store.events(rb), check) : undefined;
    const out = { a: ma ?? null, b: mb ?? null, ...(ma && mb ? compare(ma, mb, even) : {}) };
    const done = !!(ma?.ended && mb?.ended);
    if (call && done) {
      const facts: Fact[] = [];
      setField(facts, bench.id, bench.fields, "result", out as unknown as Json);
      if (bench.fields.status !== "done") setField(facts, bench.id, bench.fields, "status", "done");
      call.write(facts);
    }
    return { bench: bench.id, done, ...out };
  };

  register.register({
    name: "builder.result",
    title: "Compare a bench's two runs",
    doc: "Each run's measures from its events, and which did better: the check first, then fewer failed calls, refusals, calls and seconds. Written on the bench once both runs have ended.",
    input: { type: "object", properties: { bench: { type: "string" } }, required: ["bench"] },
    async run(input: { bench: Id }, call: ActionContext) {
      return (await result(input.bench, call)) as unknown as Json;
    },
  });

  // A bench's run placed when it begins: its facts name its side, and the run is recorded on the bench.
  ctx.get<AgentFacts>("agent.facts").source({
    name: "bench",
    async facts(info: RunInfo) {
      const had = placed.get(info.run);
      if (had) return had.facts;
      const parent = str(info.facts?.parent) || info.parent;
      const queue = parent ? pending.get(parent) : undefined;
      const next = queue?.shift();
      if (!next) return null;
      const keep = new Set([next.profile]);
      for (let grew = true; grew; ) {
        grew = false;
        for (const p of [...keep]) for (const part of await store.linked(p, "part_of", "out")) if (!keep.has(part)) (keep.add(part), (grew = true));
      }
      const facts = sideFacts(next.profile, keep, (await store.profiles()).map((p) => p.id)) as Record<string, string[]>;
      placed.set(info.run, { facts, bench: next.bench });
      void invoke
        .invoke({ action: "builder.ran", input: { bench: next.bench, side: next.side, run: info.run }, authority: { of: "agent", basis: "the builder pack: a bench's side began" }, reason: `Run ${info.run} runs side ${next.side}` })
        .then((o) => o.ok || ctx.runtime.report(ctx.fiber, new Error(o.refused.message)));
      return facts;
    },
  });

  // Both runs ended: the result is written, one bench's at a time (two ends at once would write it twice).
  let writing: Promise<unknown> = Promise.resolve();
  ctx.get<ExchangeWatch>("exchange.watch").watch({ kinds: ["end"] }, (e) => {
    const p = placed.get(e.run);
    if (!p) return;
    writing = writing.then(async () => {
      const [bench] = await store.get([p.bench]);
      if (!bench || bench.fields.status === "done") return;
      const o = await invoke.invoke({ action: "builder.result", input: { bench: p.bench }, authority: { of: "agent", basis: "the builder pack: a bench's run ended" }, reason: "Compare the bench's runs" });
      if (!o.ok) ctx.runtime.report(ctx.fiber, new Error(o.refused.message));
    });
  });
}
