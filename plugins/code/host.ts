/**
 * What the code tool needs of `mcp.host` that isn't in plugins/mcp/host.ts
 * yet: a copy of what another branch adds there, and the only one. Once both
 * are merged, this file goes and its imports come from there.
 */
import type { Dispose, Json } from "../../spec/common.ts";
import type { McpHost as Host, ToolDef as Def, ToolResult, ToolRun as Run } from "../mcp/host.ts";

export { HOST, type ToolResult } from "../mcp/host.ts";

/** A tool's answer to another tool: `text` is the tool's own, `said` what the nodes said. */
export type InnerResult = ToolResult & { said?: string };

export interface ToolRun extends Run {
  /** True only for a call matched exactly to Claude Code's PreToolUse hook. */
  hooked?: boolean;
  /** Calls another served tool, in the same run. A node's refusal is `isError`. */
  call?(tool: string, args: { [key: string]: Json }): Promise<InnerResult>;
}

export interface ToolDef extends Omit<Def, "call"> {
  /** The shape of the JSON in `text`. */
  outputSchema?: { [key: string]: Json };
  call(args: { [key: string]: Json }, run: ToolRun | undefined): Promise<ToolResult>;
}

export interface McpHost extends Omit<Host, "add"> {
  add(def: ToolDef): Dispose;
  /** The tools served now. */
  tools?(): ToolDef[];
}
