/**
 * A test reporter beside the usual one: how long each test file took, as
 * JSON, `{ "platform": "win32", "times": { "test/x.test.ts": 12.3 } }`.
 * A file's time is its top-level tests' and suites' durations added up,
 * which run one after another, and half a second for the process to start.
 * `npm test` adds it where TEST_TIMES names a file to write; the workflow
 * does on main, and `npm test -- --times-from=<folder>` puts what it wrote
 * into test/times.json, per system, for the next run's shards.
 */
import { relative, sep } from "node:path";

interface Event {
  type: string;
  data: { nesting?: number; file?: string; details?: { duration_ms?: number } };
}

export default async function* times(source: AsyncIterable<Event>): AsyncGenerator<string> {
  const per = new Map<string, number>();
  for await (const e of source) {
    if (e.type !== "test:pass" && e.type !== "test:fail") continue;
    const { nesting, file, details } = e.data;
    if (nesting !== 0 || !file || typeof details?.duration_ms !== "number") continue;
    const name = relative(process.cwd(), file).split(sep).join("/");
    per.set(name, (per.get(name) ?? 0.5) + details.duration_ms / 1000);
  }
  const out = Object.fromEntries([...per].sort(([a], [b]) => a.localeCompare(b)).map(([f, s]) => [f, Math.round(s * 10) / 10]));
  yield JSON.stringify({ platform: process.platform, times: out }, null, 1) + "\n";
}
