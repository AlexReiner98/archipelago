/**
 * What living keeps on this computer, never on the map (so it never syncs):
 *
 * - `copies/<plugin>/<version>/`: a version's files, written once. Node and
 *   the page server load the same copy. Each can be made again from the map.
 * - `state.json`: for each plugin, the version that runs, the one before it,
 *   one being tried, the versions allowed to run here and those that failed.
 *   It is replaced in one step.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { NAME, VERSION, versionOf, type Files } from "./code.ts";

/** One plugin's part of `state.json`. */
export interface Kept {
  /** The version that runs, and that a start runs. */
  running?: string;
  /** The version before it, until the one that runs has been on a page for a while with no view failing. */
  before?: string;
  /** Set while a version is tried: still set at a start, that version stopped the server. */
  trying?: string;
  /** The versions allowed to run on this computer. */
  allowed: string[];
  /** Why each version that didn't work didn't. */
  failed: Record<string, string>;
  /** The saves still in place, oldest first, at most 50: what Undo takes back is the last. */
  saves?: string[];
}

export class Copies {
  readonly dir: string;
  /** What the page server serves, at `/ext/@living/`. */
  readonly served: string;
  private kept: Record<string, Kept>;

  constructor(dir: string) {
    this.dir = dir;
    this.served = join(dir, "copies");
    mkdirSync(this.served, { recursive: true });
    const file = join(dir, "state.json");
    // A state that can't be read throws: guessing could run code that was never allowed.
    this.kept = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Record<string, Kept>) : {};
    for (const name of Object.keys(this.kept)) if (!NAME.test(name)) throw new Error(`${file}: ${name} isn't a plugin's name`);
  }

  names(): string[] {
    return Object.keys(this.kept);
  }

  of(name: string): Kept {
    return Object.hasOwn(this.kept, name) ? this.kept[name]! : { allowed: [], failed: {} };
  }

  allows(name: string, version: string): boolean {
    return this.of(name).allowed.includes(version);
  }

  /** Changes what is kept of a plugin, and writes it in one step. */
  set(name: string, change: (kept: Kept) => void): void {
    const next = structuredClone(this.of(name));
    change(next);
    const all = { ...this.kept, [name]: next };
    const file = join(this.dir, "state.json");
    writeFileSync(`${file}.next`, JSON.stringify(all, null, 1));
    renameSync(`${file}.next`, file);
    this.kept = all;
  }

  at(name: string, version: string): string {
    if (!NAME.test(name) || !VERSION.test(version)) throw new Error("not a plugin's name and version");
    return join(this.served, name, version);
  }

  /** A copy's files; undefined when it isn't there or isn't what its name says. */
  read(name: string, version: string): Files | undefined {
    const root = this.at(name, version);
    if (!existsSync(root)) return undefined;
    const files: Files = {};
    const walk = (dir: string, path: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        // Anything else, a link say, changes nothing here and fails the version's check below.
        if (e.isDirectory()) walk(join(dir, e.name), `${path}${e.name}/`);
        else files[path + e.name] = e.isFile() ? readFileSync(join(dir, e.name), "utf8") : "";
      }
    };
    try {
      walk(root, "");
    } catch {
      return undefined;
    }
    return versionOf(files) === version ? files : undefined;
  }

  /** Makes sure a version's copy is whole. Written beside its place and moved there, so a stop never leaves part of one. */
  write(name: string, files: Files): string {
    const version = versionOf(files);
    const root = this.at(name, version);
    if (this.read(name, version)) return version;
    const next = join(this.dir, "next", `${name}-${version}`);
    rmSync(next, { recursive: true, force: true });
    for (const [path, text] of Object.entries(files)) {
      const file = join(next, ...path.split("/"));
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, text);
    }
    rmSync(root, { recursive: true, force: true });
    mkdirSync(dirname(root), { recursive: true });
    renameSync(next, root);
    return version;
  }
}
