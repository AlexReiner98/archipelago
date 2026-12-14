/**
 * The claim plugin: agents working on one repository at once (in one folder,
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
import { createHash, randomBytes } from "node:crypto";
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
  covers,
  heldByOther,
  HERE,
  INTENT,
  intentOf,
  leaseHolds,
  norm,
  PLAN,
  planWords,
  REPO,
  scopeTitle,
  type Hold,
  type IntentView,
  type Lease,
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

/** The longest a claim may be asked to last between renewals, in minutes: a long run in another program (a Revit export, a build) fits; a longer one renews. */
export const HOLD_MAX_MIN = 480;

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
    lapsed: { kind: "text", doc: "When and why it lapsed: its holder was not heard for its hold time, so its files were let go without it saying so." },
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
  /** Minutes quiet before a run's holds go: a claim's hold time when claim.take names none (its `hold_min`). */
  quiet_min?: number;
  /** Seconds a run the map has not heard from keeps its holds. */
  unheard_s?: number;
}

const newId = () => `i_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
/** A claim's key: given once, to the agent that claimed; the map keeps only its hash. */
const newKey = () => `ck_${randomBytes(18).toString("base64url")}`;
const hashKey = (key: string) => createHash("sha256").update(key.trim()).digest("hex");
/** A time as an agent reads it. */
const iso = (ms: number) => new Date(ms).toISOString();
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

    /**
     * Every hold now, and the leases read for it: each file of each intent held
     * on the map whose lease is open (an intent with no lease, from before
     * leases, holds while its run is heard), and each open lease another server
     * granted that the map hasn't shown here yet.
     */
    const snapshot = async (): Promise<{ holds: Hold[]; leases: Map<Id, Lease> }> => {
      const leases = new Map((await store.leases()).map((l) => [l.intent, l]));
      const out: Hold[] = [];
      const open = [...intents.values()].filter((i) => i.status === "doing" && !leases.get(i.id)?.ended);
      const known = await store.known([...new Set(open.filter((i) => !leases.has(i.id)).map((i) => i.run))]);
      for (const i of open) {
        const l = leases.get(i.id);
        const unheard = !l && !known.has(i.run);
        for (const file of i.files) out.push({ scope: i.scope, file, run: l?.run ?? i.run, title: i.agent, intent: i.title, how: "claimed", since: i.since, ...(i.branch ? { branch: i.branch } : {}), ...(i.folder ? { where: i.folder } : {}), item: i.id, ...(unheard ? { unheard: true as const } : {}) });
      }
      for (const l of leases.values()) if (!l.ended && !intents.has(l.intent)) out.push(...leaseHolds(l));
      return { holds: out, leases };
    };
    const holdsNow = async (): Promise<Hold[]> => (await snapshot()).holds;
    /** The hold of another agent on any of `files`: not this run's, nor a claim its key proves is its own. */
    const clashIn = (holds: Hold[], scope: string, files: string[], r: RunInfo, own: Set<Id>) => {
      const others = holds.filter((h) => !h.item || !own.has(h.item));
      return files.map((f) => heldByOther(others, scope, f, r.run, absOf(f, r.cwd))).find(Boolean);
    };
    /** One claim decided at a time on this server: a check and the grant it allows are never split by another's. */
    let turn: Promise<unknown> = Promise.resolve();
    const serial = <T>(fn: () => Promise<T>): Promise<T> => {
      const p = turn.then(fn);
      turn = p.catch(() => undefined);
      return p;
    };
    /** The key each run was last given, in this server only: a run's later claims get the same one. */
    const runKeys = new Map<string, string>();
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

    /** A run ended, or its claims lapsed or went quiet: those intents (all of the run's, without `ids`) are done, on the map. */
    const releasing = new Set<string>();
    const release = async (run: string, ids?: Id[], why?: string) => {
      const open = [...intents.values()].some((i) => i.run === run && i.status === "doing" && (!ids || ids.includes(i.id)));
      const key = `${run}\n${ids?.join(",") ?? ""}`;
      if (open && !releasing.has(key)) {
        releasing.add(key);
        void invoke
          .invoke({ action: "claim.release", input: { run, ...(ids ? { intents: ids } : {}), ...(why ? { why } : {}) }, authority: { of: "agent", basis: "the run ended, or its claims lapsed" }, reason: "A run's claims end with it, or when it is not heard for their hold time" })
          // Tried again at the next expiry when it failed: a hold the map could not close is not left for good.
          .catch(() => undefined)
          .finally(() => releasing.delete(key));
      }
    };
    // Each time the plan is read: leases not renewed within their time lapse, and their intents close on the map with
    // when and why (also those another server lapsed). Intents with no lease (from before leases) go as they did: when
    // their run is quiet, or not heard since this server started.
    const expire = async () => {
      const now = Date.now();
      await store.lapse(now);
      const leases = new Map((await store.leases()).map((l) => [l.intent, l]));
      const stale = new Map<string, Id[]>();
      for (const i of intents.values()) {
        const l = leases.get(i.id);
        if (i.status === "doing" && l?.ended !== undefined) stale.set(`${i.run}\n${l.why ?? ""}`, [...(stale.get(`${i.run}\n${l.why ?? ""}`) ?? []), i.id]);
      }
      for (const [k, ids] of stale) {
        const [run, why] = k.split("\n") as [string, string];
        await release(run, ids, why || undefined);
      }
      const legacy = (run: string) => [...intents.values()].filter((i) => i.run === run && i.status === "doing" && !leases.has(i.id)).map((i) => i.id);
      for (const run of await store.quiet(now - quietMs)) if (legacy(run).length) await release(run, legacy(run));
      const open = [...intents.values()].filter((i) => i.status === "doing" && !leases.has(i.id));
      const known = await store.known([...new Set(open.map((i) => i.run))]);
      for (const i of open) if (!known.has(i.run) && now - Math.max(Date.parse(i.since) || 0, started) > unheardMs) await release(i.run, [i.id]);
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
              const was = intents.get(id)?.status;
              if (v) (intents.set(id, v), (any = true));
              // Closed on the map by anyone: its lease ends. Opened again (an undo): its lease is the run's again.
              if (v && v.status !== "doing" && was === "doing") await store.end([id], "closed on the map");
              if (v && v.status === "doing" && was !== undefined && was !== "doing") await store.reopen(id, v.run);
            } else if (!item && intents.has(id)) (intents.delete(id), await store.end([id], "taken off the map"), (any = true));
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
        // A session's end is not an agent that finished: the MCP endpoint ends a session idle 10 minutes (idleMinutes),
        // and the relay opens a new one at the agent's next call, while it waits on a long run. A leased claim lasts its
        // hold time, then lapses, and its holder is told; only an intent with no lease (from before leases) ends here.
        if (e.kind === "end") {
          inTurn(async () => {
            const leased = new Set((await store.leases()).filter((l) => l.ended === undefined).map((l) => l.intent));
            const legacy = [...intents.values()].filter((i) => i.run === e.run && i.status === "doing" && !leased.has(i.id)).map((i) => i.id);
            await store.ended(e.run);
            if (legacy.length) await release(e.run, legacy, "the session ended");
          });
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

    /** A claim's hold time, from what claim.take or claim.renew asked: at least a minute, at most HOLD_MAX_MIN. */
    const holdOf = (min: number | undefined, fallback: number) => (min === undefined ? fallback : Math.min(Math.max(min, 1), HOLD_MAX_MIN) * 60_000);
    /** How long a claim holds, in words for the agent that took it. */
    const holdsUntil = (holdMs: number, key: string | undefined) =>
      `Held until you do claim.drop (do it once your change is committed), or ${Math.round(holdMs / 60_000)} minutes after your last call to the map: any call renews it. ` +
      `Going quiet longer (a long run in another program, a wait)? First do claim.renew with your key and hold_min (up to ${HOLD_MAX_MIN}). ` +
      `Keep the key${key ? ` (${key})` : " claim.take gave you first"}: if your session reconnects it is a new one, and only the key shows the claim is yours (pass it to claim.renew, claim.take and claim.drop). ` +
      `If your claim lapsed, claim.renew says so, and who claimed the files since. Nothing stops an edit: other agents keep to the plan by claiming first.`;
    /** Words for an agent whose own claims lapsed: when, why, and who claimed their files since. */
    const lapseWords = (l: Lease, all: Lease[]) => {
      const since = all.filter((o) => o.intent !== l.intent && o.scope === l.scope && Date.parse(o.since) >= Date.parse(l.since) && o.files.some((f) => l.files.some((g) => covers(f, g))));
      const who = since.map((o) => `${o.title} claimed ${o.files.filter((f) => l.files.some((g) => covers(f, g))).join(", ")} (${o.intent_title})${o.branch ? ` on branch ${o.branch}` : ""} at ${o.since}${o.ended === undefined ? ", and holds it now" : `, and let go at ${iso(o.ended)}`}`);
      return {
        taken: since.length > 0,
        words:
          `Your claim on ${l.files.join(", ")} (${l.intent_title}) lapsed at ${iso(l.ended ?? Date.now())}: the map heard nothing from you for ${Math.round(l.hold_ms / 60_000)} minutes. ` +
          (who.length ? `Since then: ${who.join("; ")}. What you left in those files, or what they change, may have changed: look before you go on.` : "Nobody has claimed its files since."),
      };
    };

    reg.register({
      name: "claim.take",
      title: "Claim files before you change them, so other agents don't change them too",
      doc: "Puts the claim on the shared plan, on the map: an intent with its files, held until claim.drop, or until the map hears nothing from you for its hold time (hold_min). Refused, holding nothing, when another agent holds any of them: the refusal names it, what it is doing and its branch. With wait_s, waits for them; the intent then depends_on the ones it waited for. Answers a key: pass it to later claims, claim.renew and claim.drop, so a session that reconnected is still the holder. Recall type:intent is:open to see what is held.",
      input: {
        type: "object",
        required: ["files", "intent"],
        properties: {
          files: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 50, description: "Paths relative to the repository's top; a folder ends in /" },
          intent: { type: "string", description: "What you will do there, in a few words" },
          repo: { type: "string", description: "The repository, as its remote names it (github.com/owner/name): agents in worktrees and clones of one repository share its plan. Without it, the map's own plan" },
          branch: { type: "string", description: "The branch you work on: an agent waiting for these files is told to merge it" },
          wait_s: { type: "number", minimum: 0, maximum: WAIT_MAX, description: `Seconds to wait for files another agent holds to come free (at most ${WAIT_MAX}); without it, refused at once` },
          hold_min: { type: "number", minimum: 1, maximum: HOLD_MAX_MIN, description: `Minutes the claim lasts after your last call to the map (default ${Math.round(quietMs / 60_000)}, at most ${HOLD_MAX_MIN}): longer when you will be quiet a while, such as a long run in another program` },
          key: { type: "string", description: "The key an earlier claim.take gave you: your claims, from before your session reconnected, are yours, and your new claims get the same key" },
        },
      },
      async run(input: { files: string[]; intent: string; repo?: string; branch?: string; wait_s?: number; hold_min?: number; key?: string }, call) {
        const r = await runOf(call);
        await expire();
        const scope = scopeOf(r, input.repo);
        const branch = branchOf(r, input.branch);
        const intent = input.intent.trim();
        if (!intent) throw new Refused({ code: "claim.intent", message: "Say what you will do there, as intent: a few words.", by: { plugin: "claim" } });
        const files = [...new Set(input.files.map((f) => norm(f, r.cwd)).filter(Boolean))];
        const holdMs = holdOf(input.hold_min, quietMs);
        // A key proves which claims are this agent's, from a session that has ended since (a reconnect is a new run).
        const keyHash = input.key?.trim() ? hashKey(input.key) : undefined;
        const keyed = keyHash ? await store.keyed(keyHash) : [];
        if (keyHash && !keyed.length) throw new Refused({ code: "claim.no_key", message: "No claim has that key: it may have ended over a week ago, or be mistyped. Claim without it, and keep the key the answer gives.", by: { plugin: "claim" } });
        const own = new Set(keyed.filter((l) => l.ended === undefined).map((l) => l.intent));
        if (input.key?.trim()) runKeys.set(r.run, input.key.trim());
        const clashOf = async () => clashIn(await holdsNow(), scope, files, r, own);
        // Holders this run waited for: it builds on their intents, and merges their branches when they are on another.
        const merge = new Set<string>();
        const built = new Set<Id>();
        let clash = await clashOf();
        const note = () => {
          if (!clash) return;
          if (mergeWords(branch, clash)) merge.add(clash.branch!);
          if (clash.item) built.add(clash.item);
        };
        note();
        const until = Date.now() + Math.min(Math.max(input.wait_s ?? 0, 0), WAIT_MAX) * 1000;
        const queued: Wait = { scope, run: r.run, title: runName(r), files, intent, since: new Date().toISOString(), ...(branch ? { branch } : {}) };
        const asked = clash ? queued.since : undefined;
        let wait: number | undefined;

        /**
         * The check and the grant, one claim at a time here, and in one transaction of the map's database (so two
         * servers can't both grant a file): checked again against the holds now and the open leases, then the lease,
         * then the intent on the map.
         */
        const grant = () =>
          serial(async (): Promise<{ clash: Hold } | { view: IntentView; key?: string }> => {
            const { holds, leases } = await snapshot();
            const now = clashIn(holds, scope, files, r, own);
            if (now) return { clash: now };
            const mine = [...intents.values()].find((i) => i.status === "doing" && leases.get(i.id)?.ended === undefined && i.scope === scope && i.title.toLowerCase() === intent.toLowerCase() && (i.run === r.run || own.has(i.id)));
            const id = mine?.id ?? newId();
            const all = mine ? [...new Set([...mine.files, ...files])] : files;
            // A run's claims share one key: the one it gave, else the one it was last given here, else a new one.
            const given = keyHash ? undefined : mine && leases.has(mine.id) ? undefined : (runKeys.get(r.run) ?? newKey());
            const hash = keyHash ?? (mine ? await store.keyOf(mine.id) : undefined) ?? hashKey(given!);
            const at = new Date().toISOString();
            const lease: Lease = { intent: id, run: r.run, scope, files: all, title: runName(r), intent_title: mine?.title ?? intent, since: mine?.since ?? at, hold_ms: holdMs, renewed: Date.now(), ...(branch ? { branch } : {}), ...(r.cwd ? { where: r.cwd } : {}) };
            const there = await store.grant(lease, hash, (open) => clashIn(open.flatMap(leaseHolds), scope, files, r, own));
            if (there) return { clash: there };
            if (given) runKeys.set(r.run, given);
            // The agent's other claims its key proved are this run's from now on.
            const moved = [...own].filter((i) => i !== id);
            await store.renew(moved, r.run);

            // On the map: the plan for this scope, then the intent part_of it (the run's open one with the same words grows).
            const facts: Fact[] = [];
            let plan = plans.get(scope);
            if (!plan) {
              plan = { id: newId(), title: `Shared plan: ${scopeTitle(scope)}` };
              facts.push(["+", plan.id, "type", PLAN], ["+", plan.id, "status", "doing"], ["+", plan.id, "title", plan.title], ["+", plan.id, "scope", scope]);
              plans.set(scope, plan);
            }
            for (const m of moved) {
              const i = intents.get(m);
              if (i && i.run !== r.run) (facts.push(...move(m, "run", i.run, r.run)), intents.set(m, { ...i, run: r.run }));
            }
            let view: IntentView;
            if (mine) {
              const [item] = await graph.get([mine.id]);
              facts.push(...move(mine.id, "files", mine.files, all), ...move(mine.id, "note", item?.fields.note, noteOf(mine.agent, all, mine.branch)), ...move(mine.id, "run", mine.run, r.run));
              view = { ...mine, files: all, run: r.run };
            } else {
              view = { id, plan: plan.id, scope, run: r.run, agent: runName(r), title: intent, files, status: "doing", since: at, after: [], ...(branch ? { branch } : {}), ...(r.cwd ? { folder: r.cwd } : {}) };
              if (asked) view = { ...view, asked };
              facts.push(["+", id, "type", INTENT], ["+", id, "status", "doing"], ["+", id, "title", intent], ["+", id, "run", r.run], ["+", id, "agent", view.agent], ["+", id, "files", files], ["+", id, "scope", scope], ["+", id, "since", at], ["+", id, "note", noteOf(view.agent, files, branch)]);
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
            return { view, ...(given ? { key: given } : {}) };
          });

        let got: { view: IntentView; key?: string } | undefined;
        for (;;) {
          if (!clash) {
            const g = await grant();
            if ("view" in g) {
              got = g;
              break;
            }
            clash = g.clash;
            note();
          }
          if (Date.now() >= until) break;
          if (wait === undefined) {
            wait = await store.wait(queued, until);
            changed();
          }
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
        if (!got) {
          clash = clash!;
          // Turned away: kept, for the view and the count.
          await store.turn({ scope, file: clash.file, run: r.run, title: runName(r), holder: clash.run, holder_title: clash.title, intent: clash.intent, tool: "claim.take", time: new Date().toISOString() });
          changed();
          const yours = keyHash ? "" : ` If that claim is yours, from before your session reconnected, do claim.renew with the key claim.take gave you.`;
          throw new Refused({
            code: "claim.held",
            message: `${clash.title} holds ${clash.file}${clash.intent ? ` (${clash.intent})` : ""}${clash.branch ? ` on branch ${clash.branch}` : ""}${input.wait_s ? `, still, after ${Math.round(input.wait_s)}s` : ""}.${unheardWords(clash)} Don't edit it while they hold it. Do claim.take again with wait_s (up to ${WAIT_MAX}) to wait for it, then re-read it, since it changed; or claim other files.${mergeWords(branch, clash)}${yours}`,
            by: { plugin: "claim" },
            detail: { holder: clash.run, file: clash.file, ...(clash.item ? { intent: clash.item } : {}) },
          });
        }
        changed();

        const all = await holdsNow();
        const holding = all.filter((h) => h.run === r.run).map((h) => h.file);
        const others = planWords(all, scope, r.run);
        // The agent's claims that lapsed since it was last heard, told once it shows its key.
        const leases = await store.leases();
        const lapses = keyed.filter((l) => l.why === "lapsed" && !own.has(l.intent) && l.intent !== got.view.id);
        const lapsed = lapses.map((l) => lapseWords(l, leases).words);
        await store.told(lapses.map((l) => l.intent));
        const out: { [k: string]: Json } = {
          intent: got.view.id,
          holding,
          ...(got.key ? { key: got.key } : {}),
          expires: iso(Date.now() + holdMs),
          until: holdsUntil(holdMs, got.key),
          ...(lapsed.length ? { lapsed } : {}),
          ...(others ? { others } : {}),
        };
        if (!merge.size) return out;
        const bs = [...merge];
        return { ...out, merge: bs, next: `They let go. Their work is on ${bs.join(", ")}: run ${bs.map((b) => `\`git merge ${b}\``).join(", then ")} now, before you edit, then re-read the files.` };
      },
    });

    reg.register({
      name: "claim.renew",
      title: "Keep your claims: renew them, and hear whether any lapsed",
      doc: "Renews the claims a key proves are yours, for hold_min more minutes (from your session now, if it reconnected). A claim that lapsed is said so, with when and who claimed its files since; one nobody claimed since is yours again. Call it before you go quiet longer than your claim's hold time.",
      input: {
        type: "object",
        required: ["key"],
        properties: {
          key: { type: "string", description: "The key claim.take gave you" },
          hold_min: { type: "number", minimum: 1, maximum: HOLD_MAX_MIN, description: `Minutes the claims last after your last call from now on (at most ${HOLD_MAX_MIN}); without it, as they were` },
        },
      },
      async run(input: { key: string; hold_min?: number }, call) {
        const r = await runOf(call);
        await expire();
        const keyed = await store.keyed(hashKey(input.key));
        if (!keyed.length) throw new Refused({ code: "claim.no_key", message: "No claim has that key: it may have ended over a week ago, or be mistyped. Claim again with claim.take.", by: { plugin: "claim" } });
        runKeys.set(r.run, input.key.trim());
        const holdMs = input.hold_min === undefined ? undefined : holdOf(input.hold_min, quietMs);
        const result = await serial(async () => {
          const facts: Fact[] = [];
          const open = keyed.filter((l) => l.ended === undefined);
          await store.renew(
            open.map((l) => l.intent),
            r.run,
            Date.now(),
            holdMs,
          );
          for (const l of open) {
            const i = intents.get(l.intent);
            if (i && i.run !== r.run) (facts.push(...move(l.intent, "run", i.run, r.run)), intents.set(l.intent, { ...i, run: r.run }));
          }
          // Lapsed claims: told, and taken again when nobody claimed their files since and nobody holds them now.
          const all = await store.leases();
          const { holds } = await snapshot();
          const back: Lease[] = [];
          const lost: string[] = [];
          const told: string[] = [];
          for (const l of keyed.filter((x) => x.why === "lapsed")) {
            const w = lapseWords(l, all);
            const held = clashIn(holds, l.scope, l.files, r, new Set([l.intent]));
            const i = intents.get(l.intent);
            if (!w.taken && !held && i) {
              await store.reopen(l.intent, r.run);
              if (holdMs !== undefined) await store.renew([l.intent], r.run, Date.now(), holdMs);
              const [item] = await graph.get([l.intent]);
              facts.push(...move(l.intent, "status", i.status, "doing"), ...move(l.intent, "ended", i.ended, undefined), ...move(l.intent, "run", i.run, r.run), ...move(l.intent, "note", item?.fields.note, noteOf(i.agent, i.files, i.branch)));
              intents.set(l.intent, { ...i, status: "doing", run: r.run, ended: undefined } as IntentView);
              back.push(l);
              told.push(`${w.words} It is yours again.`);
            } else (lost.push(w.words), told.push(w.words));
          }
          await store.told(keyed.filter((x) => x.why === "lapsed" && !back.includes(x)).map((x) => x.intent));
          if (facts.length) call.write(facts);
          return { open, back, lost, told };
        });
        changed();
        const holding = [...result.open, ...result.back].flatMap((l) => l.files);
        if (!holding.length) {
          const ended = keyed[0]!;
          if (result.lost.length)
            throw new Refused({ code: "claim.lapsed", message: `${result.lost.join(" ")} You hold nothing now: claim.take again (with your key) before you go on.`, by: { plugin: "claim" }, detail: { lapsed: result.lost.length } });
          throw new Refused({ code: "claim.ended", message: `You hold nothing with that key: your claims ended (${ended.why ?? "let go"}) at ${iso(ended.ended ?? Date.now())}. Claim again with claim.take.`, by: { plugin: "claim" } });
        }
        const hold = Math.max(...[...result.open, ...result.back].map((l) => holdMs ?? l.hold_ms));
        return { holding, expires: iso(Date.now() + hold), until: holdsUntil(hold, undefined), ...(result.told.length ? { lapsed: result.told } : {}) } as unknown as Json;
      },
    });

    reg.register({
      name: "claim.drop",
      title: "Let go of files you claimed (all of them, without files)",
      doc: "Takes the files off your intents; an intent left with none is done, or dropped when you say you gave the work up. Do it once your change is committed, so an agent waiting for the files gets them. Give your key when your session reconnected since you claimed.",
      input: {
        type: "object",
        properties: {
          files: { type: "array", items: { type: "string" }, maxItems: 50, description: "The files to let go of; without them, all" },
          gave_up: { type: "boolean", description: "True when you didn't do the work: the intent is dropped, not done" },
          key: { type: "string", description: "The key claim.take gave you: lets go of your claims from before your session reconnected too" },
        },
      },
      async run(input: { files?: string[]; gave_up?: boolean; key?: string }, call) {
        const r = await ownerOf(call);
        const keyed = input.key?.trim() ? new Set((await store.keyed(hashKey(input.key))).filter((l) => l.ended === undefined).map((l) => l.intent)) : new Set<Id>();
        const files = input.files?.map((f) => norm(f, r.cwd));
        const dropped = await serial(async () => {
          const facts: Fact[] = [];
          const now = new Date().toISOString();
          let n = 0;
          const ended: Id[] = [];
          for (const i of [...intents.values()].filter((x) => x.status === "doing" && (x.run === r.run || keyed.has(x.id)))) {
            const left = files ? i.files.filter((f) => !files.includes(f)) : [];
            if (left.length === i.files.length) continue;
            n += i.files.length - left.length;
            if (left.length) {
              const [item] = await graph.get([i.id]);
              facts.push(...move(i.id, "files", i.files, left), ...move(i.id, "note", item?.fields.note, noteOf(i.agent, left, i.branch)));
              intents.set(i.id, { ...i, files: left });
              await store.files(i.id, left);
            } else (facts.push(...close(i, input.gave_up ? "dropped" : "done", now)), ended.push(i.id));
          }
          await store.end(ended, input.gave_up ? "dropped" : "done");
          if (facts.length) call.write(facts);
          return n;
        });
        if (dropped) changed();
        return { dropped } as unknown as Json;
      },
    });

    reg.register({
      name: "claim.release",
      title: "End a session's claims: its intents on the shared plan are done",
      doc: "The claim plugin calls it when a session ends, or when its claims lapse. A run may call it for itself, and for another only when that one is not live (unheard by this server, or quiet), and then only for claims with no lease running: a leased claim lapses on its own once its holder is not heard for its hold time.",
      input: {
        type: "object",
        required: ["run"],
        properties: {
          run: { type: "string" },
          intents: { type: "array", items: { type: "string" }, maxItems: 500, description: "Only these of its intents; without them, all" },
          why: { type: "string", description: "Why they end: `lapsed` marks them lapsed on the map" },
        },
      },
      async run(input: { run: string; intents?: Id[]; why?: string }, call) {
        const other = !!call.caller.run && call.caller.run !== input.run;
        if (other && (await live(input.run)))
          throw new Refused({ code: "claim.not_yours", message: "That run is live: only it can end its claims. Wait for its files with claim.take and wait_s; claim.drop lets go of yours.", by: { plugin: "claim" } });
        const lapsed = !other && !!input.why?.startsWith("lapsed");
        const done = await serial(async () => {
          const leases = new Map((await store.leases()).map((l) => [l.intent, l]));
          const now = new Date().toISOString();
          let open = openOf(input.run).filter((i) => !input.intents || input.intents.includes(i.id));
          // Another run ends only what no lease keeps: a lease lapses on its own, and its holder is told.
          if (other) open = open.filter((i) => leases.get(i.id)?.ended !== undefined || !leases.has(i.id));
          const facts: Fact[] = [];
          for (const i of open) {
            facts.push(...close(i, "done", now));
            if (lapsed) {
              const l = leases.get(i.id);
              const words = `Lapsed at ${now}: ${i.agent} was not heard for ${Math.round((l?.hold_ms ?? quietMs) / 60_000)} minutes. Nobody holds ${i.files.join(", ")} for it now.`;
              facts.push(["+", i.id, "lapsed", now]);
              const [item] = await graph.get([i.id]);
              facts.push(...move(i.id, "note", item?.fields.note, words));
              intents.set(i.id, { ...intents.get(i.id)!, lapsed: now });
            }
          }
          await store.end(
            open.map((i) => i.id),
            input.why ?? (other ? "released by another run" : "released"),
          );
          if (facts.length) (call.write(facts), trim());
          return open.length;
        });
        if (done) changed();
        if (other && !done && openOf(input.run).length)
          throw new Refused({ code: "claim.not_yours", message: "Its claims hold until they lapse: the map ends them once their holder is not heard for their hold time, and tells it.", by: { plugin: "claim" } });
        return { done } as unknown as Json;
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
