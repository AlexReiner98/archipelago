/**
 * A living plugin's files as data: what may be saved, and the version they
 * make. Pure but for the hash and the TypeScript parser. Node only.
 */
import { createHash } from "node:crypto";
import { stripTypeScriptTypes } from "node:module";

/** A plugin's files: path to text, lines ending in \n. */
export type Files = Record<string, string>;

export interface ManifestEntry {
  id: string;
  /** Its module, one of the plugin's files. */
  plugin: string;
}

/** `archipelago.json`, as a plugin folder has it (runtime/folders.ts). */
export interface Manifest {
  name: string;
  server: ManifestEntry[];
  page: ManifestEntry[];
}

export const MANIFEST = "archipelago.json";
export const FILES_MAX = 50;
export const FILE_MAX = 256 * 1024;
export const ALL_MAX = 1024 * 1024;

/** What a plugin may be called: a path segment, and the start of its entry ids. */
export const NAME = /^[a-z][a-z0-9-]{0,39}$/;
/** A version: the hash of its files. */
export const VERSION = /^[0-9a-f]{64}$/;

const SEGMENT = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,79}$/;
const KINDS = /\.(ts|js|json|md|css)$/;
/** Names Windows keeps for devices, whatever their extension. */
const DEVICE = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/i;

/** Why a path won't do; undefined when it will. */
export function badPath(path: string): string | undefined {
  const parts = path.split("/");
  if (path.length > 200 || parts.length > 8) return `${path} is too long or too deep`;
  if (parts.some((p) => !SEGMENT.test(p) || p.endsWith(".") || DEVICE.test(p))) return `${path}: each part is letters, digits, ".", "_" and "-", not starting with "." or "-"`;
  return KINDS.test(path) ? undefined : `${path}: only .ts, .js, .json, .md and .css files are kept`;
}

/** Text as it is kept: lines end in \n. */
export const lines = (text: string) => text.replace(/\r\n?/g, "\n");

/** The version some files make: the same files always make the same one. */
export function versionOf(files: Files): string {
  const all = Object.keys(files).sort().map((p) => [p, files[p]!]);
  return createHash("sha256").update(JSON.stringify(all)).digest("hex");
}

/** Reads a plugin's manifest, or throws with what to fix. */
export function manifestOf(name: string, files: Files): Manifest {
  if (!Object.hasOwn(files, MANIFEST)) throw new Error(`${MANIFEST} is missing: it names the plugin's entries`);
  let raw: any;
  try {
    raw = JSON.parse(files[MANIFEST]!);
  } catch (e) {
    throw new Error(`${MANIFEST}: ${(e as Error).message}`);
  }
  if (raw?.name !== name) throw new Error(`${MANIFEST}: its name must be "${name}"`);
  const side = (key: "server" | "page"): ManifestEntry[] => {
    const list = raw[key] ?? [];
    if (!Array.isArray(list)) throw new Error(`${MANIFEST}: ${key} is a list`);
    const seen = new Set<string>();
    return list.map((e: any) => {
      if (typeof e?.id !== "string" || !(e.id === name || (e.id.startsWith(`${name}-`) && NAME.test(e.id)))) throw new Error(`${MANIFEST}: each ${key} id is "${name}" or starts with "${name}-"`);
      if (seen.has(e.id)) throw new Error(`${MANIFEST}: ${key} has ${e.id} twice`);
      seen.add(e.id);
      if (typeof e.plugin !== "string" || !Object.hasOwn(files, e.plugin) || !/\.(ts|js)$/.test(e.plugin)) throw new Error(`${MANIFEST}: ${e.id}'s plugin must be one of its .ts or .js files`);
      return { id: e.id, plugin: e.plugin };
    });
  };
  const out = { name, server: side("server"), page: side("page") };
  if (!out.server.length && !out.page.length) throw new Error(`${MANIFEST}: it needs a server or a page entry`);
  return out;
}

const IMPORT = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(["'])([^"']+)\1/g;

/**
 * Everything wrong with a plugin's files; empty when they may be saved.
 * Each module must parse, and may only reach its own files by path: a file
 * outside its copy isn't part of its version, so it could differ on each side.
 */
export function problemsOf(name: string, files: Files): string[] {
  const out: string[] = [];
  const paths = Object.keys(files);
  if (paths.length > FILES_MAX) out.push(`${paths.length} files, of at most ${FILES_MAX}`);
  const lower = new Set<string>();
  let all = 0;
  for (const p of paths) {
    const bad = badPath(p);
    if (bad) out.push(bad);
    if (lower.has(p.toLowerCase())) out.push(`${p} differs from another path only by capitals`);
    lower.add(p.toLowerCase());
    const size = Buffer.byteLength(files[p]!);
    all += size;
    if (size > FILE_MAX) out.push(`${p} is ${size} bytes, of at most ${FILE_MAX}`);
  }
  // A file where another path has a folder can't be written to disk.
  for (const p of lower) if ([...lower].some((q) => q.startsWith(`${p}/`))) out.push(`${p} is both a file and a folder`);
  if (all > ALL_MAX) out.push(`${all} bytes in all, of at most ${ALL_MAX}`);
  if (out.length) return out;
  try {
    manifestOf(name, files);
  } catch (e) {
    out.push((e as Error).message);
  }
  for (const p of paths.filter((x) => /\.(ts|js)$/.test(x))) {
    let code = files[p]!;
    try {
      code = stripTypeScriptTypes(code, { mode: "strip" });
    } catch (e) {
      out.push(`${p}: ${(e as Error).message.replace(/\s+/g, " ").trim().slice(0, 300)}`);
      continue;
    }
    for (const [, , spec] of code.matchAll(IMPORT)) {
      if (/^(\/|[a-z]+:\/\/|file:|data:)/i.test(spec!)) out.push(`${p} imports ${spec}: import its own files by relative path, and the core as archipelago/…`);
      else if (/^\.{1,2}\//.test(spec!)) {
        const at = new URL(spec!, `http://x/copy/${p}`).pathname;
        if (!at.startsWith("/copy/") || !Object.hasOwn(files, at.slice("/copy/".length))) out.push(`${p} imports ${spec}, which isn't one of the plugin's files`);
      }
    }
  }
  return out;
}
