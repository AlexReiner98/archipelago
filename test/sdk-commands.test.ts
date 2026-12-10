/**
 * `plugins new`, `check` and `test` (sdk/README.md), run as a person runs
 * them: a plugin is made, checked and tested with no packages installed.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { run, tmp } from "./sdk-run.ts";

test("a new plugin passes its own check and tests, with no packages in its folder", async () => {
  const plants = join(tmp, "pot-plants");
  const made = await run("plugins", "new", plants);
  assert.equal(made.code, 0, made.out);
  const checked = await run("plugins", "check", plants);
  assert.equal(checked.code, 0, checked.out);
  assert.match(checked.out, /its imports and types are fine/);
  assert.doesNotMatch(checked.out, /a note/);
  const tested = await run("plugins", "test", plants);
  assert.equal(tested.code, 0, tested.out);
  assert.match(tested.out, /pass 4\b/);
  // An agent working in it is told to use the map's parts, and to read the UI guide, which the core holds.
  assert.match(readFileSync(join(plants, "CLAUDE.md"), "utf8"), /^@AGENTS\.md$/m);
  assert.match(readFileSync(join(plants, "AGENTS.md"), "utf8"), /sdk\/ui\.ts[\s\S]*`guide\/ui\.md`/);
  // And it has the UI skill where Claude Code finds it, with the license and notice it is derived under.
  const skill = join(plants, ".claude", "skills", "archipelago-ui");
  assert.match(readFileSync(join(skill, "SKILL.md"), "utf8"), /^name: archipelago-ui$/m);
  assert.match(readFileSync(join(skill, "LICENSE"), "utf8"), /Apache License/);
  assert.match(readFileSync(join(skill, "NOTICE.md"), "utf8"), /Paul Bakaus/);
  assert.ok(existsSync(join(skill, "reference", "operate.md")));
  assert.ok(!existsSync(join(plants, "node_modules")));
});

test("a new shared plugin passes its own check and tests too, and is the kind a team's map runs at a distance", async () => {
  const ferns = join(tmp, "fern-box");
  const made = await run("plugins", "new", ferns, "--shared");
  assert.equal(made.code, 0, made.out);
  assert.match(made.out, /next, in .*: npm run try, then npm run check and npm test/);
  assert.equal(JSON.parse(readFileSync(join(ferns, "package.json"), "utf8")).scripts.try, "archipelago plugins try . --shared");
  const manifest = JSON.parse(readFileSync(join(ferns, "archipelago.json"), "utf8"));
  assert.deepEqual([manifest.page, manifest.box?.[0]?.src], [undefined, "box/plants.html"]);
  const checked = await run("plugins", "check", ferns);
  assert.equal(checked.code, 0, checked.out);
  assert.doesNotMatch(checked.out, /a note/);
  const tested = await run("plugins", "test", ferns);
  assert.equal(tested.code, 0, tested.out);
  assert.match(tested.out, /pass 4\b/);
  assert.match(readFileSync(join(ferns, "AGENTS.md"), "utf8"), /\/@box\/ui\.js[\s\S]*`guide\/ui\.md`/);
  assert.ok(existsSync(join(ferns, "CLAUDE.md")));
  assert.ok(existsSync(join(ferns, ".claude", "skills", "archipelago-ui", "SKILL.md")));
});
