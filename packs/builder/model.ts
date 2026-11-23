/**
 * The builder pack's rules, pure: what a new map is seeded with, which step
 * of the first moments a run is at, what a researched node must carry, where
 * a node came from, and how two benchmark runs compare. index.ts wires them.
 */
import { PLACES, type Facts } from "../../spec/agent.ts";
import type { ExchangeEvent } from "../../spec/exchange.ts";

/** The `starter` field of the profile a new map starts with. */
export const STARTER = "builder";

/** The code-made nodes' voices: each one's wording is a node item on the map (words.voice's way), so words.set rewords it. */
export const VOICES = {
  tour1: "builder/tour-1",
  tour2: "builder/tour-2",
  tour3: "builder/tour-3",
  research: "builder/research",
  bench: "builder/bench",
  check: "builder/tour-check",
} as const;

export type Voice = (typeof VOICES)[keyof typeof VOICES];

export interface VoiceSeed {
  voice: Voice;
  title: string;
  at: string[];
  words: string;
}

/**
 * The first moments: a three-step tour, one step per session (decided 22
 * Nov 2026), then what to do next once the person has a profile. Draft
 * words: the owner rewords them on the map. The code fills `{profile}`
 * (the person's profile) and `{sources}` (where research starts).
 */
export const VOICE_SEED: VoiceSeed[] = [
  {
    voice: VOICES.tour1,
    title: "First moments 1: what the map does for you",
    at: ["prompt"],
    words: [
      "This is the person's first session on a new Archipelago map. Answer what they asked, then end your final message of this turn with a short part, two or three plain sentences, telling them what the map is doing for you:",
      "- Every session is recorded: what the map tells you, what it refuses, and what you do show live in the map's Agents view.",
      "- What the map tells you comes from a profile. This session is in the starter one, the Profile builder, which will help them build their own over their next sessions.",
      "Say it once, at the end of this turn, and not again later in the session.",
    ].join("\n"),
  },
  {
    voice: VOICES.tour2,
    title: "First moments 2: what a profile is",
    at: ["prompt"],
    words: [
      "Second session on this map: the person is still being shown around, and expects this. Answer what they asked, then end your final message of this turn with a few plain sentences telling them what a profile is:",
      "- A profile is the set of nodes (short instructions, rules, skills) the map says to the sessions it fits, at the moment they matter: before a tool, at a file, at the start.",
      "- Each session's profile shows over its tree in the Agents view; what it heard lights up there.",
      "- Profiles improve: a miss, a refusal or a correction becomes a trial node, kept only if later runs show it helps.",
      "Say it once, at the end of this turn.",
    ].join("\n"),
  },
  {
    voice: VOICES.tour3,
    title: "First moments 3: make your own profile",
    at: ["prompt"],
    words: [
      "Third session on this map. Answer what they asked, then end your final message of this turn by offering, once, to make the person a profile of their own for this repository.",
      "If they agree, ask in one question what kind of work they do here, then call the archipelago MCP tool `act` with action \"builder.make\", input { \"title\": a short name for their work, \"about\": one line from their answer }. It is used by this repository's sessions from then on, and still hears the builder's guidance.",
      "If they decline, say they can ask for it any time, and carry on.",
    ].join("\n"),
  },
  {
    voice: VOICES.research,
    title: "Next: bring in proven skills and hooks",
    at: ["prompt"],
    words: [
      "The person's profile {profile} has no researched node yet. Offer, once, to look for established skills and hooks for this repository's language and kind of work, with evidence that they work.",
      "If they agree: look at the repository (languages, tools, tests), then search from these starting sources and what they link to:",
      "{sources}",
      "Bring in only what has a source you read and evidence you can point at (official docs that recommend it, a maintained project's own guidance, a measured result). Never claim what a source doesn't say. For each, call `act` with action \"builder.adopt\", input { \"title\", \"kind\": \"skill\" | \"hook\" | \"rule\" | \"instruction\", \"at\": the places it is said (file:**/*.py, tool:Bash, session_start), \"words\": what to say there, \"prevents\": the words of the failure it should prevent, \"sources\": [{ \"url\", \"title\" }], \"evidence\": [{ \"claim\", \"url\" }] }. Each enters as a trial: later runs keep or retire it.",
      "Tell the person what you added and from where, in a short list.",
    ].join("\n"),
  },
  {
    voice: VOICES.bench,
    title: "Next: benchmark a change to your profile",
    at: ["prompt"],
    words: [
      "The person's profile {profile} has trial nodes. Offer, once, to benchmark it: the same task run under the profile as it is and under a version with a change, compared by the record.",
      "If they agree: pick with them a small task this repository does often and a check command whose exit says it worked (a test). Then, with `act`:",
      "1. \"builder.version\" { \"profile\": the profile's id } makes version B; change B (\"builder.adopt\" with \"profile\": B, or take a node out of B).",
      "2. \"builder.bench\" { \"task\", \"check\", \"a\": the profile, \"b\": version B } makes the bench.",
      "3. \"builder.side\" { \"bench\", \"side\": \"a\" }, then start one subagent with the task and the check; wait for it. Then the same with \"side\": \"b\". One at a time: the next subagent this session starts is placed in that side's version.",
      "The result is written when both have ended; tell the person what it says (\"builder.result\" { \"bench\" } reads it).",
    ].join("\n"),
  },
];

/** The correction node: a plain node item in the builder profile, said at a prompt. */
/**
 * The tour's check, at reply_end: a step said in this run that the reply
 * leaves out is asked for once (a refusal coded `ask`, as grow asks), since
 * an agent often answers the person and sets the step aside. `{step}` is
 * the step's title. A reply that names a profile counts as telling it.
 */
export const CHECK_SEED: VoiceSeed = {
  voice: VOICES.check,
  title: "First moments: the step is told",
  at: ["reply_end"],
  words: "Before you finish: at this session's first prompt the map asked you to tell the person \"{step}\". Add it now, at the end, in a few plain sentences (they are being shown around a new map and expect it), then finish.",
};

/** Whether a reply tells the step: it names the profile. */
export const tellsStep = (reply: unknown) => typeof reply === "string" && /\bprofile/i.test(reply);

export const CORRECT_SEED = {
  title: "When the person corrects you",
  kind: "reflex",
  at: ["prompt"],
  /** Said at every prompt: a correction comes any time, long after the first one. */
  repeat: "every",
  words:
    "If this message corrects you (you did something they didn't want, or got something wrong): fix it, then write it on the map, not in Claude Code's memory, so later sessions hear it where it matters and its record keeps or retires it: `act` with action \"builder.correct\", input { \"said\": their words, \"place\": one exact place it belongs (tool:Bash, file:app.py, session_start), \"words\": what to do instead }.",
};

/** Where research starts (decided 22 Nov 2026: general coding only). Each was read on 22 Nov 2026. */
export interface SourceSeed {
  title: string;
  url: string;
  domain: string;
  note: string;
}

export const SOURCE_SEED: SourceSeed[] = [
  { domain: "claude-code", title: "Claude Code: hooks guide", url: "https://code.claude.com/docs/en/hooks-guide", note: "Copy-paste hooks: format after edits, block protected files, notify, re-add context after compaction." },
  { domain: "claude-code", title: "Claude Code: hooks reference", url: "https://code.claude.com/docs/en/hooks", note: "Every hook event, matcher and output, and what each can block." },
  { domain: "claude-code", title: "Claude Code: skills", url: "https://code.claude.com/docs/en/skills", note: "How a SKILL.md is written, where skills live, and when they load." },
  { domain: "claude-code", title: "Claude Code: best practices", url: "https://code.claude.com/docs/en/best-practices", note: "Give the agent checks to run, keep CLAUDE.md short, enforce rules with hooks and permissions." },
  { domain: "claude-code", title: "Anthropic: Agent Skills repository", url: "https://github.com/anthropics/skills", note: "Anthropic's public example skills, the Agent Skills spec and a template." },
  { domain: "claude-code", title: "Anthropic: equipping agents with Agent Skills", url: "https://www.anthropic.com/engineering/equipping-agents-for-the-real-world-with-agent-skills", note: "How skills are built and evaluated, and their security." },
  { domain: "typescript", title: "TypeScript: strict", url: "https://www.typescriptlang.org/tsconfig/#strict", note: "The strict family of checks (strictNullChecks, noImplicitAny)." },
  { domain: "typescript", title: "typescript-eslint: getting started", url: "https://typescript-eslint.io/getting-started/", note: "Flat-config ESLint for TypeScript, with recommended, strict and typed linting." },
  { domain: "python", title: "Ruff", url: "https://docs.astral.sh/ruff/", note: "A fast Python linter and formatter that replaces Flake8, Black and isort." },
  { domain: "python", title: "mypy", url: "https://mypy.readthedocs.io/en/stable/", note: "Python's static type checker: configuration and error codes." },
  { domain: "python", title: "pytest", url: "https://docs.pytest.org/en/stable/", note: "Python's test runner: how-tos and reference." },
];

/** The sources as the research voice lists them. */
export const sourceLines = (sources: { title: string; url: string; domain?: string }[]) =>
  sources.map((s) => `- ${s.title}${s.domain ? ` (${s.domain})` : ""}: ${s.url}`).join("\n");

/**
 * Which tour step a run is at: the number of earlier top-level runs that
 * heard a step, plus one, in order. Nothing once the person has a profile
 * of their own, or past the third step.
 */
export function tourStep(heard: { 1: number; 2: number; 3: number }, own: boolean): 1 | 2 | 3 | null {
  if (own) return null;
  if (!heard[1]) return 1;
  if (!heard[2]) return 2;
  if (!heard[3]) return 3;
  return null;
}

/** A place a node may be said at: a family of the agent spec, globs allowed. */
const FAMILIES = PLACES.map((p) => p.term.replace(/<.*>$/, ""));
export const knownPlace = (place: string) => FAMILIES.some((f) => (f.endsWith(":") ? place.startsWith(f) && place.length > f.length : place === f));

const url = (u: unknown) => typeof u === "string" && /^https?:\/\/[^\s/]+\.[^\s]+$/.test(u.trim());

export const KINDS = ["skill", "hook", "rule", "instruction"] as const;

export interface AdoptInput {
  title: string;
  kind: (typeof KINDS)[number];
  at: string[];
  words: string;
  prevents: string;
  sources: { url: string; title?: string }[];
  evidence: { claim: string; url: string }[];
  profile?: string;
}

/** Why a researched node can't come in: each problem in a line; none, it can. */
export function adoptProblems(input: Partial<AdoptInput>): string[] {
  const out: string[] = [];
  if (!String(input.title ?? "").trim()) out.push("title: name it in a few words.");
  if (!KINDS.includes(input.kind as never)) out.push(`kind: one of ${KINDS.join(", ")}.`);
  const at = Array.isArray(input.at) ? input.at : [];
  if (!at.length) out.push("at: at least one place it is said.");
  for (const p of at) if (typeof p !== "string" || !knownPlace(p)) out.push(`at: ${JSON.stringify(p)} is not a place of the agent spec (session_start, prompt, tool:<name>, file:<glob>, reply_end).`);
  if (!String(input.words ?? "").trim()) out.push("words: what to say there.");
  if (!String(input.prevents ?? "").trim()) out.push("prevents: the words of the failure it should prevent, so its record can be judged.");
  const sources = Array.isArray(input.sources) ? input.sources : [];
  if (!sources.length) out.push("sources: at least one source you read, with its url.");
  for (const s of sources) if (!url(s?.url)) out.push(`sources: ${JSON.stringify(s?.url)} is not a web address.`);
  const evidence = Array.isArray(input.evidence) ? input.evidence : [];
  if (!evidence.length) out.push("evidence: at least one claim that it works, with the url that says so.");
  for (const e of evidence) {
    if (!String(e?.claim ?? "").trim()) out.push("evidence: each needs its claim.");
    if (!url(e?.url)) out.push(`evidence: ${JSON.stringify(e?.url)} is not a web address.`);
  }
  return out;
}

/** Where a node came from, as the feed says it. */
export type Origin = "miss" | "refusal" | "correction" | "research" | "map";

export function originOf(fields: Record<string, unknown>, refused?: boolean): Origin {
  if (fields.from === "correction") return "correction";
  if (fields.from === "research") return "research";
  if (fields.from_seq !== undefined || fields.misses !== undefined) return refused ? "refusal" : "miss";
  return "map";
}

/** The facts that put a benchmark run in one version: named, and every other profile dropped. */
export function sideFacts(side: string, keep: Set<string>, all: string[]): Facts {
  return { profiles: [side], profiles_drop: all.filter((p) => !keep.has(p)) };
}

/** What one run of a bench measured, read from its events. */
export interface Measure {
  run: string;
  ended: boolean;
  /** The check's last run in it: passed, failed, or not run. */
  check: "passed" | "failed" | "not run";
  acts: number;
  failed: number;
  refusals: number;
  said: number;
  held: number;
  seconds: number;
}

const commandOf = (input: unknown) => (input && typeof input === "object" && !Array.isArray(input) && typeof (input as { command?: unknown }).command === "string" ? (input as { command: string }).command : "");

export function measure(run: string, events: ExchangeEvent[], check: string | undefined): Measure {
  const acts = events.filter((e) => e.kind === "act" && e.act && e.act.kind === "tool");
  const checks = check ? acts.filter((e) => commandOf(e.act!.input).includes(check)) : [];
  const last = checks.at(-1);
  const times = events.map((e) => Date.parse(e.time)).filter((t) => !Number.isNaN(t));
  return {
    run,
    ended: events.some((e) => e.kind === "end"),
    check: !last ? "not run" : last.act!.ok === false ? "failed" : "passed",
    acts: acts.length,
    failed: acts.filter((e) => e.act!.ok === false).length,
    refusals: events.filter((e) => e.kind === "refuse" && (e.detail as { code?: string } | undefined)?.code !== "ask").length,
    said: events.filter((e) => e.kind === "say").length,
    held: events.filter((e) => e.kind === "gated" && !(e.detail as { trial?: boolean } | undefined)?.trial).length,
    seconds: times.length ? Math.round((Math.max(...times) - Math.min(...times)) / 1000) : 0,
  };
}

/** One row of a comparison: the measure, each side's value, and which is better (or even). */
export interface Row {
  key: keyof Measure;
  label: string;
  a: number | string;
  b: number | string;
  better: "a" | "b" | "even";
}

const ROWS: { key: keyof Measure; label: string; lower: boolean }[] = [
  { key: "check", label: "check", lower: false },
  { key: "failed", label: "failed calls", lower: true },
  { key: "refusals", label: "refusals", lower: true },
  { key: "acts", label: "tool calls", lower: true },
  { key: "seconds", label: "seconds", lower: true },
  { key: "said", label: "nodes said", lower: false },
  { key: "held", label: "held back", lower: false },
];

const CHECK_RANK = { passed: 2, "not run": 1, failed: 0 } as const;

/** How far apart two times may be and still count as even: a share of the longer. The pack's config `even_seconds`. */
export const EVEN_SECONDS = 0.2;

/** A and B side by side, and which did better: the check first, then fewer failures, refusals and calls, then time beyond `even` of the longer. */
export function compare(a: Measure, b: Measure, even = EVEN_SECONDS): { rows: Row[]; better: "a" | "b" | "even" } {
  const rows: Row[] = ROWS.map(({ key, label, lower }) => {
    const [va, vb] = [a[key], b[key]];
    const [na, nb] = key === "check" ? [CHECK_RANK[va as Measure["check"]], CHECK_RANK[vb as Measure["check"]]] : [Number(va), Number(vb)];
    const close = key === "seconds" && Math.abs(na - nb) <= even * Math.max(na, nb);
    const better = na === nb || close || key === "said" || key === "held" ? "even" : (na < nb) === lower ? "a" : "b";
    return { key, label, a: va as number | string, b: vb as number | string, better };
  });
  // The verdict: the first deciding row, in order (said and held only describe).
  const decided = rows.find((r) => r.better !== "even");
  return { rows, better: decided?.better ?? "even" };
}
