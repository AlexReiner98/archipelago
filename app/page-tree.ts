/**
 * The page's config tree: the browser plugins the page loads, in order.
 * The server chooses it: app/server.ts serves this list at `/app/tree.json`
 * (runtime/serve.ts, `tree`), and app/boot.ts starts with what it is given,
 * so a host leaves a page plugin out as it leaves a server one out, by id.
 * Kept apart from app/tree.ts, which reads Node's modules, so that the page
 * can fall back on it when a host serves no list.
 *
 * Two configs only the page knows are filled in there: the bridge's `url`
 * (plugins/bridge/client.ts) and the serving view's `hot` (plugins/serving).
 */
import type { Entry } from "../runtime/loader.ts";

/** The page's entries, as this repository runs them: a fresh list on each call. */
export function pageTree(): Entry[] {
  return [
    // Its `url` is where the page finds the bridge (app/boot.ts).
    { id: "bridge", plugin: "plugins/bridge/client.ts" },
    { id: "here", plugin: "plugins/here/index.ts" },
    { id: "style", plugin: "plugins/style/index.ts" },
    { id: "renderer", plugin: "plugins/renderer/index.ts", config: { mount: "#app" } },
    { id: "frame", plugin: "plugins/frame/index.ts", config: { folded: ["harness/run"], wait: true } },
    { id: "views", plugin: "plugins/views/view.ts", config: { home: "field" } },
    { id: "activity", plugin: "plugins/activity/index.ts" },
    // The view Then: what changed between two points in the log, and an item as it was at each (plugins/history).
    { id: "history", plugin: "plugins/history/view.ts" },
    { id: "find", plugin: "plugins/find/index.ts" },
    { id: "command", plugin: "plugins/command/index.ts" },
    { id: "page", plugin: "plugins/page/view.ts" },
    { id: "field", plugin: "plugins/field/index.ts" },
    // The view Shared plan: each agent's intents on a time line, what each built on, and what is held now (plugins/claim).
    { id: "claim", plugin: "plugins/claim/view.ts" },
    // A run opened into a graph on the Landscape, from the exchange (plugins/trail).
    { id: "trail", plugin: "plugins/trail/index.ts" },
    { id: "connect", plugin: "plugins/connect/view.ts" },
    // In the header: which map, commit and checkout this page talks to. Its `hot` is this page's reloads (app/boot.ts).
    { id: "serving", plugin: "plugins/serving/view.ts" },
    // In the header and the Plugins view: whether the map is encrypted at rest, and where its keys are (plugins/vault).
    { id: "vault", plugin: "plugins/vault/view.ts" },
    { id: "sync", plugin: "plugins/sync/view.ts" },
    // In the header on a shared map: who is signed in; nobody signed in is sent to sign in (plugins/signin).
    { id: "signin", plugin: "plugins/signin/view.ts" },
    { id: "document", plugin: "plugins/document/index.ts" },
    { id: "item", plugin: "plugins/item/index.ts" },
    // On the item page: merge it with its twin, after a confirm that says what stays and what goes (plugins/items).
    { id: "items", plugin: "plugins/items/view.ts" },
    // On the item page: who can see it, and share it with someone, at a level (plugins/share).
    { id: "share", plugin: "plugins/share/view.ts" },
    // Roles and rules: what people may see and do, and the changes the map refuses (plugins/role).
    { id: "role", plugin: "plugins/role/view.ts" },
    // Your agents: the AI clients and agents that work with your rights, narrowed or taken back (plugins/share).
    { id: "share-agents", plugin: "plugins/share/agents-view.ts" },
    // On the item page: forget what it says, for good, after a confirm that says what goes and what stays (plugins/history).
    { id: "forget", plugin: "plugins/history/forget-view.ts" },
    // On the item page: who made it, and the run and call it was told in (plugins/origin).
    { id: "origin", plugin: "plugins/origin/view.ts" },
    { id: "style-view", plugin: "plugins/style/view.ts" },
    { id: "docs", plugin: "plugins/docs/view.ts" },
    { id: "guide", plugin: "plugins/docs/guide.ts" },
    // How each plugin reads the map, on its page in Plugins, and a run's scoped reads in the harness view (plugins/graph-scope).
    { id: "graph-scope", plugin: "plugins/graph-scope/view.ts" },
    // On each plugin's page in Plugins: whose items it sees, by where it runs (plugins/share).
    { id: "share-sight", plugin: "plugins/share/sight-view.ts" },
    // On each plugin's page in Plugins: the changes it refused; on action's own, every refusal (plugins/action).
    { id: "action", plugin: "plugins/action/view.ts" },
    { id: "switch", plugin: "plugins/switch/view.ts" },
    // In Plugins, before the cards: give the map a plugin from a repository or a folder, when it takes any (plugins/plugins).
    { id: "plugins", plugin: "plugins/plugins/view.ts" },
    // The view Scripts: what an agent ran with the code tool. Off with the server's half; its card's switch turns both on (plugins/code).
    { id: "code", plugin: "plugins/code/view.ts", disabled: true },
  ];
}
