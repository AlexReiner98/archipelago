/**
 * Where the SDK package keeps the core it runs on, and how it puts it
 * there. Plain JavaScript: it runs from node_modules, where Node strips no
 * types.
 *
 * The package carries the core's files in `core/` (scripts/sdk-package.ts).
 * Node won't run TypeScript under node_modules, so on its first run a
 * version copies them to `<home>/core/<version>` (home: ARCHIPELAGO_HOME,
 * or ~/.archipelago) and installs the core's packages there from its lock
 * file, with no install scripts (`npm ci --ignore-scripts`). `.ready` marks
 * a copy that finished. Every later run of that version uses it as it is.
 */
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** Files npm leaves out of a package, kept in it under another name and named back in the copy (`renamed.json`). */
export const RENAMED = { ".gitignore": "_gitignore", ".npmrc": "_npmrc", "package-lock.json": "_package-lock.json" };

/** The marker of a finished copy. */
export const READY = ".ready";

/** Archipelago's home on this computer: ARCHIPELAGO_HOME, or ~/.archipelago. */
export const homeOf = (env = process.env) => env.ARCHIPELAGO_HOME || join(homedir(), ".archipelago");

/** Where a version's core is kept. */
export const coreDir = (version, home = homeOf()) => join(home, "core", version);

/**
 * The core of `version`, copied from the package at `pkg` and installed,
 * unless that was done before. `modules`, for tests: a node_modules folder
 * linked in place of the install. Throws when the install fails, and leaves
 * no half-made copy.
 */
export function ensureCore({ pkg, version, home = homeOf(), modules, say = (line) => console.error(line) }) {
  const dir = coreDir(version, home);
  if (existsSync(join(dir, READY))) return dir;
  const part = `${dir}.part-${process.pid}`;
  rmSync(part, { recursive: true, force: true });
  say(`archipelago-sdk: copying the core ${version} to ${dir}, once`);
  cpSync(join(pkg, "core"), part, { recursive: true });
  const renamed = JSON.parse(readFileSync(join(part, "renamed.json"), "utf8"));
  for (const [kept, real] of renamed) renameSync(join(part, kept), join(part, real));
  rmSync(join(part, "renamed.json"));
  try {
    if (modules) symlinkSync(modules, join(part, "node_modules"), "junction");
    else {
      say("archipelago-sdk: installing its packages (no install scripts run)");
      // One command line, no arguments: Windows runs npm (npm.cmd) only through a shell.
      const npm = spawnSync("npm ci --ignore-scripts --no-audit --no-fund --loglevel=error", { cwd: part, stdio: ["ignore", "inherit", "inherit"], shell: true });
      if (npm.status !== 0) throw new Error(`npm ci in ${part} ended with ${npm.status ?? npm.error?.message}: is npm on the PATH, and the network there?`);
    }
    rmSync(dir, { recursive: true, force: true });
    renameSync(part, dir);
  } catch (e) {
    rmSync(part, { recursive: true, force: true });
    throw e;
  }
  writeFileSync(join(dir, READY), `${JSON.stringify({ version, at: new Date().toISOString() })}\n`);
  return dir;
}

/** The package's own folder and version, from a file in its `bin/`. */
export function packageOf(binUrl) {
  const pkg = join(dirname(fileURLToPath(binUrl)), "..");
  const { name, version } = JSON.parse(readFileSync(join(pkg, "package.json"), "utf8"));
  return { pkg, name, version };
}
