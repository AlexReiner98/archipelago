/**
 * The connect plugin's folders, server side: a folder whose Claude Code sessions
 * report to this map, from a terminal or the desktop app. Connecting is an
 * item on the map (a `connection`, here.ts) and every change to it an
 * action, so history shows who connected what, and `history.undo` takes it
 * back. Writing the folder's files is the writer's (write.ts), loaded only
 * when the server writes.
 *
 * - `connect.here` ({ folder? }): the folder's connection on (made the first
 *   time). No folder: this server's own checkout. Refused where the server
 *   writes no files (`npm run dev`): the terminal command, which writes
 *   nothing, is the way there.
 * - `connect.away` ({ folder? }): its connection off. The writer takes out
 *   what it added.
 * - `connect.folder` ({ folder? }): whether it is connected, and whether this
 *   server writes; `reports_to` when its files name another map. Read only.
 * - A folder reports to one map: `connect.here` is refused for a folder
 *   whose files name another map that is there (`reportsElsewhere`), naming
 *   it, and the writer leaves such a folder alone.
 * - Whom its runs act for: a connection has an agent of its own
 *   (`agent:<connection>`), and `connect.here` lends it the rights of whoever
 *   connects it, with an `acts_for` from the agent to them, in the same change
 *   set: history shows it, undo takes it back, and the person sees it.
 *   `connect.away` takes the lending away with the connection.
 * - `connect.runs_as` ({ folder, person? }): the agent a run in a folder acts
 *   as, asked by the adapter (plugins/claude-code) once a run, plugins only.
 *   The connection that is on whose folder holds it, the deepest; with
 *   `person` (a host in front named them), only one whose agent acts for that
 *   person alone. None: the adapter's own agent on this machine, no one's for
 *   a person a host named.
 * - `remote` (config): folders are on the members' machines, behind a host.
 *   A connection is then each person's own, for a folder as their machine
 *   names it: recorded, never looked at or written here.
 *
 * Config (connect's): `writes` (as the server: false under `--no-write` or
 * with a host in front), `home` (never written in). Uses types.define,
 * graph.read, action.register, which connect injects.
 */
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { homeOf, MAP_NAME, mapDir } from "../claude-code/registry.ts";
import type { ActionContext, ActionRegister } from "../../spec/action.ts";
import type { Fact } from "../../spec/changeset.ts";
import type { Id, Json } from "../../spec/common.ts";
import { Refused } from "../../spec/common.ts";
import type { GraphRead, Item } from "../../spec/graph.ts";
import { LIMIT_MAX } from "../../spec/graph.ts";
import type { TypesDefine } from "../../spec/types.ts";
import { LINKS } from "../../spec/share.ts";
import type { Context } from "../../runtime/core.ts";
import { safeFolder } from "../project-files/write.ts";
import { CONNECTION, MCP, NAME, TYPE } from "./here.ts";
import { FOLDER } from "./setup.ts";

export const HERE = "connect.here";
export const AWAY = "connect.away";
export const FOLDER_STATE = "connect.folder";
export const RUNS_AS = "connect.runs_as";

/** A connection's own agent: its runs act as it, with the rights of whoever connected the folder. */
export const agentOf = (connection: Id): Id => `agent:${connection}`;

/**
 * A folder as a key: forward slashes, no trailing one, and lower case where
 * the path is Windows' (a drive letter or a backslash), which ignores case.
 * A folder named by another machine is compared as that machine would.
 */
export function folderKey(folder: string): string {
  const windows = /^[A-Za-z]:/.test(folder) || folder.includes("\\");
  const k = folder.replaceAll("\\", "/").replace(/\/+$/, "");
  return windows ? k.toLowerCase() : k;
}

/** Whether `cwd` is `folder` or inside it. */
export const holds = (folder: string, cwd: string): boolean => {
  const f = folderKey(folder);
  const c = folderKey(cwd);
  return c === f || c.startsWith(f + "/");
};

export interface FoldersConfig {
  /** Whether the server writes files (a connection then reaches the folder's settings). Default true. */
  writes?: boolean;
  home?: string;
  /** The map's name, when the server serves one by name. */
  map?: string;
  /** Where maps by name are kept (ARCHIPELAGO_HOME, default ~/.archipelago): to tell whether a folder reports to another one. */
  maps?: string;
  /**
   * Folders are on the members' machines, behind a host in front: a connection is each person's own, for a
   * folder as their machine names it, recorded on the map, never looked at or written here. Default false.
   */
  remote?: boolean;
}

/**
 * The other map a folder reports to, when its `.mcp.json` names one by name
 * (plugins/claude-code/proxy.ts <name>) and that map is there: a folder
 * reports to one map, and the one its files name keeps it. Files that name a
 * port (an older server's), a map that is gone, or none are not another map's.
 */
export function reportsElsewhere(folder: string, map: string | undefined, maps: string): string | undefined {
  let server: { args?: unknown } | undefined;
  try {
    server = (JSON.parse(readFileSync(join(folder, MCP), "utf8")) as { mcpServers?: Record<string, typeof server> }).mcpServers?.[NAME];
  } catch {
    return undefined;
  }
  const args: unknown[] = Array.isArray(server?.args) ? server.args : [];
  const name = typeof args[0] === "string" && /proxy\.ts$/.test(args[0]) ? args[1] : undefined;
  if (typeof name !== "string" || !MAP_NAME.test(name) || name === map) return undefined;
  // A map there: its database (postgres/), or the SQLite files of one not yet moved.
  const dir = mapDir(name, maps);
  return existsSync(join(dir, "postgres", "PG_VERSION")) || existsSync(join(dir, "graph.sqlite")) ? name : undefined;
}

const refuse = (code: string, message: string) => new Refused({ code, message, by: { plugin: "connect" } });
const folderInput = { type: "object", properties: { folder: { type: "string", description: "An absolute folder. Default: this server's own checkout." } } };
/** An absolute folder on any machine: `/…`, `C:\…`, or `\\server\…`. */
const ABSOLUTE = /^(\/|[A-Za-z]:[\\/]|\\\\)/;

/** Defines the connection type and registers connect.here, connect.away and connect.folder; `checkout` is the folder when none is named. */
export function folders(ctx: Context, config: FoldersConfig, checkout: string): void {
  {
    const graph = ctx.get<GraphRead>("graph.read");
    const register = ctx.get<ActionRegister>("action.register");
    const writes = config.writes !== false;
    const home = config.home ?? homedir();
    ctx.get<TypesDefine>("types.define").base(CONNECTION);

    const remote = config.remote === true;
    /** The links an agent's rights come from: each acts_for out of it. */
    const lent = async (agent: Id) => (await graph.links(agent, { type: LINKS.actsFor, dir: "out" }, { limit: LIMIT_MAX })).items;
    /** A folder's connection, if it has one: with a host in front, the caller's own (its agent acts for them). */
    const find = async (folder: string, who?: Id): Promise<Item | undefined> => {
      for (let p = await graph.of(TYPE, { limit: LIMIT_MAX }); ; p = await graph.of(TYPE, { limit: LIMIT_MAX, after: p.next })) {
        for (const i of p.items) {
          if (typeof i.fields.folder !== "string" || folderKey(i.fields.folder) !== folderKey(folder)) continue;
          if (!remote || (who && (await lent(agentOf(i.id))).some((l) => l.to === who))) return i;
        }
        if (!p.next) return undefined;
      }
    };
    const folderOf = async (input: { folder?: string }): Promise<string> => {
      if (remote) {
        const folder = typeof input.folder === "string" ? input.folder.trim() : "";
        if (!ABSOLUTE.test(folder) || folder.length > 1024 || /^([A-Za-z]:)?[\\/]*$/.test(folder)) {
          throw refuse("connect.folder", "Name the folder on your own computer, as a full path such as C:\\Users\\me\\project or /home/me/project: not a drive's root.");
        }
        return folder;
      }
      const folder = resolve(input.folder ?? checkout);
      if (!(await safeFolder(folder, home))) throw refuse("connect.folder", `${folder} can't be connected: it must be a folder that is there, not the home folder or one above it, a drive's root, or under ~/.claude.`);
      return folder;
    };
    /**
     * The facts that lend the connection's agent the caller's rights, and take away any it had from someone
     * else (share refuses that to anyone but them and the map's owners). The agent is made the first time, and
     * the caller's own node if the map has none (the person at a map without sign-in), so the link holds.
     */
    const lend = async (call: ActionContext, it: Id, title: string): Promise<Fact[]> => {
      const who = call.caller.actor;
      if (!who) return [];
      const agent = agentOf(it);
      const [a, me] = await graph.get([agent, who.id]);
      const facts: Fact[] = [];
      if (!me) facts.push(["+", who.id, "type", "actor"], ["+", who.id, "title", who.id.replace(/^person:/, "")], ["+", who.id, "kind", who.kind], ["+", who.id, "status", "active"]);
      if (!a) facts.push(["+", agent, "type", "actor"], ["+", agent, "title", title], ["+", agent, "kind", "agent"], ["+", agent, "status", "active"]);
      const links = a ? await lent(agent) : [];
      for (const l of links) if (l.to !== who.id) facts.push(...drop(l));
      if (!links.some((l) => l.to === who.id)) {
        const id: Id = `l_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
        facts.push(["+", id, "type", LINKS.actsFor], ["+", id, "from", agent], ["+", id, "to", who.id]);
      }
      return facts;
    };
    const drop = (l: Item): Fact[] => [["-", l.id, "type", l.type], ...Object.entries(l.fields).map(([k, v]) => ["-", l.id, k, v as Json] as Fact)];
    const status = (call: ActionContext, it: Item, to: "on" | "off") => {
      if (it.fields.status === to) return;
      const facts: Fact[] = [];
      if (it.fields.status !== undefined) facts.push(["-", it.id, "status", it.fields.status]);
      facts.push(["+", it.id, "status", to]);
      call.write(facts);
    };

    /** The folder an action names: on this machine, resolved, its checkout by default; behind a host, as given. */
    const named = async (input: { folder?: string }): Promise<string> => (remote ? folderOf(input) : resolve(input.folder ?? checkout));
    /** Whom a connection's runs act for, as the caller may see it: the agent's lending, followed to a person (at most 4 steps). */
    const actsFor = async (it: Item): Promise<{ id: Id; name: string } | undefined> => {
      let at: Id = agentOf(it.id);
      for (let step = 0; step < 4; step++) {
        const [l] = await lent(at);
        if (!l) return step ? { id: at, name: await nameOf(at) } : undefined;
        at = l.to;
      }
      return { id: at, name: await nameOf(at) };
    };
    const nameOf = async (id: Id): Promise<string> => {
      const [it] = await graph.get([id]);
      return typeof it?.fields.title === "string" ? it.fields.title : id.replace(/^person:/, "");
    };

    register.register({
      name: HERE,
      title: "Connect a folder's Claude Code sessions to this map",
      doc: "Its sessions then report here, from a terminal or the desktop app: the map's hooks and MCP server go into the folder's .claude/settings.local.json and .mcp.json, kept out of git. Its runs act for you: they see and do what you may, no more. Start a new session there after. connect.away or history.undo takes it out. Behind a host, name the folder as your own computer does, and copy the setup there.",
      input: folderInput,
      async run(input: { folder?: string }, call: ActionContext) {
        if (!writes && !remote) throw refuse("connect.no_write", `This server writes no files (npm run dev), so a folder can't be connected from here. Start one session that writes nothing instead, in the checkout: ${FOLDER}`);
        const folder = await folderOf(input);
        const other = remote ? undefined : reportsElsewhere(folder, config.map, config.maps ?? homeOf());
        if (other) throw refuse("connect.elsewhere", `${folder} reports to map ${other}. A folder reports to one map: disconnect it there first (connect.away on ${other}'s page), then connect it here.`);
        const had = await find(folder, call.caller.actor?.id);
        if (had) {
          status(call, had, "on");
          call.write(await lend(call, had.id, String(had.fields.title ?? folder)));
          return { connection: had.id, folder, agent: agentOf(had.id) };
        }
        const id: Id = `c_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
        const name = folder.split(/[\\/]/).filter(Boolean).pop() ?? folder;
        const title = `Claude Code in ${name}`;
        call.write([
          ["+", id, "type", TYPE],
          ["+", id, "title", title],
          ["+", id, "note", "Start a new Claude Code session in this folder, from a terminal or the desktop app: it reports here, and acts for whoever connected it. Set it off, or undo this, to take the hooks and MCP server out again."],
          ["+", id, "folder", folder],
          ["+", id, "status", "on"],
          ...(await lend(call, id, title)),
        ]);
        return { connection: id, folder, agent: agentOf(id) };
      },
    });

    register.register({
      name: AWAY,
      title: "Disconnect a folder's Claude Code sessions",
      doc: "Its connection off, and its runs no longer act for anyone: what was added to its files is taken out. New sessions there no longer report.",
      input: folderInput,
      async run(input: { folder?: string }, call: ActionContext) {
        const folder = await named(input);
        const had = await find(folder, call.caller.actor?.id);
        if (had) {
          status(call, had, "off");
          const facts: Fact[] = [];
          for (const l of await lent(agentOf(had.id))) facts.push(...drop(l));
          call.write(facts);
        }
        return { folder, ...(had ? { connection: had.id } : {}) };
      },
    });

    register.register({
      name: FOLDER_STATE,
      title: "Whether a folder's sessions are connected",
      doc: "connected: its connection is on; writes: whether this server writes the files; acts_for (and acts_for_name, acts_for_you): whom its runs act for. Read only.",
      input: folderInput,
      async run(input: { folder?: string }, call: ActionContext) {
        const folder = await named(input);
        const had = await find(folder, call.caller.actor?.id);
        const other = remote ? undefined : reportsElsewhere(folder, config.map, config.maps ?? homeOf());
        const on = had?.fields.status === "on" && !other;
        const who = on && had ? await actsFor(had) : undefined;
        const yours = !!who && who.id === call.caller.actor?.id;
        return { folder, connected: on, writes, ...(had ? { connection: had.id } : {}), ...(who ? { acts_for: who.id, acts_for_name: who.name, acts_for_you: yours } : {}), ...(other ? { reports_to: other } : {}) };
      },
    });

    // The adapter's question, once a run: which agent a run in this folder acts as. Asked by a plugin, never a caller.
    register.register({
      name: RUNS_AS,
      title: "Which agent a folder's runs act as",
      doc: "The agent of the connection that is on whose folder holds this one (the deepest); with person, only one whose agent acts for that person alone. Asked by the Claude Code adapter, plugins only. Read only.",
      input: { type: "object", properties: { folder: { type: "string" }, person: { type: "string" } }, required: ["folder"] },
      async run(input: { folder: string; person?: string }, call: ActionContext) {
        if (call.caller.actor) throw refuse("connect.plugins_only", "Only the adapter asks which agent a folder's runs act as.");
        if (typeof input.folder !== "string" || !input.folder) return {};
        let best: Item | undefined;
        for (let p = await graph.of(TYPE, { limit: LIMIT_MAX }); ; p = await graph.of(TYPE, { limit: LIMIT_MAX, after: p.next })) {
          for (const i of p.items) {
            if (i.fields.status !== "on" || typeof i.fields.folder !== "string" || !holds(i.fields.folder, input.folder)) continue;
            if (best && folderKey(String(best.fields.folder)).length >= folderKey(i.fields.folder).length) continue;
            // A connection made before it had an agent says nothing of whom. One whose lending was taken away acts
            // as its agent, for no one; for a person a host named, only an agent that acts for them alone.
            const [agent] = await graph.get([agentOf(i.id)]);
            if (!agent) continue;
            if (input.person) {
              const links = await lent(agent.id);
              if (!links.length || !links.every((l) => l.to === input.person)) continue;
            }
            best = i;
          }
          if (!p.next) break;
        }
        return best ? { agent: agentOf(best.id), connection: best.id } : {};
      },
    });
  }
}
