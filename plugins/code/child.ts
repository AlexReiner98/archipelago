/**
 * What runs inside a script's process (process.ts). It is sent as source
 * text, so it can use only what is inside it and Node's globals.
 *
 * Both ways, a message is one line of JSON. It says it is ready, gets the
 * script, sends its calls and gets their answers by id, then sends what the
 * script returned or threw, and waits to be killed. Nothing here is a limit:
 * a script can write to stdout itself, so process.ts checks every line. Its
 * own checks only give the script a clearer error.
 */

/** The first message to the process. */
export interface Start {
  source: string;
  tools: string[];
  message: number;
  output: number;
}

/** What the process sends. */
export type Sent = { ready: true } | { id: number; tool: string; args: object } | { done: unknown } | { over: true } | { error: string };

export function child(): void {
  type Answer = { id: number; ok: boolean; value?: unknown; error?: string };
  const write = (json: string) => void process.stdout.write(json + "\n");
  const send = (m: Sent) => write(JSON.stringify(m));
  const waiting = new Map<number, { ok(v: unknown): void; no(e: Error): void }>();
  let last = 0;

  const fail = (e: unknown) => {
    let error = "The script threw something that can't be shown.";
    try {
      // The body starts on the third line of the function it is made into.
      const line = e instanceof Error ? /<anonymous>:(\d+):\d+/.exec(String(e.stack))?.[1] : undefined;
      error = (e instanceof Error ? `${e.name}: ${e.message}` : String(e)).slice(0, 2000) + (line ? ` (line ${Number(line) - 2})` : "");
    } catch {
      // A getter or toString that throws.
    }
    send({ error });
  };
  process.on("uncaughtException", fail);
  process.on("unhandledRejection", fail);

  const run = async ({ source, tools, message, output }: Start) => {
    const api = Object.create(null) as Record<string, (args?: unknown) => Promise<unknown>>;
    for (const tool of tools) {
      api[tool] = async (args = {}) => {
        if (args === null || typeof args !== "object" || Array.isArray(args)) throw new TypeError(`${tool} takes one object`);
        const id = last + 1;
        const json = JSON.stringify({ id, tool, args });
        if (Buffer.byteLength(json) > message) throw new Error(`${tool}: its arguments are too big (a call is at most ${message} bytes)`);
        last = id;
        return new Promise((ok, no) => {
          waiting.set(id, { ok, no });
          write(json);
        });
      };
    }
    const AsyncFunction = (async () => {}).constructor as new (...a: string[]) => (tools: object) => Promise<unknown>;
    const value = await new AsyncFunction("tools", `"use strict"; ${source}`)(Object.freeze(api));
    const json = JSON.stringify(value) ?? "null";
    if (Buffer.byteLength(json) > output) send({ over: true });
    else write(`{"done":${json}}`);
  };

  // Stdout carries the messages, so what a script logs goes nowhere.
  for (const [k, v] of Object.entries(console)) if (typeof v === "function") (console as unknown as Record<string, unknown>)[k] = () => {};

  let text = "";
  let started = false;
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    text += chunk;
    for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n")) {
      const m = JSON.parse(text.slice(0, at)) as Start | Answer;
      text = text.slice(at + 1);
      if (!started) {
        started = true;
        run(m as Start).catch(fail);
        continue;
      }
      const { id, ok, value, error } = m as Answer;
      const call = waiting.get(id);
      waiting.delete(id);
      if (ok) call?.ok(value);
      else call?.no(new Error(error));
    }
  });
  process.stdin.on("end", () => process.exit());
  send({ ready: true });
}
