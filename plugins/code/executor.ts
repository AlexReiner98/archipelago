/**
 * `code.executor`: what runs a script for the code plugin. A plugin-own key,
 * so another plugin can provide it instead of process.ts.
 *
 * The code plugin doesn't rely on it for which tools a script may call, how
 * many calls it makes, or when they stop working: it checks those itself
 * (index.ts). The executor keeps the limits on time, memory and messages.
 */
import type { Json } from "../../spec/common.ts";

export const EXECUTOR = "code.executor";

export interface Limits {
  /** The script's length, in characters. */
  source: number;
  /** How long it runs, waiting for its calls included, in ms. Starting the executor isn't counted. */
  time: number;
  /** Its JavaScript heap, in MB. */
  memory: number;
  /** How many calls it makes. */
  calls: number;
  /** How many calls run at once: the others wait their turn. */
  together: number;
  /** One call's message from the script, in bytes. */
  message: number;
  /** The value it returns, as JSON, in bytes. */
  output: number;
}

/** The answer to one call: what the tool answered, or why it didn't. */
export type Reply = { ok: true; value: Json } | { ok: false; error: string };

export interface Job {
  source: string;
  /** The tools the script is given, by name. */
  tools: string[];
  limits: Limits;
  /** Makes a call for the script. Never rejects, and answers an error once the script is over. */
  call(tool: string, args: { [key: string]: Json }): Promise<Reply>;
  /** Aborted when the script has to stop: it is killed. */
  signal: AbortSignal;
}

/** How a script ended. */
export type Ended =
  | { state: "done"; value: Json }
  /** It threw, or its process failed. */
  | { state: "error"; error: string }
  /** It went over a limit, so it was stopped. */
  | { state: "limit"; limit: keyof Limits; error: string }
  /** The signal was aborted. */
  | { state: "stopped"; error: string };

/** `code.executor`. */
export interface Executor {
  /** What it is, in a few words, for a person. */
  about: string;
  /** Runs a script. Answers only once nothing of it is left running. */
  run(job: Job): Promise<Ended>;
}

/** The deepest JSON a script may send: deeper could overflow the stack of code that walks it. */
export const DEPTH = 50;

/** Whether a JSON value nests deeper than `most`. */
export function deeper(value: unknown, most = DEPTH): boolean {
  if (value === null || typeof value !== "object") return false;
  return most === 0 || Object.values(value).some((v) => deeper(v, most - 1));
}
