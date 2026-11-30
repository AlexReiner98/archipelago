/**
 * What the page is told: whether the code tool can be used, and its latest
 * scripts. The types only, so the page and both server plugins share them.
 */
import type { Time } from "../../spec/common.ts";
import type { Limits } from "./executor.ts";

/** The action the page reads them with. */
export const READ = "code.scripts";

/** A call a script made. */
export interface Call {
  tool: string;
  /** Its arguments, cut to ARGS_KEPT. */
  args: string;
  /** When it was made, in ms from when the script began. */
  at: number;
  /** `waiting` for its turn, `running`, or how it ended. A call the script didn't wait for may stay `running`. */
  state: "waiting" | "running" | "ok" | "failed";
  /** How long it took, its wait for a turn included. Absent until it ends. */
  ms?: number;
  /** How long of that it waited for its turn. Absent while it waits, or when it never got one. */
  waited?: number;
  /** The size of the tool's answer. */
  bytes?: number;
  /** Why it failed, cut to ERROR_KEPT. */
  error?: string;
}

/** A script, as the list has it. */
export interface Brief {
  id: string;
  run: string;
  actor: string;
  time: Time;
  state: "running" | "done" | "error" | "limit" | "stopped";
  /** The limit it went over. */
  limit?: keyof Limits;
  /** How long it took, starting its process and waiting for its last calls included. Absent until it is answered. */
  ms?: number;
  /** How many calls it made. */
  made: number;
}

/** A script, whole. */
export interface Script extends Brief {
  source: string;
  limits: Limits;
  calls: Call[];
  error?: string;
  /** What it returned, as JSON, cut to RESULT_KEPT, and its whole size. */
  result?: string;
  bytes?: number;
  /** What nodes said during its calls, cut to SAID_KEPT. The agent got all of it. */
  said?: string;
}

export interface CodeState {
  /** `on`: it can be used. `unavailable`: something it needs is missing. `hosted`: it never runs on this map. */
  state: "on" | "unavailable" | "hosted";
  /** Why it isn't `on`. */
  why?: string;
  /** The tools a script can call, as its config lists them, and the ones of those that are served now. */
  allow: string[];
  tools: string[];
  limits?: Limits;
  /** What runs the scripts. */
  executor?: string;
  /** How many calls of the tool were refused before a script ran, and the latest. */
  refused: { count: number; last?: { time: Time; why: string } };
  /** How many scripts are kept, since when. They are kept only in memory. */
  keep: number;
  since: Time;
  /** The latest first. */
  scripts: Brief[];
  /** The one asked for, if it is still kept. */
  script?: Script;
}

/** How much is kept for the page, in characters. */
export const ARGS_KEPT = 300;
export const ERROR_KEPT = 300;
export const RESULT_KEPT = 4000;
export const SAID_KEPT = 9000;
