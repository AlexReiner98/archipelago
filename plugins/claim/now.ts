/**
 * The shared plan as it stands now, in short, for the Agents now tile
 * (tile.ts): how many agents hold files and how many files are held, and
 * each agent with its current intent, newest first. Pure: the plan in
 * (`claim.plan`, plan.ts), the summary out.
 */
import type { PlanState } from "./plan.ts";

/** One agent on the tile. */
export interface AgentNow {
  run: string;
  /** The run's name, as people see it. */
  title: string;
  /** What it means to do now: the words of its latest hold or wait. */
  intent: string;
  branch?: string;
  /** When it took its latest hold, or began to wait. */
  since: string;
  /** How many files it holds. */
  files: number;
  /** It holds nothing yet: it waits for files another run holds. */
  waiting?: true;
  /** Its run has not been heard since the map restarted. */
  unheard?: true;
}

export interface PlanNow {
  /** No plan on the map at all: no agent has claimed anything yet. */
  none: boolean;
  /** Agents that hold at least one file. */
  agents: number;
  /** Files held, each once however many runs name it. */
  files: number;
  /** The holders, then the runs waiting, the newest first. */
  rows: AgentNow[];
}

const at = (iso: string) => {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? 0 : t;
};

/** The plan now: holders and waiting runs, the newest first. */
export function planNow(state: PlanState | undefined): PlanNow {
  const holds = state?.holds ?? [];
  const waits = state?.waits ?? [];
  const files = new Set(holds.map((h) => `${h.scope}\u0000${h.file}`));
  const byRun = new Map<string, AgentNow>();
  for (const h of holds) {
    const was = byRun.get(h.run);
    if (!was) {
      byRun.set(h.run, { run: h.run, title: h.title, intent: h.intent, ...(h.branch ? { branch: h.branch } : {}), since: h.since, files: 1, ...(h.unheard ? { unheard: true as const } : {}) });
      continue;
    }
    was.files++;
    if (at(h.since) > at(was.since)) {
      was.since = h.since;
      was.intent = h.intent;
      if (h.branch) was.branch = h.branch;
    }
    if (!h.unheard) delete was.unheard;
  }
  const agents = byRun.size;
  for (const w of waits) {
    if (byRun.has(w.run)) continue;
    byRun.set(w.run, { run: w.run, title: w.title, intent: w.intent, ...(w.branch ? { branch: w.branch } : {}), since: w.since, files: 0, waiting: true });
  }
  const rows = [...byRun.values()].sort((a, b) => at(b.since) - at(a.since) || a.title.localeCompare(b.title));
  return { none: (state?.plans.length ?? 0) === 0 && rows.length === 0, agents, files: files.size, rows };
}
