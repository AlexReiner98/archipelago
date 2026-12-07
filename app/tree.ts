/**
 * The server's config tree and the words it seeds: what app/server.ts runs.
 * Kept apart from the server so a host can start from it (`serverTree`) and
 * add its own plugins, through the same loader. The page's tree is here too
 * (`pageTree`, from app/page-tree.ts): the server serves it to the page, so
 * a host leaves a page plugin out by id as it leaves a server one out.
 */
import type { PluginFolders } from "../plugins/claude-code/registry.ts";
import type { Hot } from "../plugins/serving/index.ts";
import { emailIn, OWNER_AT_MACHINE, personOf, type SignInConfig } from "../plugins/signin/index.ts";
import { join } from "node:path";
import type { Entry } from "../runtime/loader.ts";
import { localOrigins } from "../runtime/guard.ts";

export { pageTree } from "./page-tree.ts";

/**
 * What a fresh map says before anyone has written a node: only what fits
 * any repository a run is in. This repository's own rules (the spec, tests,
 * docs, bounded reads, the check) are in its CLAUDE.md, which reaches the
 * people and agents who work on it; a seed would say them in everyone's.
 */
export const SEED = [
  {
    title: "Says the run is recorded",
    kind: "instruction",
    at: ["session_start"],
    words: "This run is recorded on the exchange: every say, refusal and act shows live on the map's page.",
  },
  {
    title: "No secrets",
    kind: "rule",
    at: ["file:.env", "file:**/.env"],
    words: "The map refuses .env files: they hold secrets.",
    refuse: true,
  },
  {
    title: "A new idea fits the schema",
    kind: "rule",
    at: ["file:plugins/**", "file:**/plugins/**"],
    words: [
      "Fit a plugin's data to the types there are before defining any (spec/types.md, Fitting a new idea):",
      "a thing in a model or design is a record (current until superseded); a field (`kind`) before a flavour, and a flavour only adds fields;",
      "a relation is a kind of link, with a few fields if it needs them, and a grouping is `part_of`, never a field;",
      "geometry is a json field with its shape and unit in its doc ([x,y,z] in cm), not a new kind of field;",
      "the graph holds what was chosen, not what was computed: a solve or layout is rebuilt from the items, or kept as one record about them that the next supersedes, never an item per particle or frame;",
      "write only through declared actions (items.create, items.set, items.link), read in bounded pages, and ask schema.check whether facts fit before sending them.",
      "A new base or kind of field is a question for the spec's owner.",
    ].join(" "),
  },
];


export interface TreeOptions {
  /** Where the plugins keep their data. */
  data: string;
  /** The page's port: the adapter listens one above it, the bridge two. */
  port: number;
  /** Whether the server writes files outside its data: a connected folder's hooks and MCP server. */
  write: boolean;
  /** More origins the page, the adapter and the bridge answer, besides the page's own (a host in front of them). */
  origins?: string[];
  /** More Host values they answer (a proxy in front that keeps its own). */
  hosts?: string[];
  /** The checkout people work in, when it isn't the one the server runs from (the live server's): what the page offers to connect. */
  checkout?: string;
  /** Which code and map this server is, for the page's header (plugins/serving): its checkout, its map when it serves one by name, its commit, its plugin folders, and what hot reload does with them, read at each call. */
  serving?: { root?: string; map?: string; commit?: string; folders?: PluginFolders; hot?: () => Hot };
  /** The map's keys (plugins/vault): the folder its data key is kept in, outside every data folder (default `<home>/keys`), and a root key a host gives (64 hex digits; default the system's key store, or ARCHIPELAGO_ROOT_KEY). */
  vault?: { keys?: string; root?: string };
  /** Sign-in for a shared map (plugins/signin): the host's identity provider, passkeys, owners. Absent, no one signs in: the person at the page is the owner. */
  signin?: Omit<SignInConfig, "store">;
  /** Whether the bridge takes plugins at a distance (plugins/bridge, "Plugins at a distance"): code outside the map adding types, actions and checks, as a team's map takes a member's plugin. */
  atDistance?: boolean;
}

/** What the page server is given, so that it answers the same as the adapter and the bridge. */
export function pageAccess({ port: PAGE, origins = [], hosts = [] }: Pick<TreeOptions, "port" | "origins" | "hosts">) {
  return { origins: [...localOrigins(PAGE), ...origins], hosts };
}

/**
 * The server's config tree. A host that runs the server its own way (more
 * plugins, another front) starts from this tree and adds to it.
 */
export function serverTree({ data, port: PAGE, write, origins = [], hosts = [], checkout, serving = {}, vault = {}, signin, atDistance }: TreeOptions): Entry[] {
  // The app's own origin is the page's: the adapter and the bridge answer it, and a host's in front.
  const access = pageAccess({ port: PAGE, origins, hosts });
  // A map served by name: the folders connected to it report by that name, so they follow it to any port (plugins/connect).
  const map = serving.map;
  const hosted = !!origins.length || !!hosts.length;
  return [
    // The map's keys: every store below is encrypted at rest with its own, and the journal's content sealed per item (spec/vault.md).
    { id: "vault", plugin: "plugins/vault/index.ts", config: { data, ...vault } },
    { id: "vault-status", plugin: "plugins/vault/status.ts" },
    { id: "graph", plugin: "plugins/graph/at-rest.ts", config: { store: { dir: join(data, "postgres") } } },
    // Reads of granted types only, each recorded: nothing is granted here, so each is refused (plugins/graph-scope).
    { id: "graph-scope", plugin: "plugins/graph-scope/index.ts" },
    { id: "action", plugin: "plugins/action/index.ts" },
    { id: "types", plugin: "plugins/types/index.ts" },
    { id: "work", plugin: "plugins/work/index.ts" },
    { id: "question", plugin: "plugins/question/index.ts" },
    { id: "record", plugin: "plugins/record/index.ts" },
    { id: "actor", plugin: "plugins/actor/index.ts" },
    { id: "links", plugin: "plugins/links/index.ts" },
    { id: "items", plugin: "plugins/items/index.ts" },
    // Who may see and change what (plugins/share): enforced in the database on a shared map, whose owners sign-in names;
    // one person's own map names none, and stays open.
    // A connected folder's runs act for whoever connected it (plugins/connect, its agent's acts_for); a run in a folder
    // no one connected, on this machine, acts for the person at it (its adapter answers only here).
    {
      id: "share",
      plugin: "plugins/share/index.ts",
      ...(signin?.owners?.length ? { config: { owners: [OWNER_AT_MACHINE, ...signin.owners.map((e) => personOf(emailIn(e)))], agents: { "claude-code": OWNER_AT_MACHINE } } } : {}),
    },
    // Roles: what their members may see and do, under conditions; share enforces them (plugins/role).
    // On a shared map, the admin role is made with it: admins share, make roles and rules, sync, and turn plugins on and off.
    { id: "role", plugin: "plugins/role/index.ts", ...(signin?.owners?.length ? { config: { admin: true } } : {}) },
    // Rules: changes the map refuses, with their own words, the owners' too (plugins/rule).
    { id: "rule", plugin: "plugins/rule/index.ts" },
    { id: "page", plugin: "plugins/page/index.ts" },
    { id: "views", plugin: "plugins/views/index.ts" },
    { id: "switch", plugin: "plugins/switch/server.ts" },
    // The plugins given to the map from the map itself, as items (plugins/plugins). Nothing here runs them, so it takes
    // none (no `kinds`); a host that runs them sets the kinds it follows.
    { id: "plugins", plugin: "plugins/plugins/index.ts" },
    { id: "schema", plugin: "plugins/schema/at-rest.ts", config: { store: { dir: join(data, "postgres") } } },
    { id: "history", plugin: "plugins/history/at-rest.ts", config: { store: { dir: join(data, "postgres") } } },
    { id: "interchange", plugin: "plugins/interchange/index.ts" },
    // Syncs this map with another, both ways, on `npm run map -- sync` (plugins/sync).
    { id: "sync", plugin: "plugins/sync/at-rest.ts", config: { store: { dir: join(data, "postgres") }, ...(map ? { name: map } : {}) } },
    { id: "exchange", plugin: "plugins/exchange/at-rest.ts", config: { store: { dir: join(data, "postgres") } } },
    { id: "agent", plugin: "plugins/agent/index.ts" },
    { id: "git", plugin: "plugins/git/index.ts" },
    { id: "hub", plugin: "plugins/hub/index.ts" },
    // Agents on one repository agree on a shared plan, kept on the map: a write to a file another live run holds is refused (plugins/claim).
    { id: "claim", plugin: "plugins/claim/index.ts", config: { store: { dir: join(data, "postgres") } } },
    { id: "words", plugin: "plugins/words/index.ts", config: { seed: SEED } },
    { id: "scripted", plugin: "plugins/scripted/index.ts" },
    {
      id: "claude-code",
      plugin: "plugins/claude-code/index.ts",
      config: { port: PAGE + 1, ...access, onListen: (p: number) => console.log(`claude-code adapter on http://127.0.0.1:${p}`) },
    },
    { id: "mcp", plugin: "plugins/mcp/index.ts" },
    // Where an item came from: the change that made it, and the run and call it was told in (plugins/origin).
    { id: "origin", plugin: "plugins/origin/index.ts" },
    // What a person copies to connect Claude Code: the adapter as this machine reaches it. A host in front sets its own.
    // A folder's sessions are connected from the page, as an item; its files written only by a server that writes and
    // has no host in front (a host never writes hooks into folders on its own machine). Behind a host, a folder is on a
    // member's machine: connecting it records whom its runs act for, the member copies the setup there.
    { id: "connect", plugin: "plugins/connect/index.ts", config: { hook: `http://127.0.0.1:${PAGE + 1}/hook`, mcp: `http://127.0.0.1:${PAGE + 1}/mcp`, writes: write && !hosted, ...(hosted ? { remote: true } : {}), ...(checkout ? { folder: checkout } : {}), ...(map ? { map } : {}) } },
    {
      id: "connect-write",
      plugin: "plugins/connect/write.ts",
      config: { hook: `http://127.0.0.1:${PAGE + 1}/hook`, mcp: `http://127.0.0.1:${PAGE + 1}/mcp`, ledger: join(data, "connect.json"), ...(map ? { map } : {}) },
      disabled: !write || hosted,
    },
    // Which map, commit and checkout this is, for the page's header. A host in front shows no folder of its machine.
    { id: "serving", plugin: "plugins/serving/index.ts", config: { port: PAGE, ...(map ? { map } : {}), ...(serving.commit ? { commit: serving.commit } : {}), ...(serving.root && !hosted ? { checkout: serving.root } : {}), ...(serving.folders && !hosted ? { folders: serving.folders } : {}), ...(serving.hot && !hosted ? { hot: serving.hot } : {}), ...(!hosted ? { sayCurrent: true } : {}) } },
    // A failure says to look in the server's log: the file a map started with `npm run map` writes. A host in front names no file of its machine.
    { id: "docs", plugin: "plugins/docs/index.ts", ...(hosted ? {} : { config: { log: join(data, "server.log") } }) },
    { id: "docs-tool", plugin: "plugins/docs/tool.ts" },
    { id: "words-tool", plugin: "plugins/words/tool.ts" },
    // The trial code tool, off until turned on (plugins/code). What runs its scripts isn't a security boundary, so a hosted
    // map has neither the tool nor the executor: its entry loads another file, which no switch or config can change.
    ...(hosted
      ? [{ id: "code", plugin: "plugins/code/hosted.ts", disabled: true }]
      : [
          { id: "code-process", plugin: "plugins/code/process.ts", disabled: true },
          { id: "code", plugin: "plugins/code/index.ts", config: { allow: ["recall", "remember", "forget"] }, disabled: true },
        ]),
    {
      id: "bridge",
      plugin: "plugins/bridge/server.ts",
      config: {
        port: PAGE + 2,
        actor: { id: "person:owner", kind: "person" },
        ...access,
        ...(atDistance ? { plugins: {} } : {}),
        onListen: (p: number) => console.log(`bridge on http://127.0.0.1:${p}`),
      },
    },
    // Sign-in for a shared map, its store in the map's database: who each call at the bridge is (plugins/signin).
    ...(signin ? [{ id: "signin", plugin: "plugins/signin/index.ts", config: { ...signin, store: { dir: join(data, "postgres") } } }] : []),
    // The record of scoped reads, for the page. Never graph.scoped itself.
    { id: "graph-scope-serve", plugin: "plugins/graph-scope/serve.ts" },
  ];
}
