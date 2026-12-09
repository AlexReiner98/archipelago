/**
 * `plugins test` and `plugins check` (sdk/README.md) when they fail before
 * any check of the types, run as a person runs them.
 */
import assert from "node:assert/strict";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { newFolder } from "../sdk/folder.ts";
import { core, run, tmp } from "./sdk-run.ts";

test("a plugin's test that fails fails the command", async () => {
  const dir = newFolder(join(tmp, "broken"), core).dir;
  writeFileSync(join(dir, "test", "bad.test.ts"), `throw new Error("no good");\n`);
  const tested = await run("plugins", "test", dir);
  assert.equal(tested.code, 1, tested.out);
});

test("a folder plugins new didn't make is left as it was by a check", async () => {
  const dir = newFolder(join(tmp, "other"), core).dir;
  rmSync(join(dir, ".archipelago"), { recursive: true });
  writeFileSync(join(dir, "tsconfig.json"), "{}");
  const said = await run("plugins", "check", dir);
  assert.equal(said.code, 1);
  assert.match(said.out, /the types aren't checked/);
  assert.ok(!existsSync(join(dir, ".archipelago")));
});
