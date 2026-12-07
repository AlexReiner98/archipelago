#!/usr/bin/env node
/**
 * `archipelago-sdk`: make, try, check and test a plugin for a firm's shared
 * map, with only Node: no clone of Archipelago. The package's bin (sdk/README.md,
 * "Without a clone"). Plain JavaScript: it runs from node_modules.
 *
 *   npx archipelago-sdk new <dir>         a plugin for a shared map, in a new folder
 *   npx archipelago-sdk try [dir] [--firm <address>] [--port n]
 *   npx archipelago-sdk check [dir]
 *   npx archipelago-sdk test [dir]
 *   npx archipelago-sdk where             the core this version runs on
 *
 * Each runs the core's own command (`plugins new|try|check|test`,
 * scripts/archipelago.ts) on the core this version keeps in
 * `~/.archipelago/core/<version>` (core.mjs), copied there on its first run.
 * A folder made by `new` runs this same version from its package.json
 * scripts: `npm run try`, `npm run check`, `npm test`.
 */
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { NODE_MIN, newEnough } from "../core/bin/node-min.mjs";
import { ensureCore, packageOf } from "./core.mjs";

const USAGE = "npx archipelago-sdk new <dir> | try [dir] [--firm <address>] [--port n] | check [dir] | test [dir] | where";

if (!newEnough(process.versions.node)) {
  console.log(`Archipelago needs Node ${NODE_MIN.join(".")} or later; this is ${process.versions.node}. Install a newer one from https://nodejs.org, then run it again.`);
  process.exit(1);
}

const { pkg, name, version } = packageOf(import.meta.url);
let [verb, ...rest] = process.argv.slice(2);
// `plugins try …` is the core's own spelling of `try …`: both work.
if (verb === "plugins") [verb, ...rest] = rest;
if (verb === "--version" || verb === "-v") {
  console.log(version);
  process.exit(0);
}
if (!["new", "try", "check", "test", "where"].includes(verb ?? "")) {
  console.log(USAGE);
  process.exit(verb ? 1 : 0);
}

let core;
try {
  core = ensureCore({ pkg, version, modules: process.env.ARCHIPELAGO_SDK_MODULES || undefined });
} catch (e) {
  console.error(`archipelago-sdk: ${e.message}`);
  process.exit(1);
}
if (verb === "where") {
  console.log(core);
  process.exit(0);
}

// The folder: the first word that isn't a flag or a flag's value, or this one.
const takesValue = new Set(["--firm", "--port", "--token-env"]);
let dir;
const flags = [];
for (let i = 0; i < rest.length; i++) {
  const a = rest[i];
  if (takesValue.has(a)) flags.push(a, rest[++i] ?? "");
  else if (a.startsWith("-") || dir !== undefined) flags.push(a);
  else dir = a;
}
if (verb === "new" && !dir) {
  console.log(`say where: npx ${name} new <dir>`);
  process.exit(1);
}
dir ??= ".";

// What a folder made here runs from its package.json: this version, the same core.
const extra = verb === "new" ? ["--shared", "--run", `npx -y ${name}@${version}`] : verb === "try" && !flags.includes("--shared") ? ["--shared"] : [];
const args = ["--disable-warning=ExperimentalWarning", join(core, "scripts", "archipelago.ts"), "plugins", verb, dir, ...extra, ...flags];
const r = spawnSync(process.execPath, args, { stdio: "inherit", cwd: process.cwd() });
process.exit(r.status ?? 1);
