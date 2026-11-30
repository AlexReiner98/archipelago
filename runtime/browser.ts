/**
 * The browser host: the same runtime and loader, importing plugin modules
 * from the dev server and hot-reloading them when it says they changed.
 */
import { Runtime } from "./core.ts";
import { Reloads } from "./hmr.ts";
import { Loader, type Entry } from "./loader.ts";

export interface BrowserHost {
  runtime: Runtime;
  loader: Loader;
  /** What each hot reload did here. */
  reloads: Reloads;
  /** Called after each hot reload with the entries it rebuilt. */
  onReload?: (reloaded: string[], restart: string[]) => void;
  /** Called when what hot reload did may have changed, here or on the server: after each message, failed reloads too, and on connecting. */
  onHot?: () => void;
  stop(): Promise<void>;
}

export async function startBrowser(options: { tree: Entry[]; base?: string; hmr?: string | false }): Promise<BrowserHost> {
  const runtime = new Runtime();
  const versions = new Map<string, number>();
  const versioned = (url: string) => {
    const v = versions.get(new URL(url).pathname);
    return v ? `${url}?v=${v}` : url;
  };
  const loader = new Loader(runtime, {
    base: options.base ?? location.href,
    import: (url) => import(/* @vite-ignore */ versioned(url)),
  });
  // A browser doesn't say why a module didn't load, only that it didn't: the server does.
  const explain = async (error: unknown, urls: Set<string>) => {
    const said = await Promise.all(
      [...urls].map(async (url) => {
        try {
          const r = await fetch(versioned(url));
          const text = await r.text();
          return r.ok ? "" : text;
        } catch {
          return "";
        }
      }),
    );
    return (said.filter(Boolean).join("; ") || String((error as Error)?.message ?? error)).replace(/\s+/g, " ").trim().slice(0, 300);
  };
  const host: BrowserHost = {
    runtime,
    loader,
    reloads: new Reloads(loader, explain),
    stop: async () => {
      events?.close();
      await loader.apply([]);
    },
  };
  await loader.apply(options.tree);

  let events: EventSource | undefined;
  if (options.hmr !== false) {
    events = new EventSource(options.hmr ?? "/@hmr");
    events.onopen = () => host.onHot?.();
    events.onmessage = async (e) => {
      const { changed, accepted, versions: next, restart } = JSON.parse(e.data) as {
        changed: string[];
        accepted: string[];
        versions: Record<string, number>;
        restart: string[];
      };
      for (const [path, v] of Object.entries(next)) versions.set(path, v);
      if (accepted.length || restart.length) {
        const { reloaded, error } = await host.reloads.run({ changed, reached: accepted.map((p) => new URL(p, location.origin).href) });
        if (error) runtime.onError(runtime.rootFiber, error);
        else host.onReload?.(reloaded, restart);
      }
      host.onHot?.();
    };
  }
  return host;
}
