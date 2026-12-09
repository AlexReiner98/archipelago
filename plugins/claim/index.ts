/**
 * The claim plugin: agents, working on one repository at once (in one folder,
 * in worktrees of it, or on other machines) agree on a shared plan, kept on
 * the map. An agent claims the files it will write, with what it means to do
 * (`claim.take`, through MCP's `do`), and is refused, in words, when another
 * live run holds any of them; it can wait for them. It lets go with
 * `claim.drop`, and its claims end with its session (or when it is quiet for
 * `quiet_min`). Nothing stops an agent's own edits: the map refuses only its
 * own actions (#129). Git still catches what two agents changed at merge.
 *
 * The plan is on the map: a `plan` item per repository (or folder, or the
 * map itself), and an `intent` part_of it for each claim, with its files,
 * branch and a note naming them, so `recall` finds who holds a file. An
 * intent is `doing` while held, `done` when its run let go or ended, and
 * `dropped` when it gave the work up. An intent that waited for another
 * depends_on it. Like any change it is undone with history; the holds
 * follow the map (graph.watch).
 *
 * What is not on the map (runs heard, claims turned away, waits) is in the
 * map's database (store.ts), so two servers serving one map hold agents to
 * one plan.
 *
 * Injects action.register, action.invoke, exchange.watch, graph.read,
 * graph.watch and types.define; provides its own `claim.read` (the plan, and
 * a watch on it) for the page.
 */
import { runName, type RunInfo } from "../../spec/agent.ts";
import type { ActionContext, ActionInvoke, ActionRegister } from "../../spec/action.ts";
import type { Fact } from "../../spec/changeset.ts";
import type { Dispose, Id, Json } from "../../spec/common.ts";
import { Refused } from "../../spec/common.ts";
import type { ExchangeWatch } from "../../spec/exchange.ts";
import type { GraphRead, GraphWatch, Item } from "../../spec/graph.ts";
import { LIMIT_MAX } from "../../spec/graph.ts";
import type { FlavourDef, TypesDefine } from "../../spec/types.ts";
import type { Context, Plugin } from "../../runtime/core.ts";
import type { Where } from "../../runtime/store.ts";
import { ClaimStore } from "./store.ts";
import {
  absOf,
  heldByOther,
  HERE,
  INTENT,
  intentOf,
  norm,
  PLAN,
  planWords,
  REPO,
  scopeTitle,
  type Hold,
  type IntentView,
  type PlanState,
  type PlanView,
  type Wait,
} from "./plan.ts";

export * from "./plan.ts";

/**
 * Minutes a run may be quiet and still hold its files. An agent edits files
 * between its calls to the map, which hears none of those edits now, so this
 * is longer than a turn: an hour.
 */
export const QUIET_MIN = 60;

/** The longest one claim.take waits for a held file, in seconds: under a harness's tool call timeout, so the agent sees the answer and can call again. */
export const WAIT_MAX = 25;
/** Seconds a run the map has not heard from keeps its holds (a hold left on the map by a server that restarted): counted from the later of its claim and the server's start. A live run is heard again at its next step. */
export const UNHEARD_S = 120;
const WAKE_MS = 5_000;

/** Intents kept to show, per plan: the open ones and the latest closed. */
export const SHOW_PER_PLAN = 40;
/** Plans shown, the latest first. */
export const SHOW_PLANS = 12;
/** Pages read when the plugin loads, to find the open intents (LIMIT_MAX each). */
const LOAD_PAGES = 20;

export const PLAN_DEF: FlavourDef = {
  name: PLAN,
  base: "work",
  doc: "The shared plan of the agents working on one repository or folder: its intents are part_of it.",
  trial: false,
  fields: {
    scope: { kind: "text", doc: "What the agents share: repo:host/owner/name, or a folder." },
  },
};

export const INTENT_DEF: FlavourDef = {
  name: INTENT,
  base: "work",
  doc: "What one agent claimed to do and the files it holds for it: doing while held, done when its run ended, dropped when let go. depends_on the intents it waited for.",
  trial: false,
  fields: {
    run: { kind: "text", doc: "The run that claimed it." },
    agent: { kind: "text", doc: "The run's name, as people see it." },
    files: { kind: "json", doc: "The paths it holds, relative to the repository or folder; a folder ends in /." },
    scope: { kind: "text", doc: "Its plan's scope." },
    branch: { kind: "text", doc: "The branch the run works on." },
    folder: { kind: "text", doc: "The run's folder, when the map knows it: a checkout of the repository." },
    asked: { kind: "text", doc: "When it was first asked for, when it waited for another run to let go." },
    since: { kind: "text", doc: "When it was claimed." },
    ended: { kind: "text", doc: "When it was done or dropped." },
  },
};

/** `claim.read`: the plan now, and each change to it. */
export interface ClaimRead {
  plan(): Promise<PlanState>;
  watch(on: (plan: PlanState) => void): Dispose;
}

export interface ClaimConfig {
  /** What two runs share when they share a file: their repository (`repo` in claim.take, else the run's `remote` fact; the default), so two worktrees or clones of one repository are held apart too; or only their folder. */
  by?: "folder" | "repo";
  /** Where the map's database is (runtime/store.ts): `{ dir }` or `{ url }`. What is not on the map (runs heard, claims turned away, waits) is kept in its schema `claim`, so two servers hold agents to one plan. None: in memory. */
  store?: Where;
  /** Minutes quiet before a run's holds go. */
  quiet_min?: number;
  /** Seconds a run the map has not heard from keeps its holds. */
  unheard_s?: number;
}

const newId = () => `i_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
/** An intent's note: who holds which files, on which branch, so `recall` finds it by a file's path. */
export const noteOf = (agent: string, files: string[], branch?: string) =>
  `${agent} holds ${files.join(", ")}${branch ? ` on branch ${branch}` : ""}. Another agent that needs them waits with do claim.take and wait_s.`;
/** A repository as claim.take is given it: `host/owner/name`, from a URL or a remote. */
export const repoKey = (repo: string) =>
  repo
    .trim()
    .replace(/^[a-z+]+:\/\//i, "")
    .replace(/^[^@/]+@([^:/]+):/, "$1/")
    .replace(/\.git$/, "")
    .replace(/\/+$/, "")
    .toLowerCase();

const same = (a: Json | undefined, b: Json | undefined) => JSON.stringify(a) === JSON.stringify(b);
/** The facts that move one field from `old` to `now`. */
const move = (id: Id, field: string, old: Json | undefined, now: Json | undefined): Fact[] =>
  same(old, now) ? [] : [...(old !== undefined ? [["-", id, field, old] as Fact] : []), ...(now !== undefined ? [["+", id, field, now] as Fact] : [])];

const claim: Plugin<ClaimConfig> = {
  id: "claim",
  about: "Agents in one repository say which files they will change, so they don't collide.",
  category: "agents",
  inject: ["action.register", "action.invoke", "exchange.watch", "graph.read", "graph.watch", "types.define"],
  async apply(ctx: Context, config: ClaimConfig = {}) {
    const define = ctx.get<TypesDefine>("types.define");
    define.flavour(PLAN_DEF);
    define.flavour(INTENT_DEF);
    const graph = ctx.get<GraphRead>("graph.read");
    const invoke = ctx.get<ActionInvoke>("action.invoke");

    const quietMs = (config.quiet_min ?? QUIET_MIN) * 60_000;
    const unheardMs = (config.unheard_s ?? UNHEARD_S) * 1000;
    if (config.store?.dir) {
      const { mkdir } = await import("node:fs/promises");
      await mkdir(config.store.dir, { recursive: true });
    }
    // Runs heard, claims turned away and waits: in the map's database, not this process.
    const store = await ClaimStore.open(config.store ?? {});
    // The open intents on the map of runs no server has heard (from before a restart that lost them, or quiet) go after unheardMs from this start.
    const started = Date.now();
    /** Plans by scope, and the intents to show: the map's, as last read or written. */
    const plans = new Map<string, { id: Id; title: string }>();
    const intents = new Map<Id, IntentView>();
    const watchers = new Set<(p: PlanState) => void>();
    // Runs waiting in claim.take for a file to come free: woken at each change.
    const waiting = new Set<() => void>();

    /** Every hold now: each file of each intent held. */
    const holdsNow = async (): Promise<Hold[]> => {
      const out: Hold[] = [];
      const open = [...intents.values()].filter((i) => i.status === "doing");
      const known = await store.known([...new Set(open.map((i) => i.run))]);
      for (const i of open) {
        const unheard = !known.has(i.run);
        for (const file of i.files) out.push({ scope: i.scope, file, run: i.run, title: i.agent, intent: i.title, how: "claimed", since: i.since, ...(i.branch ? { branch: i.branch } : {}), ...(i.folder ? { where: i.folder } : {}), item: i.id, ...(unheard ? { unheard: true as const } : {}) });
      }
      return out;
    };
    const plansNow = (): PlanView[] => {
      const by = new Map<Id, PlanView>();
      for (const [scope, p] of plans) by.set(p.id, { id: p.id, scope, title: p.title, intents: [] });
      for (const i of intents.values()) if (i.plan) by.get(i.plan)?.intents.push(i);
      const last = (p: PlanView) => p.intents.reduce((m, i) => (i.ended ?? (i.status === "doing" ? "~" : i.since)) > m ? (i.ended ?? (i.status === "doing" ? "~" : i.since)) : m, "");
      return [...by.values()]
        .filter((p) => p.intents.length)
        .map((p) => ({ ...p, intents: p.intents.sort((a, b) => a.since.localeCompare(b.since)) }))
        .sort((a, b) => last(b).localeCompare(last(a)))
        .slice(0, SHOW_PLANS);
    };
    const state = async (): Promise<PlanState> => ({ plans: plansNow(), holds: await holdsNow(), waits: await store.waits(), turned: await store.turned(), prevented: await store.prevented() });
    const changed = () => {
      for (const wake of [...waiting]) wake();
      if (!watchers.size) return;
      void state().then(
        (s) => {
          for (const w of watchers) w(s);
        },
        (err) => ctx.runtime.report(ctx.fiber, err),
      );
    };
    /** Keeps the open intents and the latest closed ones of each plan. */
    const trim = () => {
      const byPlan = new Map<string, IntentView[]>();
      for (const i of intents.values()) if (i.status !== "doing") byPlan.set(i.scope, [...(byPlan.get(i.scope) ?? []), i]);
      for (const list of byPlan.values()) {
        list.sort((a, b) => (b.ended ?? b.since).localeCompare(a.ended ?? a.since));
        for (const old of list.slice(SHOW_PER_PLAN)) intents.delete(old.id);
      }
    };

    /** What a claim shares: the repository it names, else the run's (its `remote` fact), else its folder, else the map itself. */
    const scopeOf = (r: RunInfo, repo?: string) => {
      if (config.by !== "folder" && repo && repoKey(repo)) return REPO + repoKey(repo);
      const remote = typeof r.facts?.remote === "string" ? r.facts.remote : undefined;
      if (config.by !== "folder" && remote) return REPO + remote;
      return r.cwd ? norm(r.cwd) : HERE;
    };
    /** A run's branch: the one claim.take is given, else its `branch` fact. The map reads no folder: a session's may be on another machine. */
    const branchOf = (r: RunInfo, given?: string): string | undefined => {
      const b = given?.trim() || (typeof r.facts?.branch === "string" ? r.facts.branch : "");
      return b && b !== "HEAD" ? b : undefined;
    };
    /** Words for a run that must wait on a holder on another branch: wait, then merge. Empty on the same branch, or when either is unknown. */
    const mergeWords = (mine: string | undefined, other: Hold) =>
      other.branch && mine && other.branch !== mine
        ? ` They work on branch ${other.branch}: their change reaches yours only by merge. Once they let go, run \`git merge ${other.branch}\` before you edit, so your work builds on theirs.`
        : "";
    /** Words for a hold whose run this server has not heard from: it goes on its own, or claim.release ends it now. */
    const unheardWords = (h: Hold) =>
      h.unheard ? ` The map has not heard from that run since it restarted: its holds go on their own within ${Math.round(unheardMs / 1000)} s, or claim.release {"run": "${h.run}"} ends them now.` : "";
    const seen = (r: RunInfo) => store.seen(r);

    /** A run ended or went quiet: its intents are done, on the map. */
    const releasing = new Set<string>();
    const release = async (run: string) => {
      const open = [...intents.values()].some((i) => i.run === run && i.status === "doing");
      if (open && !releasing.has(run)) {
        releasing.add(run);
        void invoke
          .invoke({ action: "claim.release", input: { run }, authority: { of: "agent", basis: "the run ended or went quiet" }, reason: "A run's claims end with it" })
          // Tried again at the next expiry when it failed: a hold the map could not close is not left for good.
          .catch(() => undefined)
          .finally(() => releasing.delete(run));
      }
    };
    // Runs that went quiet let go, each time the plan is read. So do the intents of runs this server has not heard from
    // (left open on the map by a server that restarted), once unheard that long after the claim and the server's start.
    const expire = async () => {
      const now = Date.now();
      for (const run of await store.quiet(now - quietMs)) await release(run);
      const open = [...intents.values()].filter((i) => i.status === "doing");
      const known = await store.known([...new Set(open.map((i) => i.run))]);
      for (const i of open) if (!known.has(i.run) && now - Math.max(Date.parse(i.since) || 0, started) > unheardMs) await release(i.run);
    };
    /** A run is live while the map hears it: seen, and not quiet. */
    const live = async (run: string) => {
      const r = await store.run(run);
      return !!r && Date.now() - r.last <= quietMs;
    };

    // The map as it is: plans, then the open intents and the latest closed, with what each built on.
    const readAfter = async (id: Id): Promise<Id[]> => (await graph.links(id, { type: "depends_on", dir: "out" }, { limit: LIMIT_MAX })).items.map((l) => l.to);
    const readPlanOf = async (id: Id): Promise<Id | undefined> => (await graph.links(id, { type: "part_of", dir: "out" }, { limit: 10 })).items.map((l) => l.to).find((to) => [...plans.values()].some((p) => p.id === to));
    const load = async () => {
      let after: string | undefined;
      for (let n = 0; n < LOAD_PAGES; n++) {
        const page = await graph.of(PLAN, { limit: LIMIT_MAX, ...(after ? { after } : {}) });
        for (const p of page.items) if (typeof p.fields.scope === "string") plans.set(p.fields.scope, { id: p.id, title: String(p.fields.title ?? "Shared plan") });
        if (!page.next) break;
        after = page.next;
      }
      after = undefined;
      const found: Item[] = [];
      for (let n = 0; n < LOAD_PAGES; n++) {
        const page = await graph.of(INTENT, { limit: LIMIT_MAX, ...(after ? { after } : {}) });
        found.push(...page.items);
        if (!page.next) break;
        after = page.next;
      }
      for (const item of found) {
        const v = intentOf(item);
        if (v) intents.set(v.id, v);
      }
      trim();
      for (const v of intents.values()) intents.set(v.id, { ...v, after: await readAfter(v.id), plan: await readPlanOf(v.id) });
    };
    await load();

    // The map is the truth: an intent changed by anyone (undo above all) is read again, and the holds follow.
    ctx.effect(() =>
      ctx.get<GraphWatch>("graph.watch").watch({ types: [INTENT, PLAN, "depends_on", "part_of"] }, (change) => {
        const ids = new Set<Id>();
        for (const [, id, field, value] of change.facts) {
          ids.add(id);
          if (field === "from" && typeof value === "string") ids.add(value);
        }
        void (async () => {
          const items = await graph.get([...ids].slice(0, LIMIT_MAX));
          let any = false;
          for (const [k, id] of [...ids].entries()) {
            const item = items[k];
            if (item?.type === PLAN && typeof item.fields.scope === "string") (plans.set(item.fields.scope, { id, title: String(item.fields.title ?? "Shared plan") }), (any = true));
            if (item?.type === INTENT) {
              const v = intentOf(item, await readAfter(id), await readPlanOf(id));
              if (v) (intents.set(id, v), (any = true));
            } else if (!item && intents.has(id)) (intents.delete(id), (any = true));
          }
          if (any) (trim(), changed());
        })();
      }),
    );

    // What the exchange says of runs, kept in the order it said it.
    let heard: Promise<unknown> = Promise.resolve();
    const inTurn = (fn: () => Promise<unknown>) => {
      heard = heard.then(fn).catch((err) => ctx.runtime.report(ctx.fiber, err));
    };
    ctx.effect(() =>
      ctx.get<ExchangeWatch>("exchange.watch").watch({}, (e) => {
        if (e.kind === "end") {
          inTurn(async () => (await store.ended(e.run), await release(e.run)));
        } else if (e.kind === "begin" && e.detail && typeof e.detail === "object") inTurn(() => seen(e.detail as unknown as RunInfo));
        else inTurn(() => store.heard(e.run));
      }),
    );

    const reg = ctx.get<ActionRegister>("action.register");
    const runOf = async (call: ActionContext): Promise<RunInfo> => {
      const id = call.caller.run;
      // A session's first call may come before its start is heard here: hear what the exchange said first.
      if (id && !(await store.run(id))) await heard;
      const r = id ? await store.run(id) : undefined;
      if (!r) throw new Refused({ code: "claim.no_run", message: "Only an agent in a session can hold files: call this through do, from a session the map knows.", by: { plugin: "claim" } });
      await store.heard(r.info.run);
      return r.info;
    };
    /** The run that calls, to let go: one this server has not heard from yet (it restarted since the claim) still lets go of its own intents, by their folder. */
    const ownerOf = async (call: ActionContext): Promise<{ run: string; cwd?: string }> => {
      const id = call.caller.run;
      const open = id && !(await store.run(id)) ? [...intents.values()].find((i) => i.run === id && i.status === "doing") : undefined;
      if (!id || !open) return runOf(call);
      return { run: id, ...(open.folder ? { cwd: open.folder } : {}) };
    };
    const openOf = (run: string) => [...intents.values()].filter((i) => i.run === run && i.status === "doing");
    /** The facts that close an intent, and the view after. */
    const close = (i: IntentView, status: "done" | "dropped", at: string): Fact[] => {
      intents.set(i.id, { ...i, status, ended: at });
      return [...move(i.id, "status", i.status, status), ...move(i.id, "ended", i.ended, at)];
    };

    /** How long a claim holds, in words for the agent that took it. */
    const holdsUntil = () =>
      `Held until you do claim.drop (do it once your change is committed), or your session ends or is quiet ${Math.round(quietMs / 60_000)} minutes. Nothing stops an edit: other agents keep to the plan by claiming first.`;

    reg.register({
      name: "claim.take",
      title: "Claim files before you change them, so other agents don't change them too",
      doc: "Puts the claim on the shared plan, on the map: an intent with its files, held until claim.drop or the session ends. Refused, holding nothing, when another agent holds any of them: the refusal names it, what it is doing and its branch. With wait_s, waits for them; the intent then depends_on the ones it waited for. Recall type:intent is:open to see what is held.",
      input: {
        type: "object",
        required: ["files", "intent"],
        properties: {
          files: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 50, description: "Paths relative to the repository's top; a folder ends in /" },
          intent: { type: "string", description: "What you will do there, in a few words" },
          repo: { type: "string", description: "The repository, as its remote names it (github.com/owner/name): agents in worktrees and clones of one repository share its plan. Without it, the map's own plan" },
          branch: { type: "string", description: "The branch you work on: an agent waiting for these files is told to merge it" },
          wait_s: { type: "number", minimum: 0, maximum: WAIT_MAX, description: `Seconds to wait for files another agent holds to come free (at most ${WAIT_MAX}); without it, refused at once` },
        },
      },
      async run(input: { files: string[]; intent: string; repo?: string; branch?: string; wait_s?: number }, call) {
        const r = await runOf(call);
        await expire();
        const scope = scopeOf(r, input.repo);
        const branch = branchOf(r, input.branch);
        const intent = input.intent.trim();
        if (!intent) throw new Refused({ code: "claim.intent", message: "Say what you will do there, as intent: a few words.", by: { plugin: "claim" } });
        const files = [...new Set(input.files.map((f) => norm(f, r.cwd)).filter(Boolean))];
        const clashOf = async () => {
          const holds = await holdsNow();
          return files.map((f) => heldByOther(holds, scope, f, r.run, absOf(f, r.cwd))).find(Boolean);
        };
        let clash = await clashOf();
        // Holders this run waited for: it builds on their intents, and merges their branches when they are on another.
        const merge = new Set<string>();
        const built = new Set<Id>();
        const note = () => {
          if (!clash) return;
          if (mergeWords(branch, clash)) merge.add(clash.branch!);
          if (clash.item) built.add(clash.item);
        };
        note();
        const until = Date.now() + Math.min(Math.max(input.wait_s ?? 0, 0), WAIT_MAX) * 1000;
        const queued: Wait = { scope, run: r.run, title: runName(r), files, intent, since: new Date().toISOString(), ...(branch ? { branch } : {}) };
        const asked = clash ? queued.since : undefined;
        const wait = clash && Date.now() < until ? await store.wait(queued, until) : undefined;
        if (wait !== undefined) changed();
        while (clash && Date.now() < until) {
          // Woken by any change to the plan, or each few seconds to let quiet holders' holds go.
          await new Promise<void>((ok) => {
            const wake = () => (waiting.delete(wake), clearTimeout(t), ok());
            const t = setTimeout(wake, Math.min(WAKE_MS, Math.max(until - Date.now(), 0)));
            waiting.add(wake);
          });
          await expire();
          await store.heard(r.run);
          clash = await clashOf();
          note();
        }
        if (wait !== undefined) await store.waited(wait);
        if (clash) {
          // Turned away: kept, for the view and the count.
          await store.turn({ scope, file: clash.file, run: r.run, title: runName(r), holder: clash.run, holder_title: clash.title, intent: clash.intent, tool: "claim.take", time: new Date().toISOString() });
          changed();
          throw new Refused({
            code: "claim.held",
            message: `${clash.title} holds ${clash.file}${clash.intent ? ` (${clash.intent})` : ""}${clash.branch ? ` on branch ${clash.branch}` : ""}${input.wait_s ? `, still, after ${Math.round(input.wait_s)}s` : ""}.${unheardWords(clash)} Don't edit it while they hold it. Do claim.take again with wait_s (up to ${WAIT_MAX}) to wait for it, then re-read it, since it changed; or claim other files.${mergeWords(branch, clash)}`,
            by: { plugin: "claim" },
            detail: { holder: clash.run, file: clash.file, ...(clash.item ? { intent: clash.item } : {}) },
          });
        }

        // On the map: the plan for this scope, then the intent part_of it (the run's open one with the same words grows).
        const facts: Fact[] = [];
        const now = new Date().toISOString();
        let plan = plans.get(scope);
        if (!plan) {
          plan = { id: newId(), title: `Shared plan: ${scopeTitle(scope)}` };
          facts.push(["+", plan.id, "type", PLAN], ["+", plan.id, "status", "doing"], ["+", plan.id, "title", plan.title], ["+", plan.id, "scope", scope]);
          plans.set(scope, plan);
        }
        const mine = openOf(r.run).find((i) => i.scope === scope && i.title.toLowerCase() === intent.toLowerCase());
        let view: IntentView;
        if (mine) {
          const all = [...new Set([...mine.files, ...files])];
          const [item] = await graph.get([mine.id]);
          facts.push(...move(mine.id, "files", mine.files, all), ...move(mine.id, "note", item?.fields.note, noteOf(mine.agent, all, mine.branch)));
          view = { ...mine, files: all };
        } else {
          const id = newId();
          view = { id, plan: plan.id, scope, run: r.run, agent: runName(r), title: intent, files, status: "doing", since: now, after: [], ...(branch ? { branch } : {}), ...(r.cwd ? { folder: r.cwd } : {}) };
          if (asked) view = { ...view, asked };
          facts.push(["+", id, "type", INTENT], ["+", id, "status", "doing"], ["+", id, "title", intent], ["+", id, "run", r.run], ["+", id, "agent", view.agent], ["+", id, "files", files], ["+", id, "scope", scope], ["+", id, "since", now], ["+", id, "note", noteOf(view.agent, files, branch)]);
          if (asked) facts.push(["+", id, "asked", asked]);
          if (branch) facts.push(["+", id, "branch", branch]);
          if (r.cwd) facts.push(["+", id, "folder", r.cwd]);
          const link = newId();
          facts.push(["+", link, "type", "part_of"], ["+", link, "from", id], ["+", link, "to", plan.id]);
        }
        for (const on of built) {
          if (on === view.id || view.after.includes(on) || !intents.has(on)) continue;
          const link = newId();
          facts.push(["+", link, "type", "depends_on"], ["+", link, "from", view.id], ["+", link, "to", on]);
          view = { ...view, after: [...view.after, on] };
        }
        call.write(facts);
        intents.set(view.id, view);
        changed();

        const all = await holdsNow();
        const holding = all.filter((h) => h.run === r.run).map((h) => h.file);
        const others = planWords(all, scope, r.run);
        const out: { [k: string]: Json } = { intent: view.id, holding, until: holdsUntil(), ...(others ? { others } : {}) };
        if (!merge.size) return out;
        const bs = [...merge];
        return { ...out, merge: bs, next: `They let go. Their work is on ${bs.join(", ")}: run ${bs.map((b) => `\`git merge ${b}\``).join(", then ")} now, before you edit, then re-read the files.` };
      },
    });

    reg.register({
      name: "claim.drop",
      title: "Let go of files you claimed (all of them, without files)",
      doc: "Takes the files off your intents; an intent left with none is done, or dropped when you say you gave the work up. Do it once your change is committed, so an agent waiting for the files gets them.",
      input: {
        type: "object",
        properties: {
          files: { type: "array", items: { type: "string" }, maxItems: 50, description: "The files to let go of; without them, all" },
          gave_up: { type: "boolean", description: "True when you didn't do the work: the intent is dropped, not done" },
        },
      },
      async run(input: { files?: string[]; gave_up?: boolean }, call) {
        const r = await ownerOf(call);
        const files = input.files?.map((f) => norm(f, r.cwd));
        const facts: Fact[] = [];
        const now = new Date().toISOString();
        let dropped = 0;
        for (const i of openOf(r.run)) {
          const left = files ? i.files.filter((f) => !files.includes(f)) : [];
          if (left.length === i.files.length) continue;
          dropped += i.files.length - left.length;
          if (left.length) {
            const [item] = await graph.get([i.id]);
            facts.push(...move(i.id, "files", i.files, left), ...move(i.id, "note", item?.fields.note, noteOf(i.agent, left, i.branch)));
            intents.set(i.id, { ...i, files: left });
          } else facts.push(...close(i, input.gave_up ? "dropped" : "done", now));
        }
        if (facts.length) call.write(facts);
        if (dropped) changed();
        return { dropped } as unknown as Json;
      },
    });

    reg.register({
      name: "claim.release",
      title: "End a session's claims: its intents on the shared plan are done",
      doc: "The claim plugin calls it when a session ends or goes quiet. A run may call it for itself, and for another only when that one is not live: unheard by this server (a hold left by a restart) or quiet.",
      input: { type: "object", required: ["run"], properties: { run: { type: "string" } } },
      async run(input: { run: string }, call) {
        if (call.caller.run && call.caller.run !== input.run && (await live(input.run)))
          throw new Refused({ code: "claim.not_yours", message: "That run is live: only it can end its claims. Wait for its files with claim.take and wait_s; claim.drop lets go of yours.", by: { plugin: "claim" } });
        const now = new Date().toISOString();
        const open = openOf(input.run);
        const facts = open.flatMap((i) => close(i, "done", now));
        if (facts.length) (call.write(facts), trim(), changed());
        return { done: open.length } as unknown as Json;
      },
    });

    ctx.provide<ClaimRead>("claim.read", (_caller, from) => ({
      async plan() {
        await expire();
        return state();
      },
      watch(on) {
        watchers.add(on);
        const off = () => void watchers.delete(on);
        from.effect(() => off);
        return off;
      },
    }));

    // Unloaded: nobody is left waiting on a plan that is gone, and the store closes once what it heard is kept.
    ctx.effect(() => () => {
      for (const wake of [...waiting]) wake();
      void heard.finally(() => store.close());
    });

    // A quiet run's holds go even when nobody asks.
    ctx.effect(() => {
      const t = setInterval(() => void expire().catch((err) => ctx.runtime.report(ctx.fiber, err)), 60_000);
      return () => clearInterval(t);
    });
  },
};

export default claim;
