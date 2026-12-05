/**
 * Plain words on the page (guide/ui.md rule 9): no internal term in what a
 * view says, and each plugin's line in Plugins one short sentence.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { prose } from "./words-on-page.ts";

/** The terms of the system's insides, which mean nothing to a person using it. */
export const INTERNAL = /\b(journal|change ?sets?|fibers?|slots?|entry|entries|runtime|editions?|sealed|at rest|scrypt|dpapi|mcp|hooks?)\b/i;

/**
 * Where a term stays, because the person must act on it there, with what
 * the line tells them to do. File and the start of the line.
 */
const MUST_ACT: [string, RegExp][] = [
  // A refusal for the plugin's author, shown on its failed card: it names the fix.
  ["plugins/renderer/index.ts", /may only declare slots named/],
];

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n).replace(/\\/g, "/");
    return statSync(p).isDirectory() ? files(p) : p.endsWith(".ts") ? [p] : [];
  });
}

/** Source files that draw on the page. */
const PAGE = files("plugins").filter((f) => {
  const src = readFileSync(f, "utf8");
  return /from "(preact|htm)"|sdk\/ui\.ts"|html`/.test(src);
});

test("plain words: the page side is found", () => {
  assert.ok(PAGE.length > 25, `only ${PAGE.length} files`);
  assert.ok(PAGE.includes("plugins/switch/view.ts"));
});

test("plain words: no view says an internal term", () => {
  const found: string[] = [];
  for (const f of PAGE) {
    for (const { line, text } of prose(readFileSync(f, "utf8"))) {
      if (!INTERNAL.test(text)) continue;
      if (MUST_ACT.some(([file, start]) => file === f && start.test(text))) continue;
      found.push(`${f}:${line}: ${text}`);
    }
  }
  assert.deepEqual(found, [], "say what it means for the person instead (guide/ui.md rule 9)");
});

test("plain words: each plugin's line is one short sentence with no internal term", () => {
  const long: string[] = [];
  for (const f of files("plugins")) {
    for (const m of readFileSync(f, "utf8").matchAll(/^ {2}about: "((?:[^"\\]|\\.)*)",$/gm)) {
      const about = m[1]!;
      if (about.length > 90 || /[.:;] [A-Z]/.test(about) || INTERNAL.test(about)) long.push(`${f}: ${about}`);
    }
  }
  assert.deepEqual(long, []);
});
