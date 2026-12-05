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
    // Themes: colours from a few seeds, over the style's, off until turned on from their cards (plugins/style, "Themes").
    { id: "theme-ember", plugin: "plugins/theme-ember/index.ts", disabled: true },
    { id: "theme-sea", plugin: "plugins/theme-sea/index.ts", disabled: true },
    { id: "theme-frost", plugin: "plugins/theme-frost/index.ts", disabled: true },
    { id: "theme-prism", plugin: "plugins/theme-prism/index.ts", disabled: true },
    { id: "theme-lavender", plugin: "plugins/theme-lavender/index.ts", disabled: true },
    { id: "theme-night", plugin: "plugins/theme-night/index.ts", disabled: true },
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
    // The view Books: review card and bank charges, and the shareholder loan they make (plugins/books).
    { id: "books-view", plugin: "plugins/books/view.ts" },
    // The view Business: how the company is doing, in charts from its books, and conversations about any figure (plugins/books-dashboard).
    { id: "books-dashboard-view", plugin: "plugins/books-dashboard/view.ts" },
    { id: "connect", plugin: "plugins/connect/view.ts" },
    // In the header: which map, commit and checkout this page talks to. Its `hot` is this page's reloads (app/boot.ts).
    { id: "serving", plugin: "plugins/serving/view.ts" },
    // In the header and the Plugins view: whether the map is encrypted at rest, and where its keys are (plugins/vault).
    { id: "vault", plugin: "plugins/vault/view.ts" },
    { id: "sync", plugin: "plugins/sync/view.ts" },
    // Examples to copy, off until turned on (plugins/examples): a panel, and a frame of your own.
    { id: "today", plugin: "plugins/examples/today.ts", disabled: true },
    { id: "column", plugin: "plugins/examples/column.ts", disabled: true },
    { id: "document", plugin: "plugins/document/index.ts" },
    { id: "item", plugin: "plugins/item/index.ts" },
    // On the item page: merge it with its twin, after a confirm that says what stays and what goes (plugins/items).
    { id: "items", plugin: "plugins/items/view.ts" },
    // On the item page: forget what it says, for good, after a confirm that says what goes and what stays (plugins/history).
    { id: "forget", plugin: "plugins/history/forget-view.ts" },
    // On the item page: who made it, and the run and call it was told in (plugins/origin).
    { id: "origin", plugin: "plugins/origin/view.ts" },
    { id: "style-view", plugin: "plugins/style/view.ts" },
    { id: "docs", plugin: "plugins/docs/view.ts" },
    { id: "guide", plugin: "plugins/docs/guide.ts" },
    // How each plugin reads the map, on its page in Plugins, and a run's scoped reads in the harness view (plugins/graph-scope).
    { id: "graph-scope", plugin: "plugins/graph-scope/view.ts" },
    // On each plugin's page in Plugins: the changes it refused; on action's own, every refusal (plugins/action).
    { id: "action", plugin: "plugins/action/view.ts" },
    { id: "switch", plugin: "plugins/switch/view.ts" },
    // The view Scripts: what an agent ran with the code tool. Off with the server's half; its card's switch turns both on (plugins/code).
    { id: "code", plugin: "plugins/code/view.ts", disabled: true },
  ];
}
