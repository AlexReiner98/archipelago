/**
 * Hands the record of scoped reads, and what is granted, to the page, for
 * its view (view.ts). A plugin of its own, so graph-scope needs no bridge.
 *
 * Never `graph.scoped`: every call from the page is made by the bridge, so
 * a type granted to it would be granted to every plugin on the page.
 *
 * Injects graph.reads, graph-scope.state and bridge.serve.
 */
import type { GraphReads } from "../../spec/graph.ts";
import type { Context, Plugin } from "../../runtime/core.ts";
import { SERVE, type BridgeServe } from "../bridge/server.ts";
import { STATE, type ScopeState } from "./index.ts";

const serve: Plugin = {
  id: "graph-scope-serve",
  about: "Lets the page show the record of scoped reads and what is granted.",
  category: "data",
  inject: ["graph.reads", STATE, SERVE],
  apply(ctx: Context) {
    const bridge = ctx.get<BridgeServe>(SERVE);
    bridge.serve("graph.reads", ctx.get<GraphReads>("graph.reads"));
    bridge.serve(STATE, ctx.get<ScopeState>(STATE));
  },
};

export default serve;
