/**
 * The box server (spec/box.md): serves boxes' files on an origin of their
 * own, not the page's, each with the box policy (`boxPolicy`): sandboxed
 * even when opened on its own, no network, framed only by the page.
 *
 * - `/@box/frame.js`: the box's side (frame.ts), types stripped.
 * - `/@box/ui.js` and `/@box/ui.css`: the map's parts for a box
 *   (sdk/box-ui.ts, types stripped) and their sheet (sdk/ui.ts `UI_CSS`),
 *   with the style's typeface from `/@box/fonts/`, so a box looks like the
 *   rest of the map.
 * - `/<plugin>/<path>`: a plugin folder's file, nothing outside the folder.
 *   TypeScript is served with its types stripped, as the page server does.
 *
 * Every answer allows any origin to read it (`access-control-allow-origin:
 * *`): a box's origin is opaque, and its module scripts are fetched with
 * `Origin: null`. They are a box's own files, public to the box. The guard
 * answers this server's Host only (runtime/guard.ts), and an Origin that is
 * `null` or one of the page's.
 *
 * A box that declares `wasm` (edition 25) has its page, and only its page,
 * served with `boxPolicy(ancestors, { wasm: true })`: a document's policy is
 * what its scripts run under. One that declares `download` (edition 27) has
 * its page served with `{ download: true }`, `allow-downloads` in its
 * `sandbox`; one that declares `links` (edition 30), with `{ links: true }`,
 * `allow-popups allow-popups-to-escape-sandbox` in its `sandbox`; one that
 * declares more than one, with each.
 */
import { readFile, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { stripTypeScriptTypes } from "node:module";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { boxPolicy } from "../../spec/box.ts";
import { sheet } from "../../spec/style.ts";
import { UI_CSS } from "../../sdk/ui.ts";
import { FACES, fonts } from "../style/tokens.ts";
import type { Context, Plugin } from "../../runtime/core.ts";
import { refuse } from "../../runtime/guard.ts";

export interface BoxServerConfig {
  port?: number;
  /** Each plugin folder with boxes: its name to its folder. */
  folders: Record<string, string>;
  /** The page's origins: the only ones that may frame a box. */
  ancestors: string[];
  /** The boxes that compile WebAssembly: a folder's name to their `src` (runtime/folders.ts `wasmBoxes`). */
  wasm?: Record<string, string[]>;
  /** The boxes that give the person files: a folder's name to their `src` (runtime/folders.ts `downloadBoxes`). */
  download?: Record<string, string[]>;
  /** The boxes that open web links in a new tab: a folder's name to their `src` (runtime/folders.ts `linkBoxes`). */
  links?: Record<string, string[]>;
  /** More Host values answered (runtime/guard.ts). */
  hosts?: string[];
  onListen?: (port: number) => void;
}

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".ts": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
};

/** The box's own side, as a box imports it. */
export const FRAME = "/@box/frame.js";
const frameFile = fileURLToPath(new URL("./frame.ts", import.meta.url));
/** The map's parts for a box, and their sheet. */
export const UI_JS = "/@box/ui.js";
export const UI_SHEET = "/@box/ui.css";
const FONTS = "/@box/fonts/";
const uiFile = fileURLToPath(new URL("../../sdk/box-ui.ts", import.meta.url));
const fontDir = fileURLToPath(new URL("../style/fonts/", import.meta.url));

/** The sheet a box links: the style's typeface, a box's page as the map's views are, and the parts. */
export const boxSheet = (): string =>
  [fonts(FONTS.slice(0, -1)), sheet("html, body { margin:0; background:var(--bg); color:var(--fg); font:var(--text)/var(--leading) var(--font); }"), sheet(UI_CSS)].join("\n");

const boxServer: Plugin<BoxServerConfig> = {
  id: "box-server",
  about: "Serves a plugin's own views, kept apart from the rest of the page.",
  category: "system",
  async apply(ctx: Context, config: BoxServerConfig) {
    const folders = new Map(Object.entries(config.folders ?? {}).map(([name, dir]) => [name, resolve(dir)]));
    const policy = boxPolicy(config.ancestors ?? []);
    const pages = (by?: Record<string, string[]>) => new Set(Object.entries(by ?? {}).flatMap(([name, srcs]) => srcs.map((src) => `/${name}/${src.replaceAll("\\", "/")}`)));
    const wasm = pages(config.wasm);
    const download = pages(config.download);
    const links = pages(config.links);
    /** A page's own policy, when it asks for more than the plain one. */
    const own = (path: string): string | undefined =>
      wasm.has(path) || download.has(path) || links.has(path)
        ? boxPolicy(config.ancestors ?? [], { wasm: wasm.has(path), download: download.has(path), links: links.has(path) })
        : undefined;
    const access = { hosts: config.hosts, origins: ["null", ...(config.ancestors ?? [])] };
    const server = createServer(async (req, res) => {
      if (refuse(req, res, access)) return;
      const head = {
        "content-security-policy": policy,
        "access-control-allow-origin": "*",
        "x-content-type-options": "nosniff",
        "referrer-policy": "no-referrer",
        "cache-control": "no-store",
      };
      const no = (status: number) => res.writeHead(status, head).end();
      if (req.method !== "GET" && req.method !== "HEAD") return no(405);
      let path: string;
      try {
        path = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname);
      } catch {
        return no(400);
      }
      if (path === UI_SHEET) {
        res.writeHead(200, { ...head, "content-type": TYPES[".css"]! });
        return res.end(req.method === "HEAD" ? undefined : boxSheet());
      }
      let file: string;
      if (path === FRAME) file = frameFile;
      else if (path === UI_JS) file = uiFile;
      else if (path.startsWith(FONTS)) {
        const face = FACES.find((f) => FONTS + f.file === path);
        if (!face) return no(404);
        file = join(fontDir, face.file);
      } else {
        const [, name, ...rest] = path.split("/");
        const dir = name ? folders.get(name) : undefined;
        if (!dir || !rest.length) return no(404);
        file = join(dir, ...rest);
        if (!file.startsWith(dir + sep)) return no(403);
      }
      const ext = extname(file).toLowerCase();
      const type = TYPES[ext];
      if (!type) return no(404);
      try {
        if (!(await stat(file)).isFile()) return no(404);
        let body: string | Buffer = await readFile(file);
        if (ext === ".ts") body = stripTypeScriptTypes(body.toString("utf8"), { mode: "strip" });
        const its = own(path);
        res.writeHead(200, { ...head, "content-type": type, ...(its ? { "content-security-policy": its } : {}) });
        res.end(req.method === "HEAD" ? undefined : body);
      } catch {
        no(404);
      }
    });
    ctx.effect(() => () => new Promise<void>((done) => {
      if (!server.listening) return done();
      server.close(() => done());
      server.closeAllConnections();
    }));
    await new Promise<void>((ok, fail) => {
      server.once("error", fail);
      server.listen(config.port ?? 0, "127.0.0.1", () => {
        server.off("error", fail);
        const a = server.address();
        if (a && typeof a === "object") config.onListen?.(a.port);
        ok();
      });
    });
  },
};

export default boxServer;
