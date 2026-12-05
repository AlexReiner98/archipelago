/**
 * Runs each script in a Node process of its own, that can be killed. It
 * provides `code.executor`.
 *
 * It is NOT a security boundary: README.md says what it stops and what it
 * doesn't, as tested on each version of Node. It keeps a script from using
 * files or too much time by mistake, and one that loops forever from
 * stopping the server.
 *
 * - It gets no permissions (`--permission` and no `--allow-*`), and no
 *   `node:sqlite`, which opens any file whatever the permissions say.
 * - Its environment is empty. On Windows, libuv adds some variables when
 *   they aren't given (PATH, USERNAME), so each is given, blank.
 * - It starts in the root folder, and gets the script on stdin.
 * - What it sends is never trusted: each line's size and shape is checked,
 *   and one that is wrong ends the script.
 *
 * Injects nothing. It declares its effect (spec/effect.md).
 */
import { spawn, type ChildProcess } from "node:child_process";
import { parse as pathOf } from "node:path";
import type { Json } from "../../spec/common.ts";
import type { Context, Plugin } from "../../runtime/core.ts";
import { child, type Sent, type Start } from "./child.ts";
import { deeper, EXECUTOR, type Ended, type Executor, type Job, type Limits } from "./executor.ts";

/** How long a process may take to start, in ms. It isn't counted in the script's time, so a busy computer doesn't use it up. */
export const START = 30_000;
/** Room in a line for what wraps the value a script returns. */
const WRAP = 100;
/** How much of the end of stderr is kept, in characters: V8 says there that it ran out of memory. */
const STDERR = 4000;

/** What libuv gives a process on Windows when its environment doesn't have it. */
const WINDOWS = ["HOMEDRIVE", "HOMEPATH", "LOGONSERVER", "PATH", "SYSTEMDRIVE", "TEMP", "USERDOMAIN", "USERNAME", "USERPROFILE", "WINDIR"];

/** The process's environment: empty, but for SYSTEMROOT on Windows, which Node needs to start. */
export function environment(platform: string = process.platform, env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  if (platform !== "win32") return {};
  return { ...Object.fromEntries(WINDOWS.map((k) => [k, ""])), SYSTEMROOT: env.SYSTEMROOT ?? env.SystemRoot ?? "C:\\Windows" };
}

/** Node's arguments. A Node that doesn't know one of them doesn't start, so it never runs a script with more rights. */
export function argv(limits: Pick<Limits, "memory">): string[] {
  return [
    "--permission",
    "--no-experimental-sqlite",
    `--max-old-space-size=${limits.memory}`,
    "--max-semi-space-size=1",
    "--no-warnings",
    "--input-type=commonjs",
    "--eval",
    `(${child.toString()})()`,
  ];
}

const keys = (m: object, ...want: string[]) => Object.keys(m).sort().join() === want.sort().join();

/** A line from the process as a message, or undefined when it isn't one. */
export function read(line: string): Sent | undefined {
  let m: unknown;
  try {
    m = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (m === null || typeof m !== "object" || Array.isArray(m) || deeper(m)) return undefined;
  const x = m as Record<string, unknown>;
  if (keys(x, "ready") && x.ready === true) return { ready: true };
  if (keys(x, "over") && x.over === true) return { over: true };
  if (keys(x, "done")) return { done: x.done };
  if (keys(x, "error") && typeof x.error === "string") return { error: x.error.slice(0, 2100) };
  const { id, tool, args } = x;
  if (!keys(x, "id", "tool", "args") || !Number.isSafeInteger(id) || typeof tool !== "string" || tool.length > 100) return undefined;
  if (args === null || typeof args !== "object" || Array.isArray(args)) return undefined;
  return { id: id as number, tool, args };
}

const proc: Plugin = {
  id: "code-process",
  about: "Runs each of the code tool's scripts in a process of its own, with limits. It isn't a security boundary.",
  category: "agents",
  effects: [
    {
      does: "Starts a Node process for each script. A script can use the network, so it can change things outside the map.",
      starts: "When an agent with Claude Code's hooks calls the code tool.",
      undo: "no",
    },
  ],
  apply(ctx: Context) {
    const running = new Set<{ process: ChildProcess; closed: Promise<void> }>();
    const kill = () => running.forEach((r) => r.process.kill("SIGKILL"));
    // A server that exits without unloading its plugins still takes its scripts along, unless it was killed itself.
    ctx.effect(() => {
      process.on("exit", kill);
      return () => void process.off("exit", kill);
    });
    ctx.effect(() => async () => {
      kill();
      await Promise.all([...running].map((r) => r.closed));
    });

    const run = ({ source, tools, limits, call, signal }: Job): Promise<Ended> => {
      if (signal.aborted) return Promise.resolve({ state: "stopped", error: "The script was stopped." });
      return new Promise((answer) => {
        let ended: Ended | undefined;
        let timer: ReturnType<typeof setTimeout>;
        const p = spawn(process.execPath, argv(limits), { cwd: pathOf(process.execPath).root, env: environment(), stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
        const me = { process: p as ChildProcess, closed: new Promise<void>((ok) => void p.once("close", () => ok())) };
        running.add(me);

        /** The first end counts. The answer waits until the process is gone. */
        const end = (how: Ended) => {
          if (ended) return;
          ended = how;
          clearTimeout(timer);
          signal.removeEventListener("abort", stop);
          p.kill("SIGKILL");
        };
        const gone = () => {
          running.delete(me);
          answer(ended!);
        };
        const stop = () => end({ state: "stopped", error: "The script was stopped." });
        const invalid = () => end({ state: "error", error: "The script's process sent something that isn't a message, or that is nested too deeply, so it was stopped." });
        const write = (m: object) => {
          if (!ended) p.stdin.write(`${JSON.stringify(m)}\n`);
        };
        signal.addEventListener("abort", stop);
        timer = setTimeout(() => end({ state: "error", error: `The script's process didn't start in ${START / 1000} s.` }), START);

        let started = false;
        let last = 0;
        const take = (line: Buffer) => {
          const m = read(line.toString("utf8"));
          if (!m || "ready" in m === started) return invalid();
          if ("ready" in m) {
            started = true;
            clearTimeout(timer);
            timer = setTimeout(() => end({ state: "limit", limit: "time", error: `The script ran longer than ${limits.time} ms.` }), limits.time);
            return write({ source, tools, message: limits.message, output: limits.output } satisfies Start);
          }
          if ("error" in m) return end({ state: "error", error: m.error });
          if ("over" in m || ("done" in m && line.length > limits.output + '{"done":}'.length)) {
            return end({ state: "limit", limit: "output", error: `The script returned more than ${limits.output} bytes. Return less.` });
          }
          if ("done" in m) return end({ state: "done", value: m.done as Json });
          if (line.length > limits.message) return end({ state: "limit", limit: "message", error: `A call's message was bigger than ${limits.message} bytes.` });
          // Ids count up, so no answer can be given twice.
          if (m.id !== last + 1) return invalid();
          last = m.id;
          void call(m.tool, m.args as { [key: string]: Json }).then(
            (reply) => write({ id: m.id, ...reply }),
            () => write({ id: m.id, ok: false, error: `${m.tool} failed.` }),
          );
        };

        const most = Math.max(limits.message, limits.output) + WRAP;
        let rest: Buffer = Buffer.alloc(0);
        p.stdout.on("data", (chunk: Buffer) => {
          if (ended) return;
          rest = Buffer.concat([rest, chunk]);
          for (let at = rest.indexOf(10); at >= 0 && at <= most && !ended; at = rest.indexOf(10)) {
            const line = rest.subarray(0, at);
            rest = rest.subarray(at + 1);
            take(line);
          }
          // A line that never ends can't fill the server's memory.
          if (!ended && rest.length > most) end({ state: "limit", limit: "message", error: `The script's process sent a message bigger than ${most} bytes.` });
        });
        let said = "";
        p.stderr.on("data", (chunk: Buffer) => (said = (said + chunk.toString("utf8")).slice(-STDERR)));
        // Killed while it is being written to: its close says how it ended.
        p.stdin.on("error", () => {});
        p.once("error", (err) => {
          end({ state: "error", error: `The script's process failed: ${err.message}` });
          if (p.pid === undefined) gone();
        });
        p.once("close", (code, sig) => {
          if (/heap out of memory/.test(said)) end({ state: "limit", limit: "memory", error: `The script used more than ${limits.memory} MB of memory.` });
          else if (started) end({ state: "error", error: `The script's process ended before the script did (${sig ?? `code ${code}`}).` });
          else end({ state: "error", error: `The script's process couldn't start (${sig ?? `code ${code}`}): ${said.trim().slice(0, 500)}` });
          gone();
        });
      });
    };

    ctx.provide<Executor>(EXECUTOR, () => ({ about: "A Node process for each script. It isn't a security boundary.", run }));
  },
};

export default proc;
