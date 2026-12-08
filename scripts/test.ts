/**
 * `npm test`: the test files, as many at once as the machine has cores, and
 * never fewer than 4. Node's own default is one fewer than the cores, so a
 * 2-core runner would run the files one after another, though most of a
 * file's time is spent waiting on processes and ports, not on a core.
 *
 *   npm test                          every file in test/
 *   npm test -- --changed=origin/main the files a change since that ref reaches; all when unsure
 *   npm test -- --shard=2/3           the second of three sets, balanced by test/times.json
 *   npm test -- --list ...            which files it would run, and why, without running them
 *   npm test -- --map                 measure test/covers.json and test/times.json again
 *   npm test -- --test-only ...       anything else goes to node --test
 *
 * What a test file reaches (test/covers.json): the repository's files its
 * process and every process it started ran, from V8's coverage, measured
 * with each file alone. A changed file picks the test files that reached it,
 * and a changed test file picks itself. A doc or a workflow, which no
 * process runs, picks the files that read the tree (readdir, git ls-files)
 * or name it. Anything else nobody reached, the packages, this runner or the
 * TypeScript settings, and the run is every file: the workflow runs them all
 * on main.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const rel = (p: string) => relative(root, p).split(sep).join("/");
const COVERS = join(root, "test", "covers.json");
const TIMES = join(root, "test", "times.json");
/** A change to one of these can break any test: every file runs. */
const EVERY = ["package.json", "package-lock.json", ".npmrc", "tsconfig.json", "scripts/test.ts"];
/** Read by tests, never run: what reads the tree, or names it, covers them. */
const READ_ONLY = /\.md$|^\.github\/|^LICENSE$/;
const AT = Math.max(4, availableParallelism());

const json = <T>(f: string, empty: T): T => (existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : empty);
const tests = readdirSync(join(root, "test")).filter((f) => f.endsWith(".test.ts")).map((f) => `test/${f}`).sort();

function node(files: string[], flags: string[], env = process.env): number {
  const args = ["--test", `--test-concurrency=${AT}`, "--test-timeout=150000", ...flags, ...files];
  return spawnSync(process.execPath, args, { cwd: root, stdio: "inherit", env }).status ?? 1;
}

/** The changed files since `ref` (its merge base with HEAD), with the uncommitted and the untracked; undefined if Git can't say. */
function changed(ref: string): string[] | undefined {
  const git = (...a: string[]) => spawnSync("git", a, { cwd: root, encoding: "utf8" });
  const base = git("merge-base", ref, "HEAD");
  if (base.status !== 0) return undefined;
  const diff = git("diff", "--name-only", base.stdout.trim());
  const untracked = git("ls-files", "--others", "--exclude-standard");
  if (diff.status !== 0 || untracked.status !== 0) return undefined;
  return [...new Set([...diff.stdout.split("\n"), ...untracked.stdout.split("\n")].filter(Boolean))];
}

/** The test files `files` reach, each with why; undefined for every file, with why. */
function pick(files: string[]): { chosen: Map<string, string> } | { all: string } {
  const covers = json<Record<string, string[]>>(COVERS, {});
  const source = new Map(tests.map((t) => [t, readFileSync(join(root, t), "utf8")]));
  const chosen = new Map<string, string>();
  const unmeasured = tests.filter((t) => !covers[t]);
  for (const t of unmeasured) chosen.set(t, "never measured (npm test -- --map)");
  for (const f of files) {
    if (EVERY.includes(f)) return { all: `${f} changed` };
    if (tests.includes(f)) chosen.set(f, "changed");
    if (!existsSync(join(root, f)) && !tests.some((t) => covers[t]?.includes(f))) continue; // gone, and nothing ran it
    const ran = tests.filter((t) => covers[t]?.includes(f));
    for (const t of ran) if (!chosen.has(t)) chosen.set(t, `runs ${f}`);
    if (ran.length || tests.includes(f)) continue;
    if (!READ_ONLY.test(f)) return { all: `no test is known to reach ${f}` };
    // Its name ("README.md", "/README.md"), or a folder of it at the start of a path ("spec", "spec/"), never "../spec/".
    const esc = (n: string) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const names = [new RegExp(`["'\`/]${esc(basename(f))}["'\`]`), ...f.split("/").slice(0, -1).map((d) => new RegExp(`["'\`]${esc(d)}["'\`/]`))];
    for (const [t, src] of source) {
      if (chosen.has(t)) continue;
      if (/readdir|ls-files/.test(src)) chosen.set(t, `reads the tree (${f})`);
      else if (names.some((n) => n.test(src))) chosen.set(t, `names ${f}`);
    }
  }
  return { chosen };
}

/** The i-th of n sets of `files`: slowest first, each to the set with the least time so far, so the n end together. */
function shard(files: string[], spec: string): string[] {
  const [, i, n] = (/^(\d+)\/(\d+)$/.exec(spec) ?? []).map(Number);
  if (!(n! >= 1 && i! >= 1 && i! <= n!)) throw new Error(`--shard=${spec}: give <i>/<n>, 1 <= i <= n`);
  const times = json<Record<string, number>>(TIMES, {});
  const known = Object.values(times).sort((a, b) => a - b);
  const weight = (t: string) => times[t] ?? known[Math.floor(known.length / 2)] ?? 1;
  const load = Array.from({ length: n! }, () => 0);
  const mine: string[] = [];
  for (const t of [...files].sort((a, b) => weight(b) - weight(a) || a.localeCompare(b))) {
    const to = load.indexOf(Math.min(...load));
    load[to]! += weight(t);
    if (to === i! - 1) mine.push(t);
  }
  return mine.sort();
}

/** test/covers.json and times.json measured again: each file alone, AT/2 at once, with its processes' coverage. */
async function map(files: string[]): Promise<void> {
  const covers = json<Record<string, string[]>>(COVERS, {});
  const times = json<Record<string, number>>(TIMES, {});
  const queue = [...files];
  const { spawn } = await import("node:child_process");
  const one = (t: string) =>
    new Promise<void>((done) => {
      const dir = mkdtempSync(join(tmpdir(), "test-cover-"));
      const began = performance.now();
      const p = spawn(process.execPath, ["--test", "--test-timeout=150000", t], { cwd: root, stdio: "ignore", env: { ...process.env, NODE_V8_COVERAGE: dir } });
      p.on("close", (code) => {
        const ran = new Set<string>();
        for (const f of readdirSync(dir).filter((n) => n.endsWith(".json"))) {
          try {
            for (const s of (JSON.parse(readFileSync(join(dir, f), "utf8")) as { result: { url: string }[] }).result) {
              if (!s.url.startsWith("file:")) continue;
              const r = rel(fileURLToPath(s.url));
              if (!r.startsWith("..") && !/^(node_modules|\.data|\.claude)\//.test(r) && r !== t) ran.add(r);
            }
          } catch {
            // A process cut off as it wrote.
          }
        }
        rmSync(dir, { recursive: true, force: true });
        covers[t] = [...ran].sort();
        times[t] = Math.round((performance.now() - began) / 100) / 10;
        console.log(`${t}: ${times[t]} s, ${ran.size} files${code === 0 ? "" : " (it failed: measured all the same)"}`);
        done();
      });
    });
  await Promise.all(Array.from({ length: Math.max(2, Math.floor(AT / 2)) }, async () => { for (let t = queue.shift(); t; t = queue.shift()) await one(t); }));
  const keep = <T>(o: Record<string, T>) => Object.fromEntries(Object.entries(o).filter(([t]) => tests.includes(t)).sort());
  writeFileSync(COVERS, JSON.stringify(keep(covers), null, 1) + "\n");
  writeFileSync(TIMES, JSON.stringify(keep(times), null, 1) + "\n");
  console.log(`wrote ${rel(COVERS)} and ${rel(TIMES)}`);
}

const args = process.argv.slice(2);
const own = (a: string) => a === "--list" || a === "--map" || a.startsWith("--changed=") || a.startsWith("--shard=");
const flag = (name: string) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const named = args.filter((a) => a.endsWith(".test.ts"));
const rest = args.filter((a) => !own(a) && !named.includes(a));

if (args.includes("--map")) {
  await map(named.length ? named.map((f) => rel(resolve(root, f))) : tests);
  process.exit(0);
}

let chosen = new Map((named.length ? named.map((f) => rel(resolve(root, f))) : tests).map((t) => [t, "all"]));
const since = flag("changed");
if (since && !named.length) {
  const files = changed(since);
  const r = files ? pick(files) : { all: `git can't compare with ${since}` };
  if ("all" in r) console.log(`every test file: ${r.all}`);
  else chosen = r.chosen;
}
const shardOf = flag("shard");
const files = shardOf ? shard([...chosen.keys()], shardOf) : [...chosen.keys()].sort();
console.log(`${files.length} of ${tests.length} test files${shardOf ? ` (shard ${shardOf})` : ""}`);
if (args.includes("--list")) {
  for (const t of files) console.log(`  ${t}: ${chosen.get(t)}`);
  process.exit(0);
}
if (!files.length) process.exit(0);
process.exit(node(files, rest));
