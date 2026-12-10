/**
 * What a plugin folder may import (`plugins check`): the SDK, the spec,
 * Preact and htm on the page, Node's own modules off it, and its own files.
 * A box view's scripts (spec/box.md), in the folder of a `box` entry's
 * `src`, import only their own files, `/@box/frame.js` and the map's parts,
 * `/@box/ui.js`: the frame reaches nothing else.
 *
 * `styleNotes` says where a plugin sets a colour or a typeface of its own
 * instead of the style's tokens: a note, never a problem.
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
const CORE = /^\/(spec\/[a-z]+\.ts|sdk\/(plugin|page|ui|testing|remote|seed)\.ts)$/;
/** What a box view's script imports from its own server (spec/box.md). */
export const BOX_FRAME = "/@box/frame.js";
/** The map's parts for a box (sdk/box-ui.ts), served by its server too. */
export const BOX_UI = "/@box/ui.js";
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
        if (spec !== BOX_FRAME && spec !== BOX_UI && !(to && underBox(to))) bad(`${spec}: a box view imports only its own files, in its box's folder, ${BOX_FRAME} and ${BOX_UI}`);
      } else if (isOwn(spec)) {
        if (!own(file, spec)) bad(`${spec} is outside this folder's own code`);
      } else if (spec.startsWith("archipelago/")) {
        const at = new URL(spec.slice("archipelago/".length), "file:///").pathname;
        if (!CORE.test(at)) bad(`${spec}: of the core, a plugin imports archipelago/spec/… and archipelago/sdk/plugin.ts, page.ts, ui.ts, testing.ts, seed.ts or remote.ts`);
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

/** A colour written out (#hex, rgb(), hsl(), oklch() and the like), not a token. */
const COLOUR = /#[0-9a-f]{3,8}\b(?![-\w])|\b(?:rgba?|hsla?|oklch|oklab|lab|lch|hwb|color)\(/i;
/** A typeface named, not `var(--font)`. */
const FONT = /font-family\s*:\s*(?!\s*(?:var\(--font\)|inherit)\s*[;}"'`]?)|@font-face|\bfont\s*:(?![^;}]*var\(--font\))[^;}]*\b(?:serif|sans-serif|monospace|system-ui)\b/i;
const STYLED = /\.(css|html?|[cm]?[jt]sx?)$/;

/**
 * Where a plugin sets a colour or a typeface of its own instead of the
 * style's tokens (spec/style.md), a line each: with them it looks like the
 * rest of the map and follows its theme. A note, not a problem: `check`
 * says it and still passes. Code files are read for their strings only, and
 * tests are left out.
 */
export async function styleNotes(dir: string): Promise<string[]> {
  const { default: ts } = (await import("typescript")) as unknown as { default: typeof TS };
  const root = resolve(dir);
  const notes: string[] = [];
  const walk = (at: string): void => {
    for (const e of readdirSync(at, { withFileTypes: true })) {
      const file = join(at, e.name);
      if (SKIP.has(e.name) || e.isSymbolicLink()) continue;
      if (e.isDirectory()) {
        if (!/^tests?$/.test(e.name)) walk(file);
        continue;
      }
      if (!STYLED.test(e.name) || /\.test\.[cm]?[jt]s$/.test(e.name)) continue;
      const code = readFileSync(file, "utf8");
      const name = relative(root, file).split(sep).join("/");
      // In code, only what is in a string or a template; in a sheet or a page, all of it but its comments.
      const parts: { text: string; at: number }[] = [];
      if (CODE.test(e.name)) {
        const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true);
        const visit = (n: TS.Node): void => {
          if (ts.isStringLiteralLike(n) || n.kind === ts.SyntaxKind.TemplateHead || n.kind === ts.SyntaxKind.TemplateMiddle || n.kind === ts.SyntaxKind.TemplateTail) parts.push({ text: n.getText(source), at: n.getStart(source) });
          ts.forEachChild(n, visit);
        };
        visit(source);
      } else parts.push({ text: code.replace(/\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->/g, (c) => c.replace(/[^\n]/g, " ")), at: 0 });
      const seen = new Set<number>();
      for (const { text, at } of parts)
        text.split("\n").forEach((line, i) => {
          const colour = line.match(COLOUR);
          const font = FONT.test(line);
          if (!colour && !font) return;
          const n = code.slice(0, at).split("\n").length + i;
          if (seen.has(n)) return;
          seen.add(n);
          const what = colour ? `a colour of its own (${colour[0]})` : "a typeface of its own";
          notes.push(`${name}:${n}: ${what}: use the style's tokens instead, var(--fg), var(--pick), var(--font) and the like, or a part of sdk/ui.ts`);
        });
    }
  };
  walk(root);
  return notes;
}
