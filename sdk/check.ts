/**
 * What a plugin folder may import (`plugins check`): the SDK, the spec,
 * Preact and htm on the page, Node's own modules off it, and its own files.
 * A box view's scripts (spec/box.md), in the folder of a `box` entry's
 * `src`, import only their own files and `/@box/frame.js`: the frame
 * reaches nothing else.
 *
 * It reads the code with TypeScript's parser, so a comment or a string is
 * never taken for an import. It finds mistakes; it is not a sandbox. Node
 * only.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type * as TS from "typescript";
import { readFolder } from "../runtime/folders.ts";
import { coreEntries } from "./folder.ts";

/** The packages the page has (app/index.html). */
export const PAGE_PACKAGES = ["preact", "preact/hooks", "htm"];
/** What of this repository a plugin may import, from its root. */
const CORE = /^\/(spec\/[a-z]+\.ts|sdk\/(plugin|page|ui|testing|remote)\.ts)$/;
/** What a box view's script imports from its own server (spec/box.md). */
export const BOX_FRAME = "/@box/frame.js";
const CODE = /\.[cm]?[jt]sx?$/;
/** Folders that aren't the plugin's own code. */
const SKIP = new Set(["node_modules", ".git", ".archipelago"]);

/** One import. `type`: erased before it runs. `name` is undefined when it is worked out as it runs. */
interface Import {
  name?: string;
  type: boolean;
  line: number;
}

function importsOf(ts: typeof TS, file: string, code: string): Import[] {
  const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true);
  const out: Import[] = [];
  const add = (at: TS.Node, spec: TS.Node | undefined, type = false) =>
    out.push({ ...(spec && ts.isStringLiteralLike(spec) ? { name: spec.text } : {}), type, line: source.getLineAndCharacterOfPosition(at.getStart()).line + 1 });
  const visit = (n: TS.Node): void => {
    if (ts.isImportDeclaration(n)) add(n, n.moduleSpecifier, !!n.importClause?.isTypeOnly);
    else if (ts.isExportDeclaration(n) && n.moduleSpecifier) add(n, n.moduleSpecifier, n.isTypeOnly);
    else if (ts.isExternalModuleReference(n)) add(n, n.expression);
    else if (ts.isImportTypeNode(n)) add(n, ts.isLiteralTypeNode(n.argument) ? n.argument.literal : undefined, true);
    else if (ts.isCallExpression(n) && (n.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(n.expression) && n.expression.text === "require"))) add(n, n.arguments[0]);
    ts.forEachChild(n, visit);
  };
  visit(source);
  return out;
}

/** What is wrong with a plugin folder, a line each; none when it is fine. Throws when its manifest can't be read. */
export async function checkFolder(dir: string, core: string): Promise<string[]> {
  const { default: ts } = (await import("typescript")) as unknown as { default: typeof TS };
  const folder = readFolder(dir);
  const root = folder.dir;
  const problems: string[] = [];
  const name = (file: string) => relative(root, file).split(sep).join("/");

  const files: string[] = [];
  const walk = (at: string): void => {
    for (const e of readdirSync(at, { withFileTypes: true })) {
      if (SKIP.has(e.name)) continue;
      const file = join(at, e.name);
      if (e.isSymbolicLink()) problems.push(`${name(file)}: is a link, so what it holds can't be checked`);
      else if (e.isDirectory()) walk(file);
      else if (CODE.test(e.name)) files.push(file);
    }
  };
  walk(root);

  const taken = coreEntries(core);
  const entries = (side: "server" | "page") =>
    folder[side].flatMap((e) => {
      if (taken.has(e.id)) problems.push(`archipelago.json ${side}: a plugin of the map's own is called ${e.id}: use another id`);
      if (!e.plugin) return [];
      const file = resolve(root, e.plugin);
      if (!files.includes(file)) problems.push(`archipelago.json ${side}: ${e.plugin} isn't a code file here`);
      return [file];
    });
  const starts = { server: entries("server"), page: entries("page") };

  const all = new Map(files.map((f) => [f, importsOf(ts, f, readFileSync(f, "utf8"))]));
  /** The folder's own file a relative import names, or undefined when it leaves the folder. */
  const own = (file: string, spec: string): string | undefined => {
    try {
      // As a URL, the way Node and the page read it.
      const to = fileURLToPath(new URL(spec, pathToFileURL(file)));
      const path = relative(root, to).split(sep);
      return to.startsWith(root + sep) && !path.some((p) => SKIP.has(p)) ? to : undefined;
    } catch {
      return undefined;
    }
  };
  const isOwn = (spec: string) => spec.startsWith("./") || spec.startsWith("../");
  /** Every file that runs when these entries load. */
  const reach = (from: string[]): Set<string> => {
    const seen = new Set<string>();
    const todo = [...from];
    for (let file = todo.pop(); file; file = todo.pop()) {
      if (seen.has(file)) continue;
      seen.add(file);
      for (const i of all.get(file) ?? []) {
        const to = i.name && !i.type && isOwn(i.name) ? own(file, i.name) : undefined;
        if (to) todo.push(to);
      }
    }
    return seen;
  };
  const runs = { server: reach(starts.server), page: reach(starts.page) };
  /** The folders a box view's files are in. */
  const boxDirs = (folder.box ?? []).map((b) => dirname(resolve(root, b.src)));
  const underBox = (file: string) => boxDirs.some((d) => file.startsWith(d + sep));
  const inBox = (file: string) => !runs.server.has(file) && !runs.page.has(file) && underBox(file);

  for (const [file, imports] of all) {
    const test = /(^|\/)tests?\//.test(name(file)) || /\.test\.[cm]?[jt]s$/.test(file);
    for (const { name: spec, type, line } of imports) {
      const bad = (why: string) => problems.push(`${name(file)}:${line}: ${why}`);
      if (spec === undefined) bad("an import worked out as it runs can't be checked: write its path out");
      else if (inBox(file)) {
        const to = isOwn(spec) ? own(file, spec) : undefined;
        if (spec !== BOX_FRAME && !(to && underBox(to))) bad(`${spec}: a box view imports only its own files, in its box's folder, and ${BOX_FRAME}`);
      } else if (isOwn(spec)) {
        if (!own(file, spec)) bad(`${spec} is outside this folder's own code`);
      } else if (spec.startsWith("archipelago/")) {
        const at = new URL(spec.slice("archipelago/".length), "file:///").pathname;
        if (!CORE.test(at)) bad(`${spec}: of the core, a plugin imports archipelago/spec/… and archipelago/sdk/plugin.ts, page.ts, ui.ts, testing.ts or remote.ts`);
        else if (!type && at === "/sdk/remote.ts") bad(`${spec} is the bridge's client, which runs the plugin: import its types only (import type)`);
        else if (!existsSync(join(core, at))) bad(`${spec} isn't there`);
        else if (!type && at === "/sdk/testing.ts" && (!test || runs.server.has(file) || runs.page.has(file))) bad(`${spec} is for tests`);
        else if (!type && (at === "/sdk/page.ts" || at === "/sdk/ui.ts") && runs.server.has(file)) bad(`${spec} is for the page, and this file runs on the server`);
      } else if (PAGE_PACKAGES.includes(spec)) {
        if (!type && runs.server.has(file)) bad(`${spec} is for the page, and this file runs on the server`);
      } else if (spec.startsWith("node:") && isBuiltin(spec)) {
        if (!type && runs.page.has(file)) bad(`${spec} is Node's, and this file runs on the page`);
      } else bad(`${spec}: a plugin has no packages of its own (Node's own modules are written node:…)`);
    }
  }
  return problems.sort();
}
