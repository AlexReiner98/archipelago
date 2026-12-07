/**
 * The relay: the one MCP server an AI tool is given for Archipelago, at user
 * level, the same in every folder (issue #129). It runs in the session's
 * folder, finds the repository it is in, and sends each message to the map
 * that repository reaches now (routes.ts, `<home>/connections.json`, else
 * the default map), through the proxy (plugins/claude-code/proxy.ts): a map
 * here by name, or one served elsewhere. A change of route applies from the
 * next call; the client is told its tools changed.
 *
 * While it runs, the session is listed (sessions.ts), so `archipelago status`
 * says which sessions reach which map.
 *
 *   node relay/relay.ts
 *
 * Plain Node, no imports from the repository but the registry and the proxy.
 * Its main also reads transcripts for analysis, where it was turned on
 * (analysis.ts).
 */
import { proxy } from "../plugins/claude-code/proxy.ts";
import { homeOf } from "../plugins/claude-code/registry.ts";
import { watch } from "./analysis.ts";
import { repoOf, routeOf, routeWords, type Repo } from "./routes.ts";
import { forget, markSeen, record, sessionOf, type Session } from "./sessions.ts";

type Msg = { jsonrpc: "2.0"; id?: string | number | null; method?: string; params?: any };

export interface RelayOptions {
  /** Sends a message to the client (a line on stdout). */
  send(msg: object): void;
  /** The folder the session runs in (default the process's own). */
  folder?: string;
  /** Its repository; default: found from the folder with git. Null: outside git. */
  repo?: Repo | null;
  home?: string;
  pid?: number;
  poll?: number;
}

export function relay({ send, folder = process.cwd(), repo, home = homeOf(), pid = process.pid, poll }: RelayOptions) {
  const r = repo === undefined ? repoOf(folder) : (repo ?? undefined);
  const key = r?.key;
  const session: Session = { pid, folder: r?.root ?? folder, ...(key ? { repo: key } : {}), started: new Date().toISOString() };
  record(session, home);
  if (key) markSeen(key, home);
  /** This session's own choice, read again at each call (the Connections page sets it). */
  const own = () => sessionOf(pid, home)?.map;
  const p = proxy({
    home,
    send,
    ...(poll ? { poll } : {}),
    map: () => routeOf(key, home, own()).map,
    missing: () => {
      const route = routeOf(key, home, own());
      const words = routeWords(route, key);
      return route.map ? `The map ${route.map} isn't running (${words})` : `This session reaches no map: ${words}`;
    },
  });
  return {
    async handle(msg: Msg) {
      if (msg.method === "initialize") {
        const client = msg.params?.clientInfo?.name;
        if (typeof client === "string" && client && client !== session.client) {
          session.client = client.slice(0, 64);
          const map = own();
          record({ ...session, ...(map ? { map } : {}) }, home);
        }
      }
      return p.handle(msg as never);
    },
    close() {
      p.close();
      forget(pid, home);
    },
  };
}

if (import.meta.main) {
  const r = relay({ send: (m) => process.stdout.write(`${JSON.stringify(m)}\n`) });
  // Analysis, only for the repositories turned on (analysis.ts): one relay on the computer reads, the others wait.
  const stopReading = watch();
  let rest = "";
  const done = () => {
    stopReading();
    r.close();
    process.exit(0);
  };
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk: string) => {
    rest += chunk;
    let nl: number;
    while ((nl = rest.indexOf("\n")) >= 0) {
      const line = rest.slice(0, nl).trim();
      rest = rest.slice(nl + 1);
      if (!line) continue;
      let msg: Msg;
      try {
        msg = JSON.parse(line) as Msg;
      } catch {
        continue;
      }
      void r.handle(msg).then((out) => out && process.stdout.write(`${JSON.stringify(out)}\n`));
    }
  });
  process.stdin.on("end", done);
  process.on("SIGTERM", done);
  process.on("SIGINT", done);
}
