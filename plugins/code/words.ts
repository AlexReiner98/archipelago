/** What the view says and measures, from the record alone. Pure. */
import type { Brief, Call, Script } from "./log.ts";

/** A size in bytes, for a person. */
export const size = (n: number) => (n < 1000 ? `${n} B` : `${(n / 1000).toFixed(1)} kB`);
/** A time in ms, for a person. */
export const took = (ms: number) => (ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);

/** How a script ended, or that it is running. */
export function stateOf(s: Pick<Brief, "state" | "limit">): string {
  if (s.state === "limit") return `stopped at its ${s.limit} limit`;
  return { running: "running", done: "returned a value", error: "failed", stopped: "stopped" }[s.state];
}

/** How a call ended. `over`: its script has ended. */
export function callOf(c: Call, over: boolean): string {
  if (c.state === "ok") return `${took((c.ms ?? 0) - (c.waited ?? 0))} · ${size(c.bytes ?? 0)}`;
  if (c.state === "failed") return "failed";
  if (c.state === "waiting") return over ? "never made" : "waiting its turn";
  return over ? "the script ended first" : "running";
}

/** Where a call's bar starts, how much of it is the wait for its turn, and how wide the rest is, in percent of the script's time. */
export function barOf(c: Call, whole: number): { left: number; wait: number; width: number } {
  const all = Math.max(whole, c.at + (c.ms ?? 0), 1);
  const waited = c.waited ?? 0;
  const percent = (ms: number) => (ms / all) * 100;
  return { left: percent(c.at), wait: percent(waited), width: Math.max(percent((c.ms ?? all - c.at) - waited), 0.5) };
}

/** How much of each limit a script used, where the record says. */
export function usedOf(s: Script): { name: string; used: number; limit: number; words: string }[] {
  const of = (name: string, used: number | undefined, limit: number, say: (n: number) => string) => (used === undefined ? [] : [{ name, used, limit, words: `${say(used)} of ${say(limit)}` }]);
  return [
    ...of("calls", s.made, s.limits.calls, String),
    ...of("script", s.source.length, s.limits.source, (n) => `${n.toLocaleString("en")} characters`),
    ...of("returned", s.bytes, s.limits.output, size),
  ];
}
