import assert from "node:assert/strict";
import { test } from "node:test";
import { claudeArgs, claudeConfig, paths, projectDirName, resetClaudeJson, SANDBOX_KEEP, sandboxEnv, skipped, urls } from "../scripts/fresh-plan.ts";

test("Claude Code's project folder for a path: every character not a letter or digit is a dash", () => {
  assert.equal(projectDirName("C:\\Users\\me\\AppData\\Local\\Temp\\archipelago-fresh\\repo"),"C--Users-me-AppData-Local-Temp-archipelago-fresh-repo");
  assert.equal(projectDirName("/tmp/archipelago-fresh/repo"), "-tmp-archipelago-fresh-repo");
});

test("local: the adapter is one above the page; hosted: the gateway's own paths", () => {
  assert.deepEqual(urls({ base: "b", port: 5390, hosted: false }), { page: "http://127.0.0.1:5390/app/", hook: "http://127.0.0.1:5391/hook", mcp: "http://127.0.0.1:5391/mcp" });
  assert.deepEqual(urls({ base: "b", port: 5790, hosted: true }), { page: "http://127.0.0.1:5790/app/", hook: "http://127.0.0.1:5790/hook", mcp: "http://127.0.0.1:5790/mcp" });
});

test("Claude Code gets only this map: its hooks and MCP server, the person's own left out", () => {
  const w = { base: "b", port: 5390, hosted: false };
  const { settings, mcp } = claudeConfig(w, "C:\\x\\hook.ts");
  const hooks = (settings as { hooks: Record<string, { hooks: { command: string }[] }[]> }).hooks;
  assert.ok(hooks.SessionStart && hooks.UserPromptSubmit && hooks.PreToolUse);
  assert.equal(hooks.SessionStart![0]!.hooks[0]!.command, 'node "C:/x/hook.ts" http://127.0.0.1:5391/hook');
  assert.ok(!("env" in settings), "no token, no env");
  assert.deepEqual(mcp, { mcpServers: { archipelago: { type: "http", url: "http://127.0.0.1:5391/mcp" } } });
  const withToken = claudeConfig({ ...w, hosted: true }, "h.ts", "t0k");
  assert.deepEqual((withToken.settings as { env: unknown }).env, { ARCHIPELAGO_TOKEN: "t0k" });
  assert.equal(withToken.mcp.mcpServers.archipelago.headers?.Authorization, "Bearer t0k");
  const args = claudeArgs(paths("B"), { model: "sonnet", extra: ["--verbose"] });
  assert.deepEqual(args.slice(0, 2), ["--setting-sources", "project,local"]);
  assert.ok(args.includes("--strict-mcp-config"));
  assert.deepEqual(args.slice(-3), ["--model", "sonnet", "--verbose"]);
});

test("the new person's shell: its own home and Claude Code config, the person's git identity, everything else as it was", () => {
  const env = sandboxEnv("T:/fresh-home", { PATH: "p", HOME: "real", USERPROFILE: "real" }, "R:/.gitconfig");
  assert.deepEqual([env.HOME, env.USERPROFILE, env.CLAUDE_CONFIG_DIR?.replaceAll("\\", "/"), env.GIT_CONFIG_GLOBAL, env.PATH], ["T:/fresh-home", "T:/fresh-home", "T:/fresh-home/.claude", "R:/.gitconfig", "p"]);
});

test("a reset keeps the sandbox's login and drops its MCP servers and folders", () => {
  const kept = resetClaudeJson({ oauthAccount: { a: 1 }, hasCompletedOnboarding: true, mcpServers: { archipelago: {} }, projects: { "C:/x": {} } });
  assert.deepEqual(kept, { oauthAccount: { a: 1 }, hasCompletedOnboarding: true });
  assert.ok(SANDBOX_KEEP.includes(".credentials.json"));
});

test("--step stands in for the sessions before it: each begins, has one prompt, ends; nothing for step 1", () => {
  assert.deepEqual(skipped(1, "C:/r", "s"), []);
  const events = skipped(3, "C:/r", "s");
  assert.deepEqual(events.map((e) => `${e.session_id} ${e.hook_event_name}`), [
    "fresh-skip-s-1 SessionStart", "fresh-skip-s-1 UserPromptSubmit", "fresh-skip-s-1 SessionEnd",
    "fresh-skip-s-2 SessionStart", "fresh-skip-s-2 UserPromptSubmit", "fresh-skip-s-2 SessionEnd",
  ]);
  assert.ok(events.every((e) => e.cwd === "C:/r"));
});
