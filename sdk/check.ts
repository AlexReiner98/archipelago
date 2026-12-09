/**
 * What `plugins check` checks. First, what a plugin folder imports: it may
 * import the SDK, the spec, Preact and htm on the page, Node's own modules
 * off it, and its own files. Then its types (`checkTypes`).
 *
 * The import check reads the code with TypeScript's parser, so a comment
 * or a string is never taken for an import. It finds mistakes; it is not a
 * sandbox. Node only.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { isBuiltin } from "node:module";
import { join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type * as TS from "typescript";
import { readFolder } from "../runtime/folders.ts";
import { coreEntries } from "./folder.ts";

/** The packages the page has (app/index.html). */
export const PAGE_PACKAGES = ["preact", "preact/hooks", "htm"];
/** What of this repository a plugin may import, from its root. */
const CORE = /^\/(spec\/[a-z]+\.ts|sdk\/(plugin|page|testing)\.ts)$/;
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

/** What is wrong with a plugin folder's imports and entries, a line each; none when it is fine. Throws when its manifest can't be read. */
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

  for (const [file, imports] of all) {
    const test = /(^|\/)tests?\//.test(name(file)) || /\.test\.[cm]?[jt]s$/.test(file);
    for (const { name: spec, type, line } of imports) {
      const bad = (why: string) => problems.push(`${name(file)}:${line}: ${why}`);
      if (spec === undefined) bad("an import worked out as it runs can't be checked: write its path out");
      else if (isOwn(spec)) {
        if (!own(file, spec)) bad(`${spec} is outside this folder's own code`);
      } else if (spec.startsWith("archipelago/")) {
        const at = new URL(spec.slice("archipelago/".length), "file:///").pathname;
        if (!CORE.test(at)) bad(`${spec}: of the core, a plugin imports archipelago/spec/… and archipelago/sdk/plugin.ts, page.ts or testing.ts`);
        else if (!existsSync(join(core, at))) bad(`${spec} isn't there`);
        else if (!type && at === "/sdk/testing.ts" && (!test || runs.server.has(file) || runs.page.has(file))) bad(`${spec} is for tests`);
        else if (!type && at === "/sdk/page.ts" && runs.server.has(file)) bad(`${spec} is for the page, and this file runs on the server`);
      } else if (PAGE_PACKAGES.includes(spec)) {
        if (!type && runs.server.has(file)) bad(`${spec} is for the page, and this file runs on the server`);
      } else if (spec.startsWith("node:") && isBuiltin(spec)) {
        if (!type && runs.page.has(file)) bad(`${spec} is Node's, and this file runs on the page`);
      } else bad(`${spec}: a plugin has no packages of its own (Node's own modules are written node:…)`);
    }
  }
  return problems.sort();
}

/**
 * The type files nearly every check reads, by path, read together.
 * TypeScript reads one at a time, and on Windows each waits: about half of
 * a check's time. TypeScript reads any file that isn't here itself.
 */
async function readAhead(core: string): Promise<Map<string, string>> {
  const packages = join(core, "node_modules");
  const read = new Map<string, string>();
  const from = async (dir: string, which: RegExp): Promise<void> => {
    const names = await readdir(dir, { recursive: true }).catch(() => []);
    await Promise.all(
      names.filter((n) => which.test(n)).map(async (n) => {
        const text = await readFile(join(dir, n), "utf8").catch(() => undefined);
        if (text !== undefined) read.set(join(dir, n), text);
      }),
    );
  };
  await Promise.all([
    from(join(packages, "typescript", "lib"), /^lib\..*\.d\.ts$/),
    from(join(packages, "@types", "node"), /\.d\.ts$/),
    from(join(packages, "undici-types"), /\.d\.ts$/),
  ]);
  return read;
}

/**
 * Checks a plugin folder's types, as `tsc -p <dir> --noEmit` does, in this
 * process. What is wrong as tsc says it, with paths from the folder (in
 * colour when `pretty`); empty when nothing is.
 */
export async function checkTypes(dir: string, core: string, pretty = false): Promise<string> {
  const ahead = readAhead(core);
  const { default: ts } = (await import("typescript")) as unknown as { default: typeof TS };
  const read = await ahead;
  const root = resolve(dir);
  const found: TS.Diagnostic[] = [];
  const config = ts.getParsedCommandLineOfConfigFile(join(root, "tsconfig.json"), { noEmit: true }, { ...ts.sys, getCurrentDirectory: () => root, onUnRecoverableConfigFileDiagnostic: (d) => found.push(d) });
  if (config) {
    const host = ts.createCompilerHost(config.options);
    host.getCurrentDirectory = () => root;
    host.readFile = (file) => read.get(resolve(file)) ?? ts.sys.readFile(file);
    const program = ts.createProgram({ rootNames: config.fileNames, options: config.options, host, projectReferences: config.projectReferences, configFileParsingDiagnostics: config.errors });
    found.push(...program.getConfigFileParsingDiagnostics());
    // As tsc does, it stops at the first step with anything wrong, so a wrong option isn't followed by all it breaks.
    const steps = [
      () => program.getSyntacticDiagnostics(),
      () => [...program.getOptionsDiagnostics(), ...program.getGlobalDiagnostics()],
      () => program.getSemanticDiagnostics(),
      () => (config.options.declaration || config.options.composite ? program.getDeclarationDiagnostics() : []),
    ];
    for (const step of steps) {
      const wrong = step();
      found.push(...wrong);
      if (wrong.length) break;
    }
  }
  const format = pretty ? ts.formatDiagnosticsWithColorAndContext : ts.formatDiagnostics;
  const said: TS.FormatDiagnosticsHost = { getCurrentDirectory: () => root, getCanonicalFileName: (f) => f, getNewLine: () => "\n" };
  return ts.sortAndDeduplicateDiagnostics(found).map((d) => format([d], said)).join(pretty ? "\n" : "");
}
