/**
 * A plugin folder's server side, run at a distance from a map, as a team's
 * map runs a member's plugin: in a process of its own, reaching the map
 * only through its bridge. The bridge's client gives it `SERVED_KEYS`
 * (sdk/remote.ts), every call made as the plugin's agent; `remote` gives it
 * `types.define`, `action.register` and `box.check`. Nothing else: a key
 * outside those keeps its plugin waiting, and that is said. Its `page`
 * entries never load here: a shared map shows its `box` views only.
 *
 *   node --experimental-eventsource sdk/shared.ts <dir> <bridge url>
 *
 * Prints a line for each of the folder's entries, then `running`. Ends
 * with 3 when the map's stream closes, so `plugins try --shared` starts it
 * again.
 */
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { NodeHost } from "../runtime/node.ts";
import { readFolder, serverEntries } from "../runtime/folders.ts";
import { SERVED_KEYS, SHARED_KEYS } from "./remote.ts";

/** The agent a plugin at a distance acts as, here: on a team's map the host names it, and who added it. */
export const pluginActor = (name: string) => ({ id: `agent:plugin/${name}`, kind: "agent" as const });

/** What to say of each of the folder's entries once started: active, or why not. */
export function entryLines(status: { id: string; state: string; missing?: string[]; error?: string }[], ids: string[]): string[] {
  return status
    .filter((s) => ids.includes(s.id))
    .map((s) => {
      if (s.state === "active") return `${s.id}: active`;
      const outside = (s.missing ?? []).filter((k) => !SHARED_KEYS.includes(k));
      if (outside.length) return `${s.id}: not running: it injects ${outside.join(", ")}, which a team's map doesn't give a plugin at a distance (it gives ${SHARED_KEYS.join(", ")})`;
      return `${s.id}: ${s.state}${s.missing?.length ? ` (waiting for ${s.missing.join(", ")})` : ""}${s.error ? ` ${s.error}` : ""}`;
    });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [dir, url] = process.argv.slice(2);
  if (!dir || !url) {
    console.error("node --experimental-eventsource sdk/shared.ts <dir> <bridge url>");
    process.exit(2);
  }
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const folder = readFolder(dir);
  const bridge = url.replace(/\/?$/, "/");
  const own = serverEntries([folder], { write: false });
  const tree = [
    { id: "bridge", plugin: "plugins/bridge/client.ts", config: { url: bridge, keys: [...SERVED_KEYS], actor: pluginActor(folder.name) } },
    { id: "remote", plugin: "sdk/remote.ts", config: { url: bridge, name: folder.name } },
    ...own,
  ];
  const host = new NodeHost({ tree, base: pathToFileURL(root + "/").href });
  host.runtime.onError = (fiber, error) => console.error(`[${fiber.plugin.id}]`, error);
  await host.start();
  await host.runtime.settle();
  for (const s of host.loader.status()) if ((s.id === "bridge" || s.id === "remote") && s.state !== "active") console.error(`${s.id}: ${s.state}${s.error ? ` ${s.error}` : ""}`);
  for (const line of entryLines(host.loader.status(), own.map((e) => e.id))) console.log(`${folder.name} ${line}`);
  console.log("running");
  const stop = async () => {
    await host.stop();
    process.exit(0);
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}
