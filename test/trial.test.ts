import assert from "node:assert/strict";
import { test } from "node:test";
import { claudeArgs, readTranscript, MEMORY, PROMPT, systemOf } from "../scripts/trial.ts";

test("the two arms differ by one paragraph", () => {
  assert.equal(systemOf("a"), PROMPT);
  assert.equal(systemOf("b"), `${PROMPT}\n\n${MEMORY}`);
  assert.ok(PROMPT.split(/\s+/).length < 60, "a short prompt");
});

test("quiet: the answer without what the map's nodes said", async () => {
  const { render } = await import("../scripts/ask.ts");
  const text = `${JSON.stringify({ items: [] })}\n\n[A node] Claim your files first.`;
  assert.equal(render("q", text), "Nothing found.\n\n[A node] Claim your files first.");
  assert.equal(render("q", text, true), "Nothing found.", "arm b pulls; nothing is pushed");
});

test("Claude Code runs headless with Bash only and nothing of the person's", () => {
  const args = claudeArgs({ model: "opus", session: "s1", budget: 2, system: "x" });
  const after = (flag: string) => args[args.indexOf(flag) + 1];
  assert.equal(after("--tools"), "Bash");
  assert.equal(after("--allowedTools"), "Bash");
  assert.equal(after("--setting-sources"), "local", "no user or project hooks");
  assert.ok(args.includes("--strict-mcp-config") && !args.includes("--mcp-config"), "no MCP server");
  assert.ok(args.includes("--disable-slash-commands"), "no skills");
  assert.ok(!args.includes("--bare"), "bare would need an API key: the subscription runs it");
  assert.equal(after("--session-id"), "s1");
});

test("a run is read from its transcript: each call once, and the whole session's cost", () => {
  let n = 0;
  const line = (msg: string, command: string) => JSON.stringify({ type: "assistant", message: { id: msg, content: [{ type: "tool_use", id: `t${n++}`, name: "Bash", input: { command } }] } });
  const jsonl = [
    line("m1", "ls"),
    line("m1", "archipelago q tests"),
    line("m2", 'cd x && archipelago tell "y"'),
    line("m3", "echo archipelagos"),
    "{cut",
    JSON.stringify({ type: "assistant", message: { id: "m3", content: [{ type: "text" }] } }),
    JSON.stringify({ type: "cost-state", totalCostUSD: 0.1, totalDuration: 9000, modelUsage: { a: { inputTokens: 1, outputTokens: 2, cacheReadInputTokens: 3, cacheCreationInputTokens: 4 } } }),
    JSON.stringify({ type: "cost-state", totalCostUSD: 0.25, totalDuration: 12000, modelUsage: { a: { inputTokens: 10, outputTokens: 20, cacheReadInputTokens: 30, cacheCreationInputTokens: 40 } } }),
  ].join("\n");
  assert.deepEqual(readTranscript(jsonl), { bash: 4, map_calls: 2, turns: 3, cost_usd: 0.25, duration_ms: 12000, tokens: { input: 10, output: 20, cache_read: 30, cache_write: 40 } }, "the last cost-state is the whole session");
});
