/**
 * The Connections page (issue #129, step 2): which maps this computer can
 * reach, which map each repository goes to, the sessions connected now and
 * where each goes, and the AI tools the relay was given. Every change here is
 * the same as the command that makes it (`archipelago use`, `--here`,
 * `connect`), written to the same files, and the relay follows it from its
 * next call.
 *
 * Served by `archipelago connections` on this computer only (127.0.0.1), at
 * an address with a random token in it: a page of another site can neither
 * read it nor change anything, since every request must carry the token, a
 * change must come from the page's own origin, and the Host must be this one.
 *
 * Its Traffic list shows what each session sent to a map and what came back,
 * whole, newest first, read from the traffic log (traffic.ts); analysis's
 * payloads are listed there too.
 */
import { randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { accounts, currentOf, homeOf, MAP_NAME, remoteOf, servedOf } from "../plugins/claude-code/registry.ts";
import { css, FACES } from "../plugins/style/tokens.ts";
import { hasMap, remotes, useMap } from "../scripts/maps.ts";
import { OFF, readConnections, routeOf, routeWords, setRepo, type Route } from "./routes.ts";
import { seen, sessions, setSessionMap } from "./sessions.ts";
import { setAnalysis, settings, type Level } from "./analysis.ts";
import { exchangesOf, SHOW_MAX, tail, trafficLog, trafficSessions, type Exchange, type TrafficSession } from "./traffic.ts";
import { UI_CSS } from "../sdk/ui.ts";
import { sheet } from "../spec/style.ts";
import { install, ledger, type Command, type Env, type Outcome } from "./tools.ts";

export interface MapRow {
  name: string;
  /** here: kept on this computer; remote: named by hand; account: a linked account's. */
  where: "here" | "remote" | "account";
  title?: string;
  /** For a map kept here: whether its server runs. */
  running?: boolean;
  /** For an account's map: the account and its host. */
  account?: string;
}

export interface State {
  default?: string;
  maps: MapRow[];
  repos: { key: string; own?: string; seen?: string; route: Route; words: string; analysis?: Level }[];
  sessions: { pid: number; client?: string; folder: string; repo?: string; own?: string; route: Route; words: string; started: string }[];
  tools: { tool: string; where: string; at: string }[];
  accounts: { url: string; account: string; maps: number }[];
  /** Where everything sent and received is written: the traffic log. */
  log: string;
}

export interface Traffic {
  log: string;
  /** The sessions in the log, the one heard from last first; `now` while it is connected, with its folder. */
  sessions: (TrafficSession & { now?: boolean; folder?: string })[];
  /** The session shown, and its exchanges, newest first. */
  session?: string;
  exchanges: Exchange[];
  limit: number;
}

/** What went out and came back for one session (default: the one heard from last), newest first, at most `limit`. */
export function trafficOf(home = homeOf(), session?: string, limit = 50): Traffic {
  const lines = tail(home);
  const live = new Map(sessions(home).map((s) => [String(s.pid), s]));
  const all = trafficSessions(lines).map((t) => {
    const l = live.get(t.session);
    return l ? { ...t, now: true, folder: l.folder } : t;
  });
  const shown = session && all.some((t) => t.session === session) ? session : all[0]?.session;
  const n = Math.max(1, Math.min(Number.isFinite(limit) ? Math.floor(limit) : 50, SHOW_MAX));
  return { log: trafficLog(home), sessions: all, ...(shown ? { session: shown } : {}), exchanges: shown ? exchangesOf(lines, shown, n) : [], limit: n };
}

/** The maps this computer can reach: kept here, remote ones named by hand, and the linked accounts'. */
export function mapsOf(home = homeOf()): MapRow[] {
  const rows: MapRow[] = [];
  const dir = join(home, "maps");
  const here = existsSync(dir) ? readdirSync(dir).filter((n) => MAP_NAME.test(n) && hasMap(join(dir, n))) : [];
  for (const name of here) rows.push({ name, where: "here", running: !!servedOf(name, home) });
  for (const r of remotes(home)) rows.push({ name: r.map, where: "remote" });
  for (const a of accounts(home)) for (const m of a.maps) rows.push({ name: m.name, where: "account", account: `${a.account} on ${new URL(a.url).host}`, ...(m.title ? { title: m.title } : {}) });
  // The default first, then what can be reached now, then by name.
  const d = currentOf(home);
  const rank = (m: MapRow) => (m.name === d ? 0 : m.where === "account" ? 1 : m.running ? 2 : m.where === "remote" ? 3 : 4);
  return rows.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}

export function stateOf(home = homeOf()): State {
  const own = readConnections(home).repos;
  const when = seen(home);
  const now = sessions(home);
  const on = settings(home);
  const keys = [...new Set([...Object.keys(own), ...Object.keys(on), ...now.map((s) => s.repo).filter((k): k is string => !!k), ...Object.keys(when)])];
  const repos = keys
    .map((key) => {
      const route = routeOf(key, home);
      return { key, ...(own[key] ? { own: own[key] } : {}), ...(when[key] ? { seen: when[key] } : {}), route, words: routeWords(route, key), ...(on[key] ? { analysis: on[key].level } : {}) };
    })
    .sort((a, b) => (b.seen ?? "").localeCompare(a.seen ?? "") || a.key.localeCompare(b.key));
  const d = currentOf(home);
  return {
    ...(d ? { default: d } : {}),
    maps: mapsOf(home),
    repos,
    sessions: now.map((s) => {
      const route = routeOf(s.repo, home, s.map);
      return { pid: s.pid, ...(s.client ? { client: s.client } : {}), folder: s.folder, ...(s.repo ? { repo: s.repo } : {}), ...(s.map ? { own: s.map } : {}), route, words: routeWords(route, s.repo), started: s.started };
    }),
    tools: Object.entries(ledger(home).tools).map(([tool, t]) => ({ tool, where: t!.where, at: t!.at })),
    accounts: accounts(home).map((a) => ({ url: a.url, account: a.account, maps: a.maps.length })),
    log: trafficLog(home),
  };
}

/** A map's name as a choice: a map that can be reached, `off`, or `default` (take the choice back). */
function choice(value: unknown, home: string): string | undefined | { why: string } {
  if (value === "default" || value === undefined || value === null || value === "") return undefined;
  if (value === OFF) return OFF;
  if (typeof value !== "string" || !MAP_NAME.test(value) || value === "current") return { why: `"${String(value)}" is not a map's name` };
  if (!mapsOf(home).some((m) => m.name === value)) return { why: `no map ${value} can be reached from this computer` };
  return value;
}

export interface Change {
  ok: boolean;
  why?: string;
  said?: string;
  outcomes?: Outcome[];
}

/** One change from the page; the same as the command that makes it. */
export function change(kind: string, body: Record<string, unknown>, home = homeOf(), tools?: { cmd: Command; env?: Env }): Change {
  switch (kind) {
    case "default": {
      if (typeof body.map !== "string") return { ok: false, why: "which map?" };
      const r = useMap(body.map, home);
      return r.ok ? { ok: true, said: `the default map is ${body.map}` } : { ok: false, why: r.why };
    }
    case "repo": {
      const key = body.key;
      if (typeof key !== "string" || !key || key.length > 300) return { ok: false, why: "which repository?" };
      const c = choice(body.map, home);
      if (c && typeof c === "object") return { ok: false, why: c.why };
      setRepo(key, c, home);
      return { ok: true, said: routeWords(routeOf(key, home), key) };
    }
    case "session": {
      const pid = Number(body.pid);
      if (!Number.isInteger(pid) || pid <= 0) return { ok: false, why: "which session?" };
      const c = choice(body.map, home);
      if (c && typeof c === "object") return { ok: false, why: c.why };
      if (!setSessionMap(pid, c, home)) return { ok: false, why: "that session has ended" };
      return { ok: true, said: c === undefined ? "the session follows its repository again" : c === OFF ? "the session reaches no map" : `the session reaches map ${c}` };
    }
    case "analysis": {
      const key = body.key;
      if (typeof key !== "string" || !key || key.length > 300) return { ok: false, why: "which repository?" };
      if (!key.startsWith("dir:") && !/^[a-z0-9.-]+(:\d+)?\/[^\s]+$/i.test(key)) return { ok: false, why: "which repository?" };
      const level = body.level === "off" ? undefined : body.level === "filtered" || body.level === "full" ? body.level : null;
      if (level === null) return { ok: false, why: "analysis is off, filtered or full" };
      setAnalysis(key, level, home);
      return { ok: true, said: level === undefined ? `analysis off for ${key}` : `analysis ${level === "full" ? "on with inputs and results" : "on, filtered"} for ${key}, from now on` };
    }
    case "tools": {
      if (!tools) return { ok: false, why: "this page can't connect AI tools" };
      const outcomes = install(tools.cmd, tools.env);
      return { ok: true, outcomes, said: outcomes.filter((o) => o.state === "added" || o.state === "kept").map((o) => o.label).join(", ") || "no AI tool found" };
    }
  }
  return { ok: false, why: `no change called ${kind}` };
}

const read = (req: IncomingMessage) =>
  new Promise<string>((ok, no) => {
    let b = "";
    req.setEncoding("utf8");
    req.on("data", (c: string) => {
      b += c;
      if (b.length > 10_000) no(new Error("too long"));
    });
    req.on("end", () => ok(b));
    req.on("error", no);
  });

export interface Served {
  url: string;
  server: Server;
  close(): Promise<void>;
}

/** Serves the page on this computer only; its address carries a token of its own. */
export async function servePage(opts: { home?: string; port?: number; tools?: { cmd: Command; env?: Env }; token?: string } = {}): Promise<Served> {
  const home = opts.home ?? homeOf();
  const token = opts.token ?? randomBytes(18).toString("base64url");
  const base = `/${token}/`;
  let origin = "";
  const send = (res: ServerResponse, status: number, type: string, body: string) => {
    res.writeHead(status, { "content-type": type, "cache-control": "no-store", "x-frame-options": "DENY", "referrer-policy": "no-referrer" });
    res.end(body);
  };
  const server = createServer(async (req, res) => {
    const url = req.url ?? "/";
    // Only this address, by this name: a page that renamed itself to 127.0.0.1 (DNS rebinding) is refused.
    if (req.headers.host !== new URL(origin).host) return send(res, 404, "text/plain", "not here");
    // The typeface, where the shared style sheet asks for it: public files, the same in every copy, so no token.
    const face = req.method === "GET" && url.startsWith(FONTS) ? fontOf(url.slice(FONTS.length)) : undefined;
    if (face) {
      res.writeHead(200, { "content-type": "font/woff2", "cache-control": "max-age=86400" });
      return res.end(face);
    }
    if (!url.startsWith(base)) return send(res, 404, "text/plain", "not here");
    const rest = url.slice(base.length);
    try {
      if (req.method === "GET" && (rest === "" || rest === "index.html")) return send(res, 200, "text/html; charset=utf-8", html());
      if (req.method === "GET" && rest === "state") return send(res, 200, "application/json", JSON.stringify(stateOf(home)));
      if (req.method === "GET" && (rest === "traffic" || rest.startsWith("traffic?"))) {
        const q = new URLSearchParams(rest.slice("traffic".length));
        const session = q.get("session") ?? undefined;
        if (session !== undefined && session !== "analysis" && !/^\d{1,10}$/.test(session)) return send(res, 400, "application/json", JSON.stringify({ ok: false, why: "which session?" }));
        return send(res, 200, "application/json", JSON.stringify(trafficOf(home, session, Number(q.get("limit") ?? 50))));
      }
      if (req.method === "POST" && rest.startsWith("change/")) {
        if (req.headers.origin !== origin || !String(req.headers["content-type"]).startsWith("application/json")) return send(res, 403, "application/json", JSON.stringify({ ok: false, why: "a change comes from this page only" }));
        const body = JSON.parse((await read(req)) || "{}") as Record<string, unknown>;
        const c = change(rest.slice("change/".length), body, home, opts.tools);
        return send(res, c.ok ? 200 : 400, "application/json", JSON.stringify(c));
      }
      send(res, 404, "text/plain", "not here");
    } catch (e) {
      send(res, 400, "application/json", JSON.stringify({ ok: false, why: (e as Error).message }));
    }
  });
  await new Promise<void>((ok) => server.listen(opts.port ?? 0, "127.0.0.1", ok));
  origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  return {
    url: `${origin}${base}`,
    server,
    close: () =>
      new Promise<void>((ok) => {
        server.close(() => ok());
        server.closeAllConnections();
      }),
  };
}


/** The faces the page loads, by file name; read from the style plugin, never from the network. */
const FONT_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "plugins", "style", "fonts");
const FONT_FILES = new Set(FACES.map((f) => f.file));
/** Where the shared style sheet (`css()` in the style plugin) asks for them. */
const FONTS = "/plugins/style/fonts/";
export const fontOf = (name: string): Buffer | undefined => (FONT_FILES.has(name) ? readFileSync(join(FONT_DIR, name)) : undefined);

/**
 * The page: plain HTML and a little script, in the tokens every view shares.
 * Each map has a colour of its own (one of the six hues, from its name), and
 * it is drawn wherever the map is: a session's route, a repository's, the
 * list of maps. Where a session goes can be read by colour alone.
 */
export function html(): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Connections · Archipelago</title>
<style>
${css()}
${sheet(UI_CSS)}
* { box-sizing: border-box; }
html { background: var(--bg); scrollbar-color: color-mix(in srgb, var(--dim) 45%, transparent) transparent; }
body { margin: 0; color: var(--fg); font: var(--text)/var(--leading) var(--font); font-variant-numeric: tabular-nums; -webkit-font-smoothing: antialiased; }
::selection { background: var(--lit); color: var(--fg); }
:focus-visible { outline: 2px solid var(--pick); outline-offset: 2px; }
code, .mono { font: var(--text-s)/1.45 var(--mono); }

/* The shell: a bar with the one setting that reaches everything, then the work beside what it works with. */
.bar { background: var(--panel); border-bottom: 1px solid var(--line); }
.bar-in { max-width: 1180px; margin: 0 auto; padding: 20px 24px; display: flex; gap: 24px; align-items: flex-end; justify-content: space-between; flex-wrap: wrap; }
h1 { font-size: 22px; font-weight: var(--bold); letter-spacing: -0.01em; margin: 0; line-height: 1.2; }
.lede { margin: 4px 0 0; color: var(--dim); font-size: var(--text-m); max-width: 62ch; }
.default { display: grid; gap: 4px; font-size: var(--text-s); color: var(--dim); }
.default .pick { display: flex; align-items: center; gap: 8px; }
.grid { max-width: 1180px; margin: 0 auto; padding: 8px 24px 64px; display: grid; grid-template-columns: minmax(0, 1fr) 320px; gap: 40px; }
@media (max-width: 900px) { .grid { grid-template-columns: minmax(0, 1fr); gap: 8px; } }
section { margin-top: 28px; }
h2 { font-size: var(--text); font-weight: var(--bold); margin: 0 0 2px; display: flex; align-items: baseline; gap: 8px; }
.count { font-size: var(--text-s); font-weight: 400; color: var(--dim); }
.note { margin: 0 0 10px; color: var(--dim); font-size: var(--text-m); max-width: 70ch; }

/* Tables: rows to scan, a choice at the end of each. */
table { width: 100%; border-collapse: collapse; margin-top: 8px; }
th { text-align: left; font-size: var(--text-xs); font-weight: 500; color: var(--dim); text-transform: uppercase; letter-spacing: 0.04em; padding: 0 12px 6px 0; border-bottom: 1px solid var(--line); }
td { padding: 10px 12px 10px 0; border-bottom: 1px solid var(--line); vertical-align: top; font-size: var(--text-m); }
td:last-child, th:last-child { padding-right: 0; text-align: right; }
tr.flash td { animation: flash 1.4s cubic-bezier(0.16, 1, 0.3, 1); }
@keyframes flash { from { background: var(--lit); } to { background: transparent; } }
.who { font-weight: 500; }
.sub { color: var(--dim); font-size: var(--text-s); margin-top: 2px; }
.path { overflow-wrap: anywhere; }
@media (max-width: 720px) {
  table, tbody, tr, td { display: block; } tr:first-child:has(th) { display: none; }
  tr { border-bottom: 1px solid var(--line); padding: 10px 0; } td { border: 0; padding: 2px 0; }
  td:last-child { text-align: left; padding-top: 8px; }
}

/* A map: its colour, its name. */
.map { display: inline-flex; align-items: center; gap: 6px; font-weight: 500; white-space: nowrap; }
.dot { width: 10px; height: 10px; border-radius: 50%; background: var(--c, var(--quiet)); flex: none; box-shadow: 0 0 0 2px color-mix(in srgb, var(--c, var(--quiet)) 22%, transparent); }
.dot.hollow { background: transparent; box-shadow: inset 0 0 0 1.5px var(--quiet); }
.none { color: var(--dim); font-weight: 400; }
.why { display: block; color: var(--dim); font-size: var(--text-s); margin-top: 2px; }

/* Controls: the platform's own, in the tokens. */
select, button { font: inherit; font-size: var(--text-m); color: var(--control-fg); background: var(--control); border: 1px solid var(--control-line); border-radius: 8px; padding: 5px 10px; min-height: 32px; transition: border-color 150ms ease-out, background-color 150ms ease-out; }
select.narrow { min-width: 100px; }
select { min-width: 210px; max-width: 100%; cursor: pointer; }
select:hover, button:hover { border-color: var(--dim); }
select:disabled, button:disabled { opacity: 0.55; cursor: progress; }
button.primary { background: var(--pick); color: var(--pick-fg); border-color: var(--pick); font-weight: 500; padding: 6px 14px; cursor: pointer; }
button.primary:hover { background: color-mix(in srgb, var(--pick) 86%, var(--fg)); }

/* The side: lists, not tables. */
aside ul { list-style: none; margin: 8px 0 0; padding: 0; }
aside li { padding: 9px 0; border-bottom: 1px solid var(--line); font-size: var(--text-m); }
aside li .sub { margin-left: 16px; }
.tag { font-size: var(--text-xs); font-weight: 500; color: var(--pick); border: 1px solid color-mix(in srgb, var(--pick) 40%, transparent); border-radius: 999px; padding: 0 7px; margin-left: 4px; }
.run-on { color: var(--held); } .run-off { color: var(--dim); }
details { margin-top: 2px; } summary { cursor: pointer; padding: 9px 0; font-size: var(--text-m); color: var(--dim); border-bottom: 1px solid var(--line); } summary:hover { color: var(--fg); }
.act { margin-top: 14px; display: grid; gap: 8px; justify-items: start; }

.empty { color: var(--dim); font-size: var(--text-m); padding: 14px 0; border-bottom: 1px solid var(--line); max-width: 70ch; }
.empty b { color: var(--fg); font-weight: 500; }
.skel { height: 14px; border-radius: 4px; background: color-mix(in srgb, var(--line) 70%, transparent); margin: 14px 0; }
.skel:nth-child(2) { width: 82%; } .skel:nth-child(3) { width: 64%; }

/* Traffic: one row per message out, opening to what went and what came back, whole. */
.traffic-pick { display: flex; gap: 8px; align-items: center; margin: 4px 0 12px; font-size: var(--text-m); color: var(--dim); flex-wrap: wrap; }
.traffic-pick select { min-width: 280px; }
#traffic .ui-list { margin-top: 4px; }
#traffic .ui-row-head { grid-template-columns: 7.5rem minmax(0, 1fr) auto 1rem; }
#traffic .ui-row-answer { display: none; }
#traffic .ui-row-body { padding-left: var(--space-5); display: grid; gap: var(--space-4); }
.wire-h { font-size: var(--text-s); color: var(--dim); margin: 0 0 4px; overflow-wrap: anywhere; }
pre.wire { margin: 0; max-height: 420px; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; font: var(--text-s)/1.5 var(--mono); background: var(--bg); border-radius: var(--radius); padding: var(--space-4); }
.more { margin-top: 10px; }

#lost { display: none; background: color-mix(in srgb, var(--failed) 12%, var(--panel)); color: var(--fg); border-bottom: 1px solid color-mix(in srgb, var(--failed) 35%, transparent); font-size: var(--text-m); }
#lost div { max-width: 1180px; margin: 0 auto; padding: 10px 24px; }
#said { position: fixed; bottom: 20px; left: 50%; translate: -50% 12px; opacity: 0; pointer-events: none; background: var(--fg); color: var(--bg); border-radius: 8px; padding: 9px 14px; font-size: var(--text-m); max-width: min(560px, calc(100vw - 32px)); box-shadow: 0 6px 24px color-mix(in srgb, var(--fg) 22%, transparent); transition: opacity 200ms cubic-bezier(0.16, 1, 0.3, 1), translate 200ms cubic-bezier(0.16, 1, 0.3, 1); }
#said.show { opacity: 1; translate: -50% 0; }
#said.bad { background: var(--failed); color: #fff; }
@media (prefers-reduced-motion: reduce) { *, #said { transition: none !important; animation: none !important; } }
</style></head>
<body>
<div id="lost" role="alert"><div>This page lost its server, so what it shows may be out of date. Run <code>archipelago connections</code> again to open a fresh one.</div></div>
<header class="bar"><div class="bar-in">
  <div><h1>Connections</h1><p class="lede">Which map each AI session on this computer reaches. A change applies from the session's next call, and nothing is written into any repository.</p></div>
  <label class="default"><span>Default map, for every repository without its own</span><span class="pick" id="default"><span class="dot hollow"></span><select disabled><option>Loading…</option></select></span></label>
</div></header>
<div class="grid">
  <div id="work"><section><div class="skel"></div><div class="skel"></div><div class="skel"></div></section></div>
  <aside id="side"></aside>
</div>
<div id="said" role="status" aria-live="polite"></div>
<script>
const api = (p, body) => fetch(p, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : { cache: "no-store" }).then((r) => r.json());
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const ago = (t) => { if (!t) return ""; const s = (Date.now() - Date.parse(t)) / 1000; return s < 90 ? "just now" : s < 5400 ? Math.round(s / 60) + " min ago" : s < 129600 ? Math.round(s / 3600) + " h ago" : Math.round(s / 86400) + " days ago"; };
const TOOLS = { "claude-code": "Claude Code", codex: "Codex", cursor: "Cursor", gemini: "Gemini CLI", "gemini-cli": "Gemini CLI" };
const WHY = { session: "this session only", repo: "set for this repository", default: "the default", off: "turned off", none: "no default map yet" };
const hue = (name) => { let h = 0; for (const c of String(name)) h = (h * 31 + c.codePointAt(0)) >>> 0; return "var(--hue-" + (1 + (h % 6)) + ")"; };
const dot = (name) => name ? '<span class="dot" style="--c:' + hue(name) + '"></span>' : '<span class="dot hollow"></span>';
const mapLabel = (name) => { const m = state.maps.find((x) => x.name === name); return m && m.title ? m.title : name; };
const leaf = (p) => String(p).replace(/[\\\\/]+$/, "").split(/[\\\\/]/).pop();
let state, seenJson = "", busy = false, flash = "", openFold = false;
const touched = new Set();
document.addEventListener("toggle", (e) => { if (e.target.tagName === "DETAILS") openFold = e.target.open; }, true);
function say(text, bad) { const el = document.getElementById("said"); el.textContent = text; el.className = "show" + (bad ? " bad" : ""); clearTimeout(say.t); say.t = setTimeout(() => (el.className = bad ? "bad" : ""), bad ? 6000 : 3200); }
function options(selected, extra) {
  const out = extra.map(([v, l]) => '<option value="' + esc(v) + '"' + (v === selected ? " selected" : "") + ">" + esc(l) + "</option>");
  for (const m of state.maps) out.push('<option value="' + esc(m.name) + '"' + (m.name === selected ? " selected" : "") + ">" + esc(m.title ? m.title + " (" + m.name + ")" : m.name) + (m.where === "here" && !m.running ? ", not running" : "") + "</option>");
  return out.join("");
}
function route(r, words) {
  const head = r.map ? '<span class="map">' + dot(r.map) + esc(mapLabel(r.map)) + "</span>" : '<span class="map none">' + dot("") + (r.why === "off" ? "Off" : "No map") + "</span>";
  return '<span title="' + esc(words) + '">' + head + '<span class="why">' + esc(WHY[r.why] ?? "") + "</span></span>";
}
function sessionsHtml(s) {
  let h = '<section><h2>Sessions connected now <span class="count">' + s.sessions.length + "</span></h2>";
  h += '<p class="note">Each one follows its repository unless you choose a map for it alone, until it ends.</p>';
  if (!s.sessions.length) return h + '<div class="empty"><b>No session is connected right now.</b> Start Claude Code, Codex, Cursor or Gemini CLI in any folder, and it shows here within a few seconds.' + (s.tools.length ? "" : " First, connect your AI tools (on the right).") + "</div></section>";
  h += "<table><tr><th>Session</th><th>Folder</th><th>Reaches</th><th>For this session alone</th></tr>";
  for (const x of s.sessions) {
    h += '<tr data-row="s' + x.pid + '"' + (flash === "s" + x.pid ? ' class="flash"' : "") + '><td><div class="who">' + esc(TOOLS[x.client] ?? x.client ?? "Starting…") + '</div><div class="sub">' + esc(ago(x.started)) + " · pid " + x.pid + "</div></td>";
    h += '<td><div class="who">' + esc(leaf(x.folder)) + '</div><div class="sub mono path">' + esc(x.folder) + "</div></td>";
    h += "<td>" + route(x.route, x.words) + "</td>";
    h += '<td><select aria-label="Map for this session" data-change="session" data-pid="' + x.pid + '">' + options(x.own ?? "default", [["default", "Follow its repository"], ["off", "Off: no map"]]) + "</select></td></tr>";
  }
  return h + "</table></section>";
}
function reposHtml(s) {
  // A repository changed on this visit stays listed even when its own entry is gone, so the change can be undone here.
  const listed = new Set(s.repos.map((r) => r.key));
  const repos = s.repos.concat([...touched].filter((k) => !listed.has(k)).map((key) => ({ key, route: s.default ? { map: s.default, why: "default" } : { why: "none" }, words: "" })));
  let h = '<section><h2>Repositories <span class="count">' + repos.length + "</span></h2>";
  h += '<p class="note">Known by their git remote, so every clone, worktree and app workspace of one repository reaches the same map. Analysis reads a repository&rsquo;s transcripts on this computer and sends its map the prompts, replies, tool names and paths, timings and token counts; <b>Full</b> adds each call&rsquo;s input and result. File contents and command output never leave on Filtered. What it sends is listed under Traffic.</p>';
  if (!repos.length) return h + '<div class="empty"><b>None yet.</b> A repository shows here once a session runs in it; then you can give it a map of its own, or turn it off.</div></section>';
  h += "<table><tr><th>Repository</th><th>Last session</th><th>Reaches</th><th>Its map</th><th>Analysis</th></tr>";
  for (const r of repos) {
    const name = r.key.startsWith("dir:") ? r.key.slice(4) : r.key;
    h += '<tr data-row="r' + esc(r.key) + '"' + (flash === "r" + r.key ? ' class="flash"' : "") + '><td><div class="who">' + esc(leaf(name)) + '</div><div class="sub mono path">' + esc(name) + "</div></td>";
    h += '<td class="sub">' + esc(ago(r.seen) || "not yet") + "</td><td>" + route(r.route, r.words) + "</td>";
    h += '<td><select aria-label="Map for ' + esc(name) + '" data-change="repo" data-key="' + esc(r.key) + '">' + options(r.own ?? "default", [["default", "The default" + (s.default ? " (" + mapLabel(s.default) + ")" : "")], ["off", "Off: no map"]]) + "</select></td>";
    h += '<td><select class="narrow" aria-label="Analysis for ' + esc(name) + '" data-change="analysis" data-key="' + esc(r.key) + '">' + [["off", "Off"], ["filtered", "Filtered"], ["full", "Full"]].map(([v, l]) => '<option value="' + v + '"' + ((r.analysis ?? "off") === v ? " selected" : "") + ">" + l + "</option>").join("") + "</select></td></tr>";
  }
  return h + "</table></section>";
}
function mapLi(m, s) {
  const where = m.where === "account" ? "Account " + m.account : m.where === "remote" ? "Named by hand" : "This computer";
  const run = m.where === "here" ? ' · <span class="' + (m.running ? "run-on" : "run-off") + '">' + (m.running ? "running" : "not running") + "</span>" : "";
  return '<li><span class="map">' + dot(m.name) + esc(m.title ?? m.name) + "</span>" + (m.name === s.default ? '<span class="tag">default</span>' : "") + '<div class="sub">' + esc(where) + run + (m.title ? ' · <span class="mono">' + esc(m.name) + "</span>" : "") + "</div></li>";
}
function sideHtml(s) {
  let h = '<section><h2>AI tools</h2><p class="note">Each has one entry for Archipelago, in its own settings; no repository gets a file.</p>';
  if (!s.tools.length) h += '<div class="empty"><b>No AI tool is connected yet.</b></div>';
  else { h += "<ul>"; for (const t of s.tools) h += '<li><span class="who">' + esc(TOOLS[t.tool] ?? t.tool) + '</span><div class="sub mono path" style="margin-left:0">' + esc(t.where) + "</div></li>"; h += "</ul>"; }
  h += '<div class="act"><button class="primary" data-act="tools">' + (s.tools.length ? "Connect any new AI tools" : "Connect the AI tools on this computer") + '</button><span class="sub" style="margin:0"><code>archipelago disconnect</code> takes every entry out again.</span></div></section>';
  h += '<section><h2>Maps you can reach <span class="count">' + s.maps.length + "</span></h2>";
  if (!s.maps.length) h += '<div class="empty"><b>None yet.</b> <code>archipelago connect</code> links your account and its maps; <code>archipelago</code> starts a map on this computer.</div>';
  else {
    // The default and what answers now first; maps kept here and stopped fold away.
    const shown = s.maps.filter((m) => m.name === s.default || m.where !== "here" || m.running);
    const folded = s.maps.filter((m) => !shown.includes(m));
    h += "<ul>" + shown.map((m) => mapLi(m, s)).join("") + "</ul>";
    if (folded.length) h += '<details' + (openFold ? " open" : "") + '><summary>' + folded.length + (folded.length === 1 ? " more map" : " more maps") + " on this computer, not running</summary><ul>" + folded.map((m) => mapLi(m, s)).join("") + "</ul></details>";
  }
  h += "</section>";
  if (s.accounts.length) { h += "<section><h2>Linked accounts</h2><ul>"; for (const a of s.accounts) h += '<li><span class="who">' + esc(a.account) + '</span><div class="sub" style="margin-left:0">' + esc(new URL(a.url).host) + " · " + a.maps + (a.maps === 1 ? " map" : " maps") + "</div></li>"; h += '</ul><p class="sub">Unlink this computer from your account page.</p></section>'; }
  return h;
}
const MARK = { done: '<path d="M2.2 6.4 4.8 9 9.8 3.4"/>', bad: '<path d="M6 2.5v4.2M6 9.3v.01"/>', check: '<circle cx="6" cy="6" r="4.2"/>', fold: '<path d="M4.5 2.5 8 6l-3.5 3.5"/>' };
const mark = (k) => '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + MARK[k] + "</svg>";
const status = (tone, words) => '<span class="ui-status ' + tone + '">' + mark(tone) + esc(words) + "</span>";
const size = (n) => n < 1000 ? n + " B" : n < 1e6 ? (n / 1000).toFixed(1) + " KB" : (n / 1e6).toFixed(1) + " MB";
const clock = (t) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
const WHAT = { initialize: "Session opened", "notifications/initialized": "Session ready", "tools/list": "Its tools listed", "tools/call": "Tool call", ping: "Ping", analysis: "Analysis payload" };
const pretty = (v) => typeof v === "string" ? v : JSON.stringify(v, null, 2);
let traffic, trafficJson = "", trafficPick = "", trafficLimit = 50, openRow = "";
function sessionLabel(t) {
  if (t.session === "analysis") return "Analysis, " + t.out + (t.out === 1 ? " payload" : " payloads") + " sent";
  const where = t.folder ? leaf(t.folder) : t.repo ? leaf(t.repo.replace(/^dir:/, "")) : "a folder outside git";
  return (TOOLS[t.client] ?? t.client ?? "A session") + " in " + where + (t.now ? ", connected now" : ", last heard " + ago(t.last)) + " (pid " + t.session + ")";
}
function trafficHtml() {
  const t = traffic;
  let h = '<section id="traffic"><h2>Traffic</h2>';
  h += '<p class="note">Every message an AI session sent to a map, and what came back, newest first and whole. It is kept on this computer for you alone, in <span class="mono">' + esc(t.log) + '</span>.</p>';
  if (!t.sessions.length) return h + '<div class="empty"><b>Nothing has been sent yet.</b> Once a connected session uses a map, each message and its answer show here.</div></section>';
  h += '<label class="traffic-pick"><span>Session</span><select aria-label="Session" data-traffic>' + t.sessions.map((x) => '<option value="' + esc(x.session) + '"' + (x.session === t.session ? " selected" : "") + ">" + esc(sessionLabel(x)) + "</option>").join("") + "</select></label>";
  h += '<div class="ui-list">';
  for (const x of t.exchanges) {
    const key = x.at + "|" + x.method + "|" + (x.tool ?? "");
    const failed = !!x.error || (x.status ?? 200) >= 400 || !!(x.back && x.back.error) || !!(x.back && x.back.result && x.back.result.isError);
    const tone = x.method === "analysis" ? "done" : failed ? "bad" : x.answered ? "done" : "check";
    const words = x.method === "analysis" ? "Sent" : failed ? "Failed" : x.answered ? "Answered" : "No answer";
    const title = x.tool ?? WHAT[x.method] ?? x.method ?? "Answer";
    const what = x.tool ? "Tool call" : "";
    const detail = (x.map ? '<span class="map">' + dot(x.map) + esc(mapLabel(x.map)) + "</span> · " : "") + (what ? esc(what) + " · " : "") + esc(clock(x.at)) + ", " + esc(ago(x.at));
    const aside = "<b>" + esc(size(x.backBytes || x.sentBytes)) + "</b><small>" + esc(x.backBytes ? "back · " + size(x.sentBytes) + " sent" + (x.ms !== undefined ? " · " + x.ms + " ms" : "") : "sent") + "</small>";
    const open = openRow === key;
    h += '<div class="ui-row' + (open ? " open" : "") + '"><div class="ui-row-head" role="button" tabindex="0" aria-expanded="' + open + '" data-row="' + esc(key) + '"><span>' + status(tone, words) + '</span><span><div class="ui-row-title">' + esc(title) + '</div><div class="ui-row-detail">' + detail + '</div></span><span class="ui-row-answer"></span><span class="ui-row-aside">' + aside + '</span><span class="ui-row-fold">' + mark("fold") + "</span></div>";
    if (open) {
      h += '<div class="ui-row-body">';
      if (x.sent !== undefined) h += '<div><p class="wire-h">Sent' + (x.to ? " to " + esc(x.to) : "") + ", " + esc(size(x.sentBytes)) + '</p><pre class="wire">' + esc(pretty(x.sent)) + "</pre></div>";
      if (x.error) h += '<div><p class="wire-h">Nothing came back</p><pre class="wire">' + esc(x.error) + "</pre></div>";
      else if (x.answered) h += '<div><p class="wire-h">Came back' + (x.status ? ", status " + x.status : "") + (x.ms !== undefined ? ", in " + x.ms + " ms" : "") + ", " + esc(size(x.backBytes)) + '</p><pre class="wire">' + (x.back !== undefined || x.backText ? esc(pretty(x.back ?? x.backText)) : "Nothing: the map took it.") + "</pre></div>";
      h += "</div>";
    }
    h += "</div>";
  }
  h += "</div>";
  if (t.exchanges.length >= t.limit && t.limit < ${SHOW_MAX}) h += '<button class="more" data-more>Show older messages</button>';
  return h + "</section>";
}
async function loadTraffic(force) {
  try {
    const next = await api("traffic?" + new URLSearchParams({ ...(trafficPick ? { session: trafficPick } : {}), limit: String(trafficLimit) }));
    const json = JSON.stringify(next);
    if (!force && json === trafficJson) return;
    trafficJson = json; traffic = next;
    if (document.activeElement && document.activeElement.matches && document.activeElement.matches("select[data-traffic]")) return;
    const el = document.getElementById("traffic-slot"); if (el) el.innerHTML = trafficHtml();
  } catch {}
}
function render() {
  const s = state;
  const d = document.getElementById("default");
  d.innerHTML = dot(s.default) + '<select aria-label="Default map" data-change="default">' + options(s.default ?? "", s.default ? [] : [["", "None yet: choose one"]]) + "</select>";
  document.getElementById("work").innerHTML = sessionsHtml(s) + reposHtml(s) + '<div id="traffic-slot">' + (traffic ? trafficHtml() : "") + "</div>";
  document.getElementById("side").innerHTML = sideHtml(s);
}
async function load(force) {
  if (busy) return;
  try {
    const next = await api("state");
    document.getElementById("lost").style.display = "none";
    const json = JSON.stringify(next);
    state = next;
    // Draw again only when something changed, and never under an open choice.
    if ((force || json !== seenJson) && (!document.activeElement || document.activeElement.tagName !== "SELECT")) { seenJson = json; render(); }
  } catch { document.getElementById("lost").style.display = "block"; }
}
document.addEventListener("change", async (e) => {
  if (e.target.matches("select[data-traffic]")) { trafficPick = e.target.value; trafficLimit = 50; openRow = ""; e.target.blur(); return loadTraffic(true); }
  const el = e.target.closest("[data-change]"); if (!el) return;
  busy = true; el.disabled = true;
  const kind = el.dataset.change;
  const body = kind === "default" ? { map: el.value } : kind === "repo" ? { key: el.dataset.key, map: el.value } : kind === "analysis" ? { key: el.dataset.key, level: el.value } : { pid: Number(el.dataset.pid), map: el.value };
  try { const r = await api("change/" + kind, body); if (r.ok && (kind === "repo" || kind === "analysis")) touched.add(body.key); say(r.ok ? r.said.replace(/^the /, "The ") + "." : r.why, !r.ok); }
  catch { say("That change didn't reach the server: run archipelago connections again.", true); }
  flash = kind === "session" ? "s" + body.pid : kind === "repo" || kind === "analysis" ? "r" + body.key : "";
  busy = false; el.blur(); await load(true); setTimeout(() => (flash = ""), 1500);
});
function toggleRow(head) { openRow = openRow === head.dataset.row ? "" : head.dataset.row; document.getElementById("traffic-slot").innerHTML = trafficHtml(); const again = [...document.querySelectorAll("#traffic [data-row]")].find((x) => x.dataset.row === head.dataset.row); if (again) again.focus(); }
document.addEventListener("keydown", (e) => { const head = e.target.closest && e.target.closest("#traffic [data-row]"); if (head && e.target === head && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); toggleRow(head); } });
document.addEventListener("click", async (e) => {
  const head = e.target.closest("#traffic [data-row]"); if (head) return toggleRow(head);
  if (e.target.closest("[data-more]")) { trafficLimit = ${SHOW_MAX}; return loadTraffic(true); }
  const el = e.target.closest("[data-act]"); if (!el) return;
  const was = el.textContent; el.disabled = true; el.textContent = "Connecting…"; el.setAttribute("aria-busy", "true");
  try { const r = await api("change/" + el.dataset.act, {}); say(r.ok ? "Connected: " + r.said + "." : r.why, !r.ok); }
  catch { say("That didn't reach the server: run archipelago connections again.", true); }
  el.disabled = false; el.textContent = was; el.removeAttribute("aria-busy"); load(true);
});
load(true).then(() => loadTraffic(true)); setInterval(() => { load(); loadTraffic(); }, 2000);
</script></body></html>`;
}
