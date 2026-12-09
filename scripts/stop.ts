/**
 * Stops a server so that its plugins unload first, on Windows too.
 *
 * Elsewhere a signal (SIGTERM) does it: app/server.ts unloads and exits.
 * Windows has no such signal: `process.kill` ends the process at once, and
 * no plugin's undo runs. There, the server is asked through a file in its
 * data folder, `stop.json` (`{ pid, at }`), which it looks for while it runs
 * (`onAsked`) and takes away as it starts to stop. One that doesn't take it
 * (an older commit, or stuck), or doesn't exit in time, is stopped hard.
 *
 * A file, not a route: nothing new listens, so no web page can ask, and
 * whoever can write in the data folder can end the process anyway. Only
 * app/server.ts looks for it, and only on Windows; a host that runs the
 * server its own way (app/tree.ts `serverTree`) has nothing of it. A
 * request left behind names another process, or a time before this one
 * began, so it stops nothing.
 */
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { alive } from "../plugins/claude-code/registry.ts";

/** Where a server is asked to stop, in its data folder. */
export const askFile = (data: string) => join(data, "stop.json");

/** How long a server has (ms): to take the request, then to unload and exit, then to go once it is killed. */
export const LIMITS = { take: 5_000, exit: 15_000, kill: 10_000 };

/** Calls `stop` once, when this process is asked to stop; returns what ends the looking. */
export function onAsked(data: string, stop: () => void, every = 250): () => void {
  const file = askFile(data);
  const timer = setInterval(() => {
    try {
      const asked = JSON.parse(readFileSync(file, "utf8")) as { pid?: unknown; at?: unknown } | null;
      if (asked?.pid !== process.pid || typeof asked.at !== "number" || asked.at < performance.timeOrigin) return;
      rmSync(file);
    } catch {
      // None there, or still being written or held: looked for again.
      return;
    }
    clearInterval(timer);
    stop();
  }, every);
  timer.unref();
  return () => clearInterval(timer);
}

/**
 * How a stop went: `asked`, it took the request and exited by itself;
 * `signalled`, it got the signal and went; `hard`, it was ended without
 * unloading; `running`, it is still there.
 */
export type Stopped = "asked" | "signalled" | "hard" | "running";

/** Stops the server `pid` that keeps its data in `data`. `ask` and `limits` are given only by tests. */
export async function stopServer(pid: number, data: string, { ask = process.platform === "win32", limits = LIMITS } = {}): Promise<Stopped> {
  const gone = async (ms: number, or: () => boolean = () => false) => {
    const end = Date.now() + ms;
    while (alive(pid) && !or() && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
    return !alive(pid);
  };
  if (ask) {
    const file = askFile(data);
    const taken = () => {
      try {
        readFileSync(file);
        return false;
      } catch (e) {
        return (e as NodeJS.ErrnoException).code === "ENOENT";
      }
    };
    try {
      writeFileSync(file, JSON.stringify({ pid, at: Date.now() }));
      await gone(limits.take, taken);
      if (taken() && (await gone(limits.exit))) return "asked";
    } catch {
      // It can't be asked (no data folder yet): stopped hard.
    } finally {
      rmSync(file, { force: true });
    }
  }
  try {
    process.kill(pid);
  } catch (e) {
    // It went in between.
    if ((e as NodeJS.ErrnoException).code !== "ESRCH") throw e;
  }
  if (!(await gone(limits.kill))) return "running";
  return process.platform === "win32" ? "hard" : "signalled";
}

/** What to tell the person of a stop, after which server it was; nothing where a signal did it. */
export function stoppedLine(how: Stopped): string {
  if (how === "asked") return ": its plugins unloaded first";
  if (how === "hard") return ": a hard stop, as it didn't stop when asked. Its plugins didn't unload; those that keep a ledger put things right at its next start";
  return "";
}
