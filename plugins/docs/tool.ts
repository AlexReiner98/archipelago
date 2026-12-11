/**
 * The docs plugin's tool: agents read the same reference the Plugins view
 * draws, as the MCP tool `plugins` on the adapter's server (`mcp.host`).
 * A plugin of its own beside `docs`, so the reference stands without an MCP
 * server and the tool goes when either does.
 *
 * - No input: each plugin in one line, what it provides and its actions, and
 *   which of them are irreversible (spec/effect.md).
 * - `plugin`: that plugin's whole entry.
 *
 * Where the map was given plugins from the map itself (spec/plugins.md), the
 * list ends with them, read as the agent (`plugins.list`, its own rights):
 * the version that runs, and the newest at its source when that is newer,
 * with the reload that fetches it.
 */
import type { Context, Plugin } from "../../runtime/core.ts";
import { HOST, type McpHost, type ToolResult } from "../mcp/host.ts";
import { irreversibleActions, KEY, type DocsRead } from "./read.ts";
import type { Json } from "../../spec/common.ts";
import { ACTIONS, shortVersion, type Given, type GivenPage } from "../../spec/plugins.ts";
import type { PluginDoc } from "./read.ts";

export const DESCRIPTION =
  "The plugins running on the server, read from the plugins themselves: what each provides and injects (with the spec contract), its actions and their inputs, " +
  "the kinds of item it defines, the places it speaks at, its config, and what it declares it does outside the map. " +
  "An irreversible action has an effect there that can't be undone. No effects listed means none declared, not that there are none. Give plugin for one in full.";

/** One line per plugin: its state, what it is for, what it provides, its actions. */
export function brief(docs: PluginDoc[]): string {
  return docs
    .map((d) => {
      const parts = [`${d.id} (${d.state})${d.about ? ` ${d.about}` : ""}`];
      if (d.provides.length) parts.push(`provides ${d.provides.map((k) => k.key).join(", ")}`);
      if (d.actions.length) parts.push(`actions ${d.actions.map((a) => a.name).join(", ")}`);
      const marked = irreversibleActions(d);
      if (marked.length) parts.push(`irreversible: ${marked.join(", ")}`);
      if (d.places.length) parts.push(`speaks at ${d.places.length} place${d.places.length === 1 ? "" : "s"}`);
      if (d.missing?.length) parts.push(`waits for ${d.missing.join(", ")}`);
      if (d.stuck) parts.push(d.stuck);
      else if (d.error) parts.push(`failed: ${d.error}${d.where?.file ?? d.where?.module ? ` (at ${d.where.file ?? d.where.module})` : ""}`);
      if (d.kept) parts.push(`its last change failed and what ran before was kept: ${d.kept.message}`);
      return parts.join("; ");
    })
    .join("\n");
}

/** The plugins given to the map, a line each: where from, the version that runs, and a newer one with how to take it. */
export function givenLines(given: readonly Given[]): string {
  const on = given.filter((g) => g.on);
  if (!on.length) return "";
  const v = (x: { id: string; at?: string }) => `${shortVersion(x.id)}${x.at ? ` (${x.at.slice(0, 10)})` : ""}`;
  const lines = on.map((g) => {
    const parts = [`${g.name} from ${g.from}`, g.state ?? "not started yet"];
    if (g.runs) parts.push(`runs ${v(g.runs)}`);
    // The commit's own words stay out: they are the repository author's, not the map's, and an agent reads this.
    if (g.update && g.newest) parts.push(`updating by itself to ${v(g.newest)}`);
    else if (g.newer && g.newest) parts.push(`newer at its source: ${v(g.newest)}; ${ACTIONS.reload} { "name": "${g.name}" } takes it, undo goes back`);
    else if (g.newest) parts.push("up to date");
    if (g.follow === false) parts.push(`kept on its version; ${ACTIONS.follow} { "name": "${g.name}", "follow": true } has it update by itself`);
    return parts.join("; ");
  });
  return `Given to this map from the map itself (${ACTIONS.list}):\n${lines.join("\n")}`;
}

const tool: Plugin = {
  id: "docs-tool",
  about: "Lets agents read what every plugin is for and what it adds.",
  category: "views",
  inject: [HOST, KEY],
  apply(ctx: Context) {
    const docs = ctx.get<DocsRead>(KEY);
    ctx.get<McpHost>(HOST).add({
      name: "plugins",
      description: () => DESCRIPTION,
      inputSchema: { type: "object", properties: { plugin: { type: "string", description: "A plugin's id: its whole entry." } } },
      async call(args, run): Promise<ToolResult> {
        const all = await docs.plugins();
        if (typeof args.plugin !== "string" || !args.plugin) {
          // As the agent, with its own rights: a map that wasn't given any, or has no plugins plugin, adds nothing.
          const out = run ? await run.invoke.invoke({ action: ACTIONS.list, input: {} as Json, authority: run.authority ?? { of: "agent", basis: "read the plugins" }, reason: "List the plugins given to the map" }).catch(() => undefined) : undefined;
          const given = out?.ok ? givenLines((out.output as unknown as GivenPage).items) : "";
          return { text: given ? `${brief(all)}\n\n${given}` : brief(all) };
        }
        const one = all.find((d) => d.id === args.plugin);
        if (!one) return { text: `No plugin ${JSON.stringify(args.plugin)} is loaded. Loaded: ${all.map((d) => d.id).join(", ")}.`, isError: true };
        return { text: JSON.stringify(one, null, 1) };
      },
    });
  },
};

export default tool;
