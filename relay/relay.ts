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
 * Every message that leaves for a map, and every answer back, is written
 * whole to the traffic log, `<home>/traffic.log` (traffic.ts), with the
 * session, the tool and the map: the person can read exactly what their AI
 * tools sent and got back.
 *
 *   node relay/relay.ts
 *
 * Plain Node, no imports from the repository but the registry and the proxy.
 * Its main also reads transcripts for analysis, where it was turned on
 * (analysis.ts).
 */
import { proxy, type Wire } from "../plugins/claude-code/proxy.ts";
import { homeOf, reachOf } from "../plugins/claude-code/registry.ts";
import { watch } from "./analysis.ts";
import { repoOf, routeOf, routeWords, type Repo } from "./routes.ts";
import { forget, markSeen, record, sessionOf, type Session } from "./sessions.ts";
import { append, type McpLine } from "./traffic.ts";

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
  /** Whether each message to and from the map is written to the traffic log (default true). */
  log?: boolean;
  now?: () => string;
}

/** What a message is, for the log: its method, the tool it calls, its id. A batch is named by its first. */
export function aboutOf(msg: unknown): Pick<McpLine, "method" | "tool" | "id"> {
  const m = (Array.isArray(msg) ? msg[0] : msg) as { method?: unknown; id?: unknown; params?: { name?: unknown } } | undefined;
  if (!m || typeof m !== "object") return {};
  const method = typeof m.method === "string" ? m.method.slice(0, 120) : undefined;
  const tool = method === "tools/call" && typeof m.params?.name === "string" ? m.params.name.slice(0, 120) : undefined;
  const id = typeof m.id === "string" || typeof m.id === "number" || m.id === null ? m.id : undefined;
  return { ...(method ? { method } : {}), ...(tool ? { tool } : {}), ...(id !== undefined ? { id } : {}) };
}

/**
 * What an agent is told while its map doesn't answer, and how it starts. A
 * map served elsewhere (a remote, or one a linked account opens) starts
 * there, so no local command is given for it.
 */
export function downWords(map: string, why: string, home = homeOf()): string {
  if (reachOf(map, home, {})?.remote) return `The map ${map}, served elsewhere, isn't answering (${why})`;
  const start = map === "live" ? "`archipelago`, or `npm run live:start` in the clone" : `\`npm run map -- serve --map ${map}\` in its checkout`;
  return `The map ${map} isn't running (${why}). Start it with ${start}`;
}

export function relay({ send, folder = process.cwd(), repo, home = homeOf(), pid = process.pid, poll, log = true, now = () => new Date().toISOString() }: RelayOptions) {
  const r = repo === undefined ? repoOf(folder) : (repo ?? undefined);
  const key = r?.key;
  const session: Session = { pid, folder: r?.root ?? folder, ...(key ? { repo: key } : {}), started: new Date().toISOString() };
  record(session, home);
  if (key) markSeen(key, home);
  /** This session's own choice, read again at each call (the Connections page sets it). */
  const own = () => sessionOf(pid, home)?.map;
  /** Each message as it crossed, whole, with who sent it and where it went. */
  const wire = (w: Wire) => {
    const who = { at: now(), kind: "mcp" as const, pid, ...(session.client ? { client: session.client } : {}), ...(key ? { repo: key } : {}), ...(w.map ? { map: w.map } : {}), to: w.to };
    if (w.dir === "out") return append({ ...who, dir: "out", ...aboutOf(w.msg), msg: w.msg }, home);
    let body: { msg?: unknown; text?: string } = {};
    if (w.body) {
      try {
        body = { msg: JSON.parse(w.body) };
      } catch {
        body = { text: w.body };
      }
    }
    append({ ...who, dir: "in", ...aboutOf(w.of), ...(w.status !== undefined ? { status: w.status } : {}), ms: w.ms, ...body, ...(w.error ? { error: w.error } : {}) }, home);
  };
  const p = proxy({
    home,
    send,
    ...(poll ? { poll } : {}),
    ...(log ? { wire } : {}),
    // The map's session for this client, listed so analysis can name it beside the transcript (analysis.ts).
    onSession: (s) => {
      if (s) session.mcp = s;
      else delete session.mcp;
      const map = own();
      record({ ...session, ...(map ? { map } : {}) }, home);
    },
    map: () => routeOf(key, home, own()).map,
    missing: () => {
      const route = routeOf(key, home, own());
      const words = routeWords(route, key);
      return route.map ? downWords(route.map, words, home) : `This session reaches no map: ${words}`;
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
