/**
 * The AI tools on this computer, and the one entry each gets: the relay as an
 * MCP server named `archipelago`, at user level, so every folder has it and
 * no repository is written to (issue #129).
 *
 * | Tool | Found by | Where the entry goes |
 * |---|---|---|
 * | Claude Code (terminal and desktop app) | `claude` on the PATH, or `~/.claude.json` | `claude mcp add --scope user` |
 * | Codex | `~/.codex` | `~/.codex/config.toml`, a `[mcp_servers.archipelago]` table between two marked lines |
 * | Cursor | `~/.cursor` | `~/.cursor/mcp.json`, `mcpServers.archipelago` |
 * | Gemini CLI | `~/.gemini` | `~/.gemini/settings.json`, `mcpServers.archipelago` |
 *
 * What was written is kept in `<home>/installed.json`, so `disconnect` takes
 * out exactly that. An `archipelago` entry that isn't ours is left alone, and
 * said.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { homeOf } from "../plugins/claude-code/registry.ts";

export const NAME = "archipelago";
export const BEGIN = "# archipelago: added by archipelago connect (archipelago disconnect takes it out)";
export const END = "# archipelago: end";

/** How the relay is run: this Node, the relay's file. */
export interface Command {
  command: string;
  args: string[];
}

export type ToolId = "claude-code" | "codex" | "cursor" | "gemini";

export interface Outcome {
  tool: ToolId;
  label: string;
  /** added: written now; kept: ours already, the same; skipped: not ours, left; absent: the tool isn't here; failed. */
  state: "added" | "kept" | "skipped" | "absent" | "failed" | "removed";
  where?: string;
  why?: string;
}

export interface Env {
  user: string;
  home: string;
  /** Runs `claude` with these arguments: its status and output. */
  claude(args: string[]): { status: number | null; out: string } | undefined;
}

export const defaultEnv = (): Env => ({
  user: homedir(),
  home: homeOf(),
  claude(args) {
    // `claude` is a .cmd on Windows: through the shell, each argument quoted.
    const q = (a: string) => (process.platform === "win32" ? `"${a.replace(/"/g, '\\"')}"` : `'${a.replace(/'/g, "'\\''")}'`);
    const r = spawnSync(["claude", ...args.map(q)].join(" "), { shell: true, encoding: "utf8", windowsHide: true, timeout: 60_000 });
    if (r.error || (r.status !== 0 && /not (found|recognized)/i.test(`${r.stderr}`))) return undefined;
    return { status: r.status, out: `${r.stdout}${r.stderr}` };
  },
});

interface Ledger {
  tools: Partial<Record<ToolId, { where: string; at: string }>>;
}
const ledgerFile = (home: string) => join(home, "installed.json");
export function ledger(home: string): Ledger {
  try {
    const j = JSON.parse(readFileSync(ledgerFile(home), "utf8")) as Ledger;
    return { tools: j.tools ?? {} };
  } catch {
    return { tools: {} };
  }
}
function saveLedger(home: string, l: Ledger): void {
  mkdirSync(home, { recursive: true });
  writeFileSync(`${ledgerFile(home)}.tmp`, `${JSON.stringify(l, null, 2)}\n`);
  renameSync(`${ledgerFile(home)}.tmp`, ledgerFile(home));
}

const same = (a: unknown, b: Command) => !!a && typeof a === "object" && (a as Command).command === b.command && JSON.stringify((a as Command).args) === JSON.stringify(b.args);

function readJson(file: string): Record<string, any> | undefined {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as Record<string, any>;
  } catch {
    return undefined;
  }
}
function writeJson(file: string, j: object): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(`${file}.tmp`, `${JSON.stringify(j, null, 2)}\n`);
  renameSync(`${file}.tmp`, file);
}

/** A JSON settings file with `mcpServers` (Cursor, Gemini CLI). */
function jsonTool(tool: ToolId, label: string, folder: string, file: string) {
  return {
    add(cmd: Command, ours: boolean): Outcome {
      if (!existsSync(folder)) return { tool, label, state: "absent" };
      const j = existsSync(file) ? readJson(file) : {};
      if (!j) return { tool, label, state: "failed", where: file, why: "its file isn't JSON that can be read" };
      const servers = (j.mcpServers ??= {});
      if (servers[NAME] && !ours && !same(servers[NAME], cmd)) return { tool, label, state: "skipped", where: file, why: `it has an "${NAME}" server of its own` };
      if (same(servers[NAME], cmd)) return { tool, label, state: "kept", where: file };
      servers[NAME] = { command: cmd.command, args: cmd.args };
      writeJson(file, j);
      return { tool, label, state: "added", where: file };
    },
    remove(): Outcome {
      const j = readJson(file);
      if (!j?.mcpServers?.[NAME]) return { tool, label, state: "absent", where: file };
      delete j.mcpServers[NAME];
      writeJson(file, j);
      return { tool, label, state: "removed", where: file };
    },
  };
}

/** TOML: a basic string, as JSON writes one (the escapes agree for what a path holds). */
const tomlString = (s: string) => JSON.stringify(s);
const codexBlock = (cmd: Command) => [BEGIN, `[mcp_servers.${NAME}]`, `command = ${tomlString(cmd.command)}`, `args = [${cmd.args.map(tomlString).join(", ")}]`, END].join("\n");
const ourBlock = new RegExp(`\\n?${BEGIN.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[\\s\\S]*?${END}\\n?`);

function codex(user: string) {
  const folder = join(user, ".codex");
  const file = join(folder, "config.toml");
  const tool: ToolId = "codex";
  const label = "Codex";
  return {
    add(cmd: Command): Outcome {
      if (!existsSync(folder)) return { tool, label, state: "absent" };
      const text = existsSync(file) ? readFileSync(file, "utf8") : "";
      const block = codexBlock(cmd);
      if (text.includes(block)) return { tool, label, state: "kept", where: file };
      const without = text.replace(ourBlock, "\n");
      if (new RegExp(`^\\s*\\[mcp_servers\\.${NAME}\\]`, "m").test(without)) return { tool, label, state: "skipped", where: file, why: `it has an "${NAME}" server of its own` };
      writeFileSync(`${file}.tmp`, `${without.replace(/\s*$/, "")}${without.trim() ? "\n\n" : ""}${block}\n`);
      renameSync(`${file}.tmp`, file);
      return { tool, label, state: "added", where: file };
    },
    remove(): Outcome {
      const text = existsSync(file) ? readFileSync(file, "utf8") : "";
      if (!ourBlock.test(text)) return { tool, label, state: "absent", where: file };
      writeFileSync(`${file}.tmp`, `${text.replace(ourBlock, "\n").replace(/\n{3,}/g, "\n\n").replace(/\s*$/, "")}\n`);
      renameSync(`${file}.tmp`, file);
      return { tool, label, state: "removed", where: file };
    },
  };
}

function claudeCode(env: Env) {
  const tool: ToolId = "claude-code";
  const label = "Claude Code";
  const where = "user settings (claude mcp, --scope user)";
  return {
    add(cmd: Command, ours: boolean): Outcome {
      const got = env.claude(["mcp", "get", NAME]);
      if (!got) return { tool, label, state: existsSync(join(env.user, ".claude.json")) ? "failed" : "absent", ...(existsSync(join(env.user, ".claude.json")) ? { why: "the claude command isn't on the PATH" } : {}) };
      if (got.status === 0) {
        const mine = got.out.includes(cmd.args.at(-1)!.replace(/\\/g, "/")) || got.out.includes(cmd.args.at(-1)!);
        if (mine) return { tool, label, state: "kept", where };
        if (!ours) return { tool, label, state: "skipped", where, why: `it has an "${NAME}" server of its own` };
        env.claude(["mcp", "remove", NAME, "-s", "user"]);
      }
      const r = env.claude(["mcp", "add", "--scope", "user", NAME, "--", cmd.command, ...cmd.args]);
      return r?.status === 0 ? { tool, label, state: "added", where } : { tool, label, state: "failed", where, why: (r?.out ?? "").trim().split("\n")[0] ?? "" };
    },
    remove(): Outcome {
      const r = env.claude(["mcp", "remove", NAME, "-s", "user"]);
      return r?.status === 0 ? { tool, label, state: "removed", where } : { tool, label, state: "absent", where };
    },
  };
}

function toolsOf(env: Env) {
  return {
    "claude-code": claudeCode(env),
    codex: codex(env.user),
    cursor: jsonTool("cursor", "Cursor", join(env.user, ".cursor"), join(env.user, ".cursor", "mcp.json")),
    gemini: jsonTool("gemini", "Gemini CLI", join(env.user, ".gemini"), join(env.user, ".gemini", "settings.json")),
  } as const;
}

/** Gives every AI tool found the relay, once; what each did. */
export function install(cmd: Command, env: Env = defaultEnv()): Outcome[] {
  const l = ledger(env.home);
  const out: Outcome[] = [];
  for (const [id, t] of Object.entries(toolsOf(env)) as [ToolId, ReturnType<typeof toolsOf>[ToolId]][]) {
    const o = t.add(cmd, !!l.tools[id]);
    if ((o.state === "added" || o.state === "kept") && o.where) l.tools[id] = { where: o.where, at: l.tools[id]?.at ?? new Date().toISOString() };
    out.push(o);
  }
  saveLedger(env.home, l);
  return out;
}

/** Takes out what `install` wrote, and only that. */
export function uninstall(env: Env = defaultEnv()): Outcome[] {
  const l = ledger(env.home);
  const t = toolsOf(env);
  const out: Outcome[] = [];
  for (const id of Object.keys(l.tools) as ToolId[]) {
    out.push(t[id].remove());
    delete l.tools[id];
  }
  saveLedger(env.home, l);
  return out;
}
