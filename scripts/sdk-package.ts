/**
 * Builds the SDK package (sdk/package, sdk/README.md "Without a clone"):
 * what a firm's member runs with `npx archipelago-sdk`, with only Node.
 *
 *   node scripts/sdk-package.ts <out> --version <semver> [--pack]
 *
 * `<out>` must be new or empty. It gets `package.json`, `README.md`,
 * `LICENSE`, the bin (`bin/archipelago-sdk.mjs`, `bin/core.mjs`) and the
 * core in `core/`: the files Git tracks in `CORE`, nothing else, so no
 * test, guide (but the UI guide, which a plugin folder points its agent
 * to), map data or anything ignored goes in. Files npm leaves out
 * of a package are kept under other names (sdk/package/core.mjs
 * `RENAMED`), listed in `core/renamed.json`. `--pack` then runs `npm pack`
 * there. Publishing is a separate step, and the owner's.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { RENAMED } from "../sdk/package/core.mjs";

/** The package's name on npm. Not settled: the owner names it and who publishes it (plan item 6.2). */
export const PACKAGE_NAME = "archipelago-sdk";

/** What the core needs to run `plugins new|try|check|test`: these folders and files, as Git tracks them. */
export const CORE = ["app", "bin", "guide/ui.md", "plugins", "relay", "runtime", "scripts", "sdk", "spec", ".npmrc", "LICENSE", "package.json", "package-lock.json", "tsconfig.json"];

const SEMVER = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** The core's files, as Git tracks them, relative to `repo`. */
export function coreFiles(repo = root): string[] {
  const out = execFileSync("git", ["ls-files", "-z", "--", ...CORE], { cwd: repo, encoding: "utf8" });
  return out
    .split("\0")
    .filter(Boolean)
    .filter((f) => existsSync(join(repo, f)))
    .sort();
}

/** Builds the package in `out` from the checkout at `repo`. Returns its files, relative to `out`. Throws when `out` has anything in it. */
/** Where the package is built and published from (sdk-publish.yml). */
export const REPOSITORY = "https://github.com/AlexReiner98/archipelago";

export function buildPackage(out: string, version: string, repo = root): string[] {
  if (!SEMVER.test(version)) throw new Error(`"${version}" isn't a version: 1.2.3, or 1.2.3-tag`);
  if (existsSync(out) && readdirSync(out).length) throw new Error(`${out} has something in it: give a new or empty folder`);
  const written: string[] = [];
  const put = (to: string, from?: string, text?: string) => {
    const at = join(out, to);
    mkdirSync(dirname(at), { recursive: true });
    if (from !== undefined) copyFileSync(from, at);
    else writeFileSync(at, text!);
    written.push(to);
  };

  const renamed: [string, string][] = [];
  for (const file of coreFiles(repo)) {
    const kept = RENAMED[basename(file)];
    const to = kept ? join(dirname(file), kept).replaceAll("\\", "/") : file;
    if (kept) renamed.push([to, file]);
    put(`core/${to}`, join(repo, file));
  }
  put("core/renamed.json", undefined, `${JSON.stringify(renamed, null, 1)}\n`);

  put("bin/archipelago-sdk.mjs", join(repo, "sdk", "package", "bin.mjs"));
  put("bin/core.mjs", join(repo, "sdk", "package", "core.mjs"));
  put("README.md", join(repo, "sdk", "package", "README.md"));
  put("LICENSE", join(repo, "LICENSE"));
  const core = JSON.parse(readFileSync(join(repo, "package.json"), "utf8")) as { engines?: unknown; license?: string };
  const manifest = {
    name: PACKAGE_NAME,
    version,
    description: "Connect your AI tools to an Archipelago map, and make, try, check and test a plugin for a map a team shares, with only Node.",
    type: "module",
    license: core.license ?? "MIT",
    // npm checks a publish's provenance against this: it must be the repository the publish workflow runs in.
    repository: { type: "git", url: REPOSITORY },
    engines: core.engines,
    bin: { [PACKAGE_NAME]: "bin/archipelago-sdk.mjs" },
    files: ["bin", "core", "README.md", "LICENSE"],
  };
  put("package.json", undefined, `${JSON.stringify(manifest, null, 2)}\n`);
  return written.sort();
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { version: { type: "string" }, pack: { type: "boolean", default: false } } });
  const out = positionals[0];
  if (!out || !values.version) {
    console.log("node scripts/sdk-package.ts <out> --version <semver> [--pack]");
    process.exit(2);
  }
  try {
    const files = buildPackage(resolve(out), values.version);
    console.log(`${PACKAGE_NAME} ${values.version}: ${files.length} files in ${resolve(out)}`);
    if (values.pack) {
      const r = spawnSync("npm", ["pack", "--loglevel=error"], { cwd: resolve(out), stdio: "inherit", shell: process.platform === "win32" });
      process.exit(r.status ?? 1);
    }
  } catch (e) {
    console.log(`refused: ${(e as Error).message}`);
    process.exit(1);
  }
}
