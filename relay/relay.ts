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
 * One call may name another map (`map` in a tool's arguments): it goes to
 * that map alone, through a proxy of its own, and the session's route stays
 * as it was. The relay adds `map` to each tool the map lists, and a tool of
 * its own, `maps`, that lists the maps this computer can reach. A session
 * whose route is `off` names none.
 *
 * Plain Node, no imports from the repository but the registry and the proxy.
 * Its main also reads transcripts for analysis, where it was turned on
 * (analysis.ts).
 */
import { proxy, type Wire } from "../plugins/claude-code/proxy.ts";
import { homeOf, MAP_NAME, reachOf } from "../plugins/claude-code/registry.ts";
import { watch } from "./analysis.ts";
import { reachable, repoOf, routeOf, routeWords, type Repo } from "./routes.ts";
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

/** The relay's own tool: the maps a call can name. */
export const MAPS_TOOL = {
  name: "maps",
  description: "The maps this computer can reach, by name, and which one this session reaches. Any other tool takes `map` to send that one call to another map.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
};

/** The argument the relay adds to each tool a map lists. */
export const MAP_ARG = {
  type: "string",
  description: "Another map to send this one call to, by its name (the maps tool lists them). Without it, this session's own map.",
};

/** A map's tools, each given `map`; the map's own list is left as it came. */
function withMapArg(tools: unknown[]): unknown[] {
  return tools.map((t) => {
    if (!t || typeof t !== "object") return t;
    const tool = t as { inputSchema?: { type?: string; properties?: Record<string, unknown> } };
    const schema = tool.inputSchema ?? { type: "object" };
    if (schema.properties?.map) return t;
    return { ...tool, inputSchema: { ...schema, properties: { ...(schema.properties ?? {}), map: MAP_ARG } } };
  });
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
  const wire = (w: Wire & { named?: true }) => {
    const who = { at: now(), kind: "mcp" as const, pid, ...(session.client ? { client: session.client } : {}), ...(key ? { repo: key } : {}), ...(w.map ? { map: w.map } : {}), ...(w.named ? { named: true as const } : {}), to: w.to };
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
  /** The client's own `initialize`, given to each other map this session names. */
  let init: Msg | undefined;
  /** A proxy for each other map a call named: its own session with that map, opened once. */
  const others = new Map<string, ReturnType<typeof proxy>>();
  const otherOf = async (name: string) => {
    let o = others.get(name);
    if (o) return o;
    o = proxy({
      home,
      map: name,
      // That map's own changes are not this session's tools: nothing is passed on.
      send: () => {},
      ...(poll ? { poll } : {}),
      ...(log ? { wire: (w: Wire) => wire({ ...w, named: true }) } : {}),
      missing: () => `The map ${name} isn't running (named by this call; the maps tool lists those this computer can reach)`,
    });
    others.set(name, o);
    if (init) {
      await o.handle(init as never);
      await o.handle({ jsonrpc: "2.0", method: "notifications/initialized" } as never);
    }
    return o;
  };
  const refuse = (msg: Msg, message: string) => ({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message } });
  const text = (msg: Msg, t: string) => ({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: t }] } });

  /** The `maps` tool's answer: the route, then each map by name. Answered here, so it never leaves. */
  const mapsText = () => {
    const route = routeOf(key, home, own());
    const rows = reachable(home);
    const now = rows.filter((r) => r.where !== "here" || r.running);
    const stopped = rows.filter((r) => r.where === "here" && !r.running);
    const line = (r: (typeof rows)[number]) => `- ${r.name}${r.title ? ` (${r.title})` : ""}: ${r.where === "here" ? "on this computer" : r.where === "remote" ? "remote" : "an account's"}${r.name === route.map ? ", this session's" : ""}`;
    return [
      `This session: ${routeWords(route, key)}.`,
      "",
      now.length ? `Maps a call can name (map: "<name>"):\n${now.map(line).join("\n")}` : "No other map can be reached now.",
      ...(stopped.length ? ["", `Kept here, not running (a call to one says so): ${stopped.map((r) => r.name).join(", ")}`] : []),
    ].join("\n");
  };

  return {
    async handle(msg: Msg) {
      if (msg.method === "initialize") {
        init = msg;
        const client = msg.params?.clientInfo?.name;
        if (typeof client === "string" && client && client !== session.client) {
          session.client = client.slice(0, 64);
          const map = own();
          record({ ...session, ...(map ? { map } : {}) }, home);
        }
      }
      const off = () => routeOf(key, home, own()).why === "off";
      if (msg.method === "tools/call" && msg.params?.name === MAPS_TOOL.name && !off()) return text(msg, mapsText());
      const named = msg.method === "tools/call" ? msg.params?.arguments?.map : undefined;
      if (named !== undefined) {
        if (off()) return refuse(msg, `${routeWords(routeOf(key, home, own()), key)}; it names no other map either.`);
        if (typeof named !== "string" || !MAP_NAME.test(named)) return refuse(msg, `"${String(named).slice(0, 80)}" isn't a map's name: the maps tool lists them.`);
        const { map: _, ...args } = msg.params.arguments as Record<string, unknown>;
        const one: Msg = { ...msg, params: { ...msg.params, arguments: args } };
        // This session's own map, named: the call goes as any other.
        if (named === routeOf(key, home, own()).map) return p.handle(one as never);
        if (!reachOf(named, home)) return refuse(msg, `The map ${named} isn't running, or this computer can't reach it: the maps tool lists those it can. Nothing was sent.`);
        return (await otherOf(named)).handle(one as never);
      }
      const out = (await p.handle(msg as never)) as { result?: { tools?: unknown[]; instructions?: unknown } } | undefined;
      if (msg.method === "tools/list" && Array.isArray(out?.result?.tools) && !off()) out.result.tools = [...withMapArg(out.result.tools), MAPS_TOOL];
      if (msg.method === "initialize" && out?.result && !off()) {
        const theirs = typeof out.result.instructions === "string" ? `${out.result.instructions}\n\n` : "";
        out.result.instructions = `${theirs}Other maps: any tool takes \`map\` to send one call to another map by name; the maps tool lists them.`;
      }
      return out;
    },
    close() {
      p.close();
      for (const o of others.values()) o.close();
      others.clear();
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
