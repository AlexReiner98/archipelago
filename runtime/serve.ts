/**
 * The dev server for the browser runtime: serves the repository's files,
 * TypeScript with its types stripped (the same source runs on Node and in
 * the browser, no build), and pushes changes for HMR.
 *
 * Each module it serves has its relative imports rewritten to carry the
 * target's version (`./word.ts?v=2`), still relative to the module (so a
 * host may serve the page under a prefix of its own, `/m/<map>/app/`, and
 * every import stays under it), and its imports recorded in the
 * module graph. When a file changes, the change and every module that
 * imports it get new versions (Algorithm 8), and `/@hmr` tells every page
 * which modules were accepted, at what version. The page's loader then
 * re-imports the entries built on them. A mounted plugin folder is watched
 * too (watch.ts), its files by their `/ext/<name>/` addresses. `/` sends the
 * browser to the app, `/app/`.
 *
 *   node runtime/serve.ts [port] [root]
 */
import { readFile, stat } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import { stripTypeScriptTypes } from "node:module";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { refuse, type LocalAccess } from "./guard.ts";
import { ModuleGraph } from "./hmr.ts";
import type { Entry } from "./loader.ts";
import { watchDirs } from "./watch.ts";

const TYPES: Record<string, string> = {
  ".ts": "text/javascript",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".html": "text/html",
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

/** Imports and re-exports with a relative or rooted specifier, or this repository's package name (a plugin folder's, runtime/folders.ts). */
const IMPORT = /(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(["'])(\.{1,2}\/[^"']+|\/[^"']+|archipelago\/[^"']+)\2/g;

/** This repository's package name, as a plugin folder imports it: served from the root. */
const PACKAGE = "archipelago/";

/** The runtime's own modules: a change to one needs a reload of the page. */
const declined = (path: string) => path.startsWith("/runtime/");

/** A path as a URL has it, which is how the graph and the page name a module. */
const pathOf = (path: string) => {
  const url = new URL("http://x");
  url.pathname = path;
  return url.pathname;
};

export interface DevServer {
  url: string;
  graph: ModuleGraph;
  /** Tells the open pages that something changed which reloads nothing in them: the server's plugins, say. */
  tell(): void;
  /** Why a directory (the root, or a mount's) isn't watched; undefined while it is. */
  unwatched(dir: string): string | undefined;
  close(): Promise<void>;
}

/**
 * `hosts` and `origins` add to what the guard answers (guard.ts). `files`
 * is a folder served as is at `/files/` (the data's pictures a note shows),
 * read only, nothing outside it. `bridge` is the bridge's port: the page
 * asks `/bridge/caps` first (app/boot.ts), and is told `{ at }`, the
 * bridge's address on the host it asked, instead of a 404. `mounts` serves
 * plugin folders, each name's folder at `/ext/<name>/`, nothing outside it,
 * and `plugins` is what `/app/plugins.json` lists: the page's entries from
 * those folders, which the page adds to its tree (runtime/folders.ts).
 * `tree` is what `/app/tree.json` lists: the page's own entries, which the
 * server chooses (app/tree.ts `pageTree`); without it there is no such
 * file, and the page starts with every one of its own (app/boot.ts).
 * `log` is told, in a line each, when a folder's change is sent to the open
 * pages and when a module can't be served. `onUnwatched` is told when the
 * root or a folder isn't watched, and why.
 */
/**
 * `to` (a path from the root, with its query) as seen from the module at
 * `from`: `./` or `../` from `from`'s folder, never rooted.
 */
export function besideOf(from: string, to: string): string {
  const dir = from.split("/").slice(0, -1);
  const parts = to.split("/");
  let same = 0;
  while (same < dir.length && same < parts.length - 1 && dir[same] === parts[same]) same++;
  const up = dir.length - same;
  return `${up ? "../".repeat(up) : "./"}${parts.slice(same).join("/")}`;
}

export async function serve(
  options: {
    port?: number;
    root?: string;
    watch?: boolean;
    files?: string;
    bridge?: number;
    mounts?: Record<string, string>;
    plugins?: Entry[];
    tree?: Entry[];
    log?: (line: string) => void;
    onUnwatched?: (dir: string, why: string) => void;
  } & LocalAccess = {},
): Promise<DevServer> {
  const root = resolve(options.root ?? join(fileURLToPath(import.meta.url), "../.."));
  const mounted = Object.entries(options.mounts ?? {}).map(([name, dir]) => ({ at: `/ext/${name}/`, dir: resolve(dir) }));
  /** Why a module can't be served, so it is logged once. */
  const wrong = new Map<string, string>();
  const files = options.files && resolve(options.files);
  const graph = new ModuleGraph();
  const clients = new Set<ServerResponse>();

  /** Rewrites a module's imports to their versions, recording them. */
  const rewrite = (path: string, code: string) => {
    const deps = new Set<string>();
    const out = code.replace(IMPORT, (_m, lead: string, q: string, spec: string) => {
      const target = spec.startsWith(PACKAGE) ? `/${spec.slice(PACKAGE.length)}` : new URL(spec, `http://x${path}`).pathname;
      deps.add(target);
      return `${lead}${q}${besideOf(path, graph.versioned(target))}${q}`;
    });
    graph.setImports(path, deps);
    return out;
  };

  const access: LocalAccess = { hosts: options.hosts, origins: options.origins };
  const server = createServer(async (req, res) => {
    if (refuse(req, res, access)) return;
    const url = new URL(req.url ?? "/", "http://x");
    if (url.pathname === "/@hmr") {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
      res.write(": hmr\n\n");
      clients.add(res);
      req.on("close", () => clients.delete(res));
      return;
    }
    if (url.pathname === "/") {
      res.writeHead(302, { location: "/app/" }).end();
      return;
    }
    if (options.bridge && url.pathname === "/bridge/caps") {
      // The guard has checked the host: the bridge is on the same one, at its own port.
      const at = `http://${new URL(`http://${req.headers.host}`).hostname}:${options.bridge}/`;
      res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify({ at }));
      return;
    }
    if (url.pathname === "/app/plugins.json") {
      res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(options.plugins ?? []));
      return;
    }
    if (options.tree && url.pathname === "/app/tree.json") {
      res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(options.tree));
      return;
    }
    let path = decodeURIComponent(url.pathname);
    if (files && path.startsWith("/files/")) {
      const file = join(files, path.slice("/files/".length));
      const ext = extname(file).toLowerCase();
      // Only a file inside the folder, a raster image: an SVG opened on its own runs script.
      if (!file.startsWith(files + sep) || !TYPES[ext]?.startsWith("image/") || ext === ".svg") {
        res.writeHead(403).end();
        return;
      }
      try {
        const body = await readFile(file);
        res.writeHead(200, { "content-type": TYPES[ext]!, "cache-control": "no-store", "x-content-type-options": "nosniff" });
        res.end(body);
      } catch {
        res.writeHead(404).end(`not found: ${path}`);
      }
      return;
    }
    // A plugin folder's file, or this repository's: nothing outside either.
    const mount = mounted.find((m) => path.startsWith(m.at));
    const base = mount ? mount.dir : root;
    let file = mount ? join(mount.dir, path.slice(mount.at.length)) : join(root, path);
    if (!file.startsWith(base + sep) && file !== root) {
      res.writeHead(403).end();
      return;
    }
    try {
      if ((await stat(file)).isDirectory()) {
        path = path.replace(/\/?$/, "/index.html");
        file = join(file, "index.html");
      }
      let body: string | Buffer = await readFile(file);
      const ext = extname(file);
      if (ext === ".ts" || ext === ".js") {
        let code = body.toString("utf8");
        const at = pathOf(path);
        try {
          if (ext === ".ts") code = stripTypeScriptTypes(code, { mode: "strip" });
        } catch (e) {
          const why = (e as Error).message;
          if (wrong.get(at) !== why) options.log?.(`page: ${at} won't load (${why.replace(/\s+/g, " ").trim().slice(0, 300)})`);
          wrong.set(at, why);
          // Known from now on, so that fixing it is sent.
          if (!graph.has(at)) graph.setImports(at, []);
          res.writeHead(500, { "content-type": "text/plain", "cache-control": "no-store" }).end(`${path}: ${why}`);
          return;
        }
        wrong.delete(at);
        body = rewrite(at, code);
      }
      res.writeHead(200, { "content-type": TYPES[ext] ?? "application/octet-stream", "cache-control": "no-store" });
      res.end(body);
    } catch {
      res.writeHead(404).end(`not found: ${path}`);
    }
  });

  const push = (message: { changed: string[]; accepted: string[]; versions: Record<string, number>; restart: string[] }) => {
    for (const c of clients) c.write(`data: ${JSON.stringify(message)}\n\n`);
  };
  // A folder inside the root is served at two addresses: both are named, in one message.
  const places = [{ at: "/", dir: root }, ...mounted];
  const watching = options.watch === false ? undefined : watchDirs(places.map((p) => p.dir), {
    key: (at, path) => {
      const module = pathOf(places[at]!.at + path);
      return graph.has(module) ? module : undefined;
    },
    changed: (keys) => {
      const changed = [...keys];
      const { accepted, declined: restart } = graph.classify(changed, declined);
      graph.bump(accepted);
      const versions = Object.fromEntries([...accepted].map((p) => [p, graph.version(p)]));
      push({ changed, accepted: [...accepted], versions, restart: [...restart] });
      const ext = changed.filter((p) => p.startsWith("/ext/"));
      if (ext.length) options.log?.(`page: sent ${ext.join(", ")} to ${clients.size} open page${clients.size === 1 ? "" : "s"}`);
    },
    failed: options.onUnwatched,
  });

  await new Promise<void>((ok) => server.listen(options.port ?? 0, "127.0.0.1", ok));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : options.port;
  return {
    url: `http://127.0.0.1:${port}/`,
    graph,
    tell: () => push({ changed: [], accepted: [], versions: {}, restart: [] }),
    unwatched: (dir) => (watching ? watching.unwatched(resolve(dir)) : "hot reload is off"),
    close: async () => {
      watching?.close();
      for (const c of clients) c.end();
      clients.clear();
      // A connection a browser keeps and asks nothing on would hold the close up, and the plugins' unload after it.
      await new Promise<void>((ok) => {
        server.close(() => ok());
        server.closeAllConnections();
      });
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.argv[2] ?? 5180);
  const s = await serve({ port, root: process.argv[3] });
  console.log(`serving ${s.url}`);
}
