/**
 * `mcp.host`: an MCP server a harness adapter runs, which other plugins add
 * tools to. The adapter provides it (plugins/claude-code serves `/mcp`) and
 * knows the client: what a tool is called there, and which run a call
 * belongs to. A tool knows neither: it gets the run, if one is known.
 *
 * A plugin-own key, like `verdict.read`: the mcp plugin and the adapters agree
 * on it here. A candidate for the spec once a second adapter provides it.
 */
import type { ActionInvoke } from "../../spec/action.ts";
import type { AgentRun, Place, RunId } from "../../spec/agent.ts";
import type { Actor, Authority, Dispose, Json } from "../../spec/common.ts";

export const HOST = "mcp.host";

/** The run a tool call belongs to, with the run's own `agent.run` and `action.invoke`. */
export interface ToolRun {
  run: RunId;
  actor: Actor;
  agent: AgentRun;
  invoke: ActionInvoke;
  /**
   * On whose say-so this call is. Absent: the agent's own judgement (`of: "agent"`). A person's (`of: "human"`)
   * only when the adapter knows a person is at the client and drove this call: an app a host in front says
   * acts as its person (plugins/claude-code `appHeader`). Then `for` is that person, and `invoke` acts for them.
   */
  authority?: Authority;
  /** Whom the call is for: the person an app acts as. Its reads and rights are theirs (`caller.as`). */
  for?: Actor;
  /**
   * Calls another tool this host serves, in the same run: its places are
   * reached and it is recorded, as a call of its own. One at a time, in the
   * order made. Every failure is answered as `isError`; it never rejects. It
   * works until the call this was handed to is over. Absent in an inner
   * call: calls don't nest.
   */
  call?(tool: string, args: { [key: string]: Json }): Promise<InnerResult>;
}

export interface ToolResult {
  text: string;
  isError?: boolean;
}

/**
 * What an inner call answers. `text` is the tool's own, as it returned it;
 * `said` is what the nodes said at its places, for the caller to hand on to
 * the agent (the same words aren't said again in this context). When a node
 * refuses, the tool doesn't run: `text` is empty, `isError` is true, and
 * `said` holds the refusal.
 */
export type InnerResult = ToolResult & { said?: string };

export interface ToolDef {
  /** Short, unique on the host: `recall`. */
  name: string;
  /** Said to the agent in the tool list; read each time the list is asked for. */
  description(): string | Promise<string>;
  inputSchema: { [key: string]: Json };
  /** The shape of the JSON in a result's `text`. Not in the tool list yet. */
  outputSchema?: { [key: string]: Json };
  /**
   * MCP's hints about what a call does, sent in the tool list: a client may run a read-only tool without asking,
   * and ask before one that changes or retires things. Hints, not guarantees. Absent: a client assumes it may write.
   */
  annotations?: ToolHints;
  /** `run` is absent when the host can't tell whose call it is. */
  call(args: { [key: string]: Json }, run: ToolRun | undefined): Promise<ToolResult>;
}

/** MCP's tool annotations (2025-06-18): what a call does, for a client deciding whether to ask the person first. */
export interface ToolHints {
  /** Changes nothing. */
  readOnlyHint?: boolean;
  /** May change or retire what is there (true), rather than only add (false). Read only when it doesn't read only. */
  destructiveHint?: boolean;
  /** The same call twice does no more than once. */
  idempotentHint?: boolean;
  /** Reaches outside the map (the web, other systems). */
  openWorldHint?: boolean;
}

export interface McpHost {
  /** Which harness serves it: `claude-code`. */
  harness: string;
  /** The place where the agent is about to call a tool of this host: `tool:mcp__archipelago__recall`. */
  place(tool: string): Place;
  /** Serves a tool, as the calling plugin's; a taken name is refused. */
  add(def: ToolDef): Dispose;
  /** The tools served now, in the order they were added. */
  tools?(): ToolDef[];
}
