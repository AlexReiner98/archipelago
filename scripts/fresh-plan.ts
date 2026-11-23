/**
 * The pure parts of scripts/fresh.ts: where things go, what Claude Code is
 * started with, and the hook events that stand in for skipped sessions.
 * Tested in test/fresh.test.ts.
 */
import { join } from "node:path";
import { setup } from "../packs/connect/setup.ts";

/** Claude Code's folder under ~/.claude/projects for a working folder: every character not a letter or digit becomes `-`. */
export const projectDirName = (cwd: string) => cwd.replace(/[^a-zA-Z0-9]/g, "-");

export interface Where {
  /** The fresh folder: data, the sample repo, Claude Code's settings. */
  base: string;
  /** The page's port (local), or the gateway's (hosted). */
  port: number;
  hosted: boolean;
}

/** The adapter's addresses: one above the page locally; the gateway's own paths when hosted. */
export function urls(w: Where) {
  const origin = `http://127.0.0.1:${w.port}`;
  return w.hosted
    ? { page: `${origin}/app/`, hook: `${origin}/hook`, mcp: `${origin}/mcp` }
    : { page: `${origin}/app/`, hook: `http://127.0.0.1:${w.port + 1}/hook`, mcp: `http://127.0.0.1:${w.port + 1}/mcp` };
}

export const paths = (base: string) => ({
  data: join(base, "data"),
  hosted: join(base, "hosted"),
  repo: join(base, "repo"),
  settings: join(base, "claude", "settings.json"),
  mcp: join(base, "claude", "mcp.json"),
  state: join(base, "state.json"),
});

/** The settings file (hooks, the token in env) and the MCP config for a fresh map, as connect makes them. */
export function claudeConfig(w: Where, hookScript: string, token?: string) {
  const u = urls(w);
  const made = setup({ hook: u.hook, mcp: u.mcp, command: `node "${hookScript.replaceAll("\\", "/")}" ${u.hook}`, token: false });
  const settings = { ...(token ? { env: { ARCHIPELAGO_TOKEN: token } } : {}), ...(JSON.parse(made.hooks) as object) };
  const mcp = { mcpServers: { archipelago: { type: "http", url: u.mcp, ...(token ? { headers: { Authorization: `Bearer ${token}` } } : {}) } } };
  return { settings, mcp };
}

/**
 * Claude Code's arguments: only this map's hooks and MCP server, none of the
 * person's own (user settings and user MCP servers left out), so the session
 * meets the map as a stranger's would.
 */
export function claudeArgs(p: { settings: string; mcp: string }, opts: { model?: string; extra?: string[] } = {}): string[] {
  return ["--setting-sources", "project,local", "--settings", p.settings, "--mcp-config", p.mcp, "--strict-mcp-config", ...(opts.model ? ["--model", opts.model] : []), ...(opts.extra ?? [])];
}

/**
 * The hook events of the sessions before step `step`, each a session that
 * began, had one prompt (where the first moments speak) and ended, so the
 * next real session is at that step. No reply_end: nothing is judged.
 */
export function skipped(step: number, cwd: string, stamp: string): Record<string, string>[] {
  const out: Record<string, string>[] = [];
  for (let n = 1; n < step; n++) {
    const session_id = `fresh-skip-${stamp}-${n}`;
    out.push(
      { hook_event_name: "SessionStart", session_id, cwd, source: "startup" },
      { hook_event_name: "UserPromptSubmit", session_id, cwd, prompt: `(session ${n}, skipped by npm run fresh -- --step ${step})` },
      { hook_event_name: "SessionEnd", session_id, cwd, reason: "other" },
    );
  }
  return out;
}

/**
 * A new person's machine, inside the fresh folder: their home (`~`, where
 * the Connect card's commands write `.claude/settings.json`,
 * `.archipelago/hook.ts`) and Claude Code's config dir in it. Git keeps the
 * person's own identity, so commits still work.
 */
export function sandboxEnv(home: string, env: Record<string, string | undefined>, realGitConfig: string): Record<string, string | undefined> {
  return { ...env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: join(home, ".claude"), GIT_CONFIG_GLOBAL: realGitConfig, ARCHIPELAGO_FRESH: "1" };
}

/**
 * What a reset keeps of the sandbox's `.claude.json`: the login and the
 * finished onboarding, so `/login` is once. Its MCP servers and its folders
 * (trust, history) go, as a new person has none of ours.
 */
export function resetClaudeJson(json: Record<string, unknown>): Record<string, unknown> {
  const { mcpServers: _m, projects: _p, ...kept } = json;
  return kept;
}

/** Of the sandbox's `.claude` folder, only these survive a reset. */
export const SANDBOX_KEEP = [".credentials.json", ".claude.json"];

/** The sample repository: a small Python shop with one test. */
export const SAMPLE: Record<string, string> = {
  "README.md": "# Shop\n\nA tiny shop: products, prices and a cart total.\n",
  "app.py": '"""A tiny shop: products and a cart."""\n\nPRODUCTS = {"apple": 0.5, "pear": 0.75}\n\n\ndef total(cart: dict[str, int]) -> float:\n    return sum(PRODUCTS[name] * n for name, n in cart.items())\n',
  "test_app.py": 'from app import total\n\n\ndef test_total():\n    assert total({"apple": 2, "pear": 1}) == 1.75\n',
};
