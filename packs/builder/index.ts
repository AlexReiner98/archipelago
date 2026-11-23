/**
 * The builder pack: the profile every new map starts with, the Profile
 * builder. It walks a person through their first sessions, helps them make
 * a profile of their own, brings in proven skills and hooks with their
 * sources, and improves the profile from runs (misses, refusals,
 * corrections) and from benchmarks (bench.ts).
 *
 * - Seed: at the first run's begin on a map with no profile (Field's empty
 *   state and the connect card stay until then), one change set makes the
 *   builder (on, the fallback), its voices, its correction node and its
 *   starting sources (seed.ts). `builder.seed` does it by hand.
 * - Nodes: each voice is a code-made node whose wording is a node item in
 *   the builder, so only runs in it hear them, and words.set rewords them.
 *   Each speaks at a session's first prompt, beside the person's words (at
 *   session_start the agent set them aside): the tour one step per
 *   top-level session; then research, then a benchmark, once each is due.
 *   `tour-check` asks once at reply_end for a step the reply left out.
 * - Actions: builder.make, builder.adopt, builder.correct, builder.state,
 *   and the bench's (bench.ts).
 *
 * Injects graph.read, graph.watch, types.define, agent.node, agent.facts,
 * exchange.read, exchange.watch, action.register, action.invoke,
 * profile.read.
 */
import type { ActionContext, ActionInvoke, ActionRegister } from "../../spec/action.ts";
import type { AgentFacts, AgentNode, RunInfo } from "../../spec/agent.ts";
import type { Fact } from "../../spec/changeset.ts";
import type { Dispose, Id, Json } from "../../spec/common.ts";
import { Refused } from "../../spec/common.ts";
import type { ExchangeRead } from "../../spec/exchange.ts";
import type { GraphRead, GraphWatch, Item } from "../../spec/graph.ts";
import type { ProfileRead } from "../../spec/profile.ts";
import type { TypesDefine } from "../../spec/types.ts";
import type { Context, Pack } from "../../runtime/core.ts";
import { BENCH, benches, SOURCE } from "./bench.ts";
import { VOICE_SEED, adoptProblems, knownPlace, sourceLines, tellsStep, tourStep, VOICES, type AdoptInput, type Voice } from "./model.ts";
import { link, newId, seedFacts } from "./seed.ts";
import { state } from "./state.ts";
import { Store, str } from "./store.ts";

export { VOICES } from "./model.ts";

export interface BuilderConfig {
  /** Seed the builder at the first run's begin on a map with no profile. Default true. */
  seed?: boolean;
  /** A bench's times count as even within this share of the longer (default 0.2). */
  even_seconds?: number;
}

const by = { pack: "builder" };
const refuse = (code: string, message: string) => new Refused({ code, message, by });
const fill = (t: string, vars: Record<string, string>) => t.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? vars[k]! : m));

const builder: Pack<BuilderConfig> = {
  id: "builder",
  about: "The starter profile: first moments, a profile of your own, proven skills and hooks, and two ways it improves.",
  inject: ["graph.read", "graph.watch", "types.define", "agent.node", "agent.facts", "exchange.read", "exchange.watch", "action.register", "action.invoke", "profile.read"],
  async apply(ctx: Context, config: BuilderConfig = {}) {
    const graph = ctx.get<GraphRead>("graph.read");
    const exchange = ctx.get<ExchangeRead>("exchange.read");
    const profiles = ctx.get<ProfileRead>("profile.read");
    const invoke = ctx.get<ActionInvoke>("action.invoke");
    const register = ctx.get<ActionRegister>("action.register");
    const store = new Store(graph, exchange);
    const define = ctx.get<TypesDefine>("types.define");
    define.base(BENCH);
    define.base(SOURCE);

    /** The profile a run is in that is the person's own: matched, not the starter. */
    const ownOf = async (info: RunInfo): Promise<Id | undefined> => {
      const { starter } = await store.own();
      const ps = await profiles.of(info);
      return (ps.find((p) => p.by === "match" && p.id !== starter?.id) ?? ps.find((p) => p.id !== starter?.id))?.id;
    };
    const runOf = async (call: ActionContext) => {
      const run = call.caller.run;
      const info = run ? await store.run(run) : undefined;
      if (!info) throw refuse("builder.no_run", "Call it from a run: it acts on the run's repository and profile.");
      return info;
    };

    register.register({
      name: "builder.seed",
      title: "Start this map with the Profile builder",
      doc: "Done by itself at the first run on a map with no profile. Undo takes it all back.",
      input: { type: "object", properties: {} },
      async run(_input: Json, call: ActionContext) {
        if (await store.starter()) throw refuse("builder.seeded", "This map has the Profile builder already.");
        const { facts, profile } = seedFacts();
        call.write(facts);
        return { profile };
      },
    });

    register.register({
      name: "builder.make",
      title: "Make the person a profile of their own for this repository",
      doc: "Used by the run's repository (or its folder, without one), part of the Profile builder so its guidance still reaches those runs.",
      input: { type: "object", properties: { title: { type: "string" }, about: { type: "string", description: "One line on the work it is for." } } },
      async run(input: { title?: string; about?: string }, call: ActionContext) {
        const starter = await store.starter();
        if (!starter) throw refuse("builder.no_starter", "This map has no Profile builder to make a profile from.");
        const info = await runOf(call);
        const repo = str(info.facts?.repo);
        const cwd = str(info.facts?.cwd) || info.cwd || "";
        if (!repo && !cwd) throw refuse("builder.no_place", "The run has no repository or folder to make a profile for.");
        const [repoItem] = repo ? await store.get([repo]) : [];
        const folder = cwd.replace(/[\\/]+$/, "").split(/[\\/]/).at(-1) ?? "";
        const title = input.title?.trim() || str(repoItem?.fields.title) || folder || "My profile";
        const id = newId("i_");
        const facts: Fact[] = [
          ["+", id, "type", "profile"],
          ["+", id, "title", title.slice(0, 60)],
          ["+", id, "status", "on"],
          ["+", id, "made_by", info.run],
          ...link("part_of", id, starter.id),
        ];
        if (input.about?.trim()) facts.push(["+", id, "note", input.about.trim()]);
        if (repo) facts.push(...link("uses", repo, id));
        else facts.push(["+", id, "match", `cwd:${cwd}`]);
        call.write(facts);
        return { profile: id, title };
      },
    });

    /** A node through words.add, then its trial fields and its profile link, in the caller's change set. */
    const trial = async (call: ActionContext, node: { title: string; kind: string; at: string[]; words: string }, fields: Record<string, Json>, profile?: Id) => {
      const added = await call.call<{ node: string }>("words.add", node as unknown as Json);
      const facts: Fact[] = [["+", added.node, "status", "trial"]];
      for (const [k, v] of Object.entries(fields)) facts.push(["+", added.node, k, v]);
      if (profile) facts.push(...link("in_profile", added.node, profile));
      call.write(facts);
      return added.node;
    };

    register.register({
      name: "builder.adopt",
      title: "Bring a proven skill or hook into a profile, with its sources and evidence",
      doc: "Refused without a source url and a claim of evidence with its url. It enters as a trial node in the profile; the keep pack keeps or retires it by its record.",
      input: {
        type: "object",
        properties: {
          title: { type: "string" },
          kind: { enum: ["skill", "hook", "rule", "instruction"] },
          at: { type: "array", items: { type: "string" }, description: "Places: session_start, prompt, tool:<name>, file:<glob>, reply_end." },
          words: { type: "string" },
          prevents: { type: "string", description: "The words of the failure it should prevent." },
          sources: { type: "array", items: { type: "object", properties: { url: { type: "string" }, title: { type: "string" } }, required: ["url"] } },
          evidence: { type: "array", items: { type: "object", properties: { claim: { type: "string" }, url: { type: "string" } }, required: ["claim", "url"] } },
          profile: { type: "string", description: "Default: the calling run's own profile." },
        },
        required: ["title", "kind", "at", "words", "prevents", "sources", "evidence"],
      },
      async run(input: AdoptInput, call: ActionContext) {
        const problems = adoptProblems(input);
        if (problems.length) throw refuse("builder.adopt", `Not brought in:\n- ${problems.join("\n- ")}`);
        const info = call.caller.run ? await store.run(call.caller.run) : undefined;
        const profile = input.profile ?? (info ? await ownOf(info) : undefined);
        if (!profile) throw refuse("builder.no_profile", "Make the person's profile first (builder.make), or name one.");
        const node = await trial(call, { title: input.title.trim().slice(0, 80), kind: input.kind, at: input.at, words: input.words.trim() }, {
          from: "research",
          misses: input.prevents.trim(),
          sources: input.sources.map((s) => ({ url: s.url.trim(), ...(s.title ? { title: s.title } : {}) })) as unknown as Json,
          evidence: input.evidence.map((e) => ({ claim: e.claim.trim(), url: e.url.trim() })) as unknown as Json,
          ...(info ? { from_run: info.run } : {}),
        }, profile);
        return { node, profile };
      },
    });

    register.register({
      name: "builder.correct",
      title: "Write down what the person corrected, as a trial node",
      input: {
        type: "object",
        properties: {
          said: { type: "string", description: "The person's words." },
          place: { type: "string", description: "One exact place: tool:Bash, file:src/app.ts, session_start." },
          words: { type: "string", description: "What to do instead." },
          title: { type: "string" },
        },
        required: ["said", "place", "words"],
      },
      async run(input: { said: string; place: string; words: string; title?: string }, call: ActionContext) {
        const place = str(input.place).trim();
        if (!place || place.includes("*") || !knownPlace(place)) throw refuse("builder.place", `Say one exact place of the agent spec (tool:Bash, file:src/app.ts, session_start), not ${JSON.stringify(input.place)}.`);
        if (!str(input.said).trim() || !str(input.words).trim()) throw refuse("builder.correct", "Give the person's words (said) and what to do instead (words).");
        const info = call.caller.run ? await store.run(call.caller.run) : undefined;
        const profile = info ? await ownOf(info) : undefined;
        const words = input.words.trim();
        const node = await trial(call, { title: (input.title?.trim() || words.split(/(?<=[.!?])\s/)[0] || words).slice(0, 80), kind: "reflex", at: [place], words }, {
          from: "correction",
          misses: input.said.trim(),
          ...(info ? { from_run: info.run } : {}),
        }, profile);
        return { node, ...(profile ? { profile } : {}) };
      },
    });

    register.register({
      name: "builder.state",
      title: "The builder's state: first moments, profiles, sources, what improved, benches",
      doc: "What the Profile builder view shows. Writes nothing.",
      input: { type: "object", properties: {} },
      async run() {
        return (await state(store, invoke)) as unknown as Json;
      },
    });

    benches(ctx, store, config.even_seconds);

    // The voices: code-made nodes worded on the map, registered once their items exist.
    const node = ctx.get<AgentNode>("agent.node");
    const spoken = new Map<Voice, { source: Id; dispose: Dispose }>();
    const wordsOf = async (voice: Voice) => {
      const id = spoken.get(voice)?.source;
      const [it] = id ? await store.get([id]) : [];
      return it && it.fields.status !== "retired" ? str(it.fields.words).trim() : "";
    };
    /** Each voice's tour step, its heard runs other than this one. */
    const heard = async (run: string, n: 1 | 2 | 3) => [...(await store.saidIn(`builder/tour-${n}`))].filter((r) => r !== run).length;
    const due = async (voice: Voice, info: RunInfo): Promise<Record<string, string> | null> => {
      if (info.parent || info.facts?.parent) return null; // a subagent is no new session
      const { starter, own } = await store.own();
      if (!starter) return null;
      const mine = own.filter((p) => !p.fields.version_of);
      const step = /^builder\/tour-(\d)$/.exec(voice);
      if (step) {
        const at = tourStep({ 1: await heard(info.run, 1), 2: await heard(info.run, 2), 3: await heard(info.run, 3) }, mine.length > 0);
        return at === Number(step[1]) ? {} : null;
      }
      const profile = (await ownOf(info)) ?? mine[0]?.id;
      const p = mine.find((x) => x.id === profile);
      if (!p) return null;
      const nodes = await store.nodesIn(p.id);
      const researched = nodes.some((n) => n.fields.from === "research");
      if (voice === VOICES.research) {
        if (researched) return null;
        const sources = (await store.get(await store.linked(starter.id, "about", "in"))).filter((i) => i.type === "source" && i.fields.status !== "superseded");
        return { profile: str(p.fields.title), sources: sourceLines(sources.map((s) => ({ title: str(s.fields.title), url: str(s.fields.url), domain: str(s.fields.domain) }))) };
      }
      if (voice === VOICES.bench) {
        if (!researched || !nodes.some((n) => n.fields.status === "trial")) return null;
        const already = (await store.linked(p.id, "about", "in")).length && (await store.get(await store.linked(p.id, "about", "in"))).some((i) => i.type === "bench");
        return already ? null : { profile: `${str(p.fields.title)} (${p.id})` };
      }
      return null;
    };
    const sync = async () => {
      const starter = await store.starter();
      const items: Item[] = starter ? (await store.nodesIn(starter.id)).filter((i) => typeof i.fields.voice === "string") : [];
      for (const voice of Object.values(VOICES)) {
        const item = items.find((i) => i.fields.voice === voice);
        const had = spoken.get(voice);
        if (had && had.source === item?.id) continue;
        if (had) (void had.dispose(), spoken.delete(voice));
        if (!item) continue;
        const dispose = voice === VOICES.check
          ? node.node({
              name: voice.slice("builder/".length),
              kind: "rule",
              title: str(item.fields.title) || voice,
              at: ["reply_end"],
              source: item.id,
              async speak(moment, run) {
                if (run.parent || run.facts?.parent || tellsStep(moment.input)) return null;
                const events = await store.events(moment.run);
                if (events.some((e) => e.kind === "refuse" && e.node === "builder/tour-check")) return null;
                const said = events.find((e) => e.kind === "say" && /^builder\/tour-\d$/.test(e.node ?? ""));
                const step = said && VOICE_SEED.find((v) => v.voice === said.node);
                const words = step ? await wordsOf(voice) : "";
                return words ? { refuse: fill(words, { step: step!.title.replace(/^First moments \d: /, "") }), code: "ask" } : null;
              },
            })
          : node.node({
              name: voice.slice("builder/".length),
              kind: "instruction",
              title: str(item.fields.title) || voice,
              at: ["prompt"],
              source: item.id,
              async speak(moment, run) {
                if (!moment.places.includes("prompt")) return null;
                const vars = await due(voice, run);
                if (!vars) return null;
                const words = await wordsOf(voice);
                return words ? { say: fill(words, vars) } : null;
              },
            });
        spoken.set(voice, { source: item.id, dispose });
      }
    };
    ctx.get<GraphWatch>("graph.watch").watch({ types: ["profile", "in_profile"] }, () => void sync().catch((e) => ctx.runtime.report(ctx.fiber, e)));
    await sync();

    // The first run on a map with no profile seeds the builder, before its session_start is reached.
    let seeding: Promise<void> | undefined;
    ctx.get<AgentFacts>("agent.facts").source({
      name: "seed",
      async facts() {
        if (config.seed === false) return null;
        seeding ??= (async () => {
          if ((await store.profiles()).length) return;
          const out = await invoke.invoke({ action: "builder.seed", input: {}, authority: { of: "agent", basis: "the builder pack: the first run on a map with no profile" }, reason: "Start the map with the Profile builder" });
          if (!out.ok) ctx.runtime.report(ctx.fiber, new Error(out.refused.message));
          await sync();
        })();
        await seeding;
        return null;
      },
    });
  },
};

export default builder;
