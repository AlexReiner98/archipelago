/**
 * A plugin that keeps a store, kept encrypted at rest: the same plugin,
 * injecting `vault.store` too (and whatever more it names), so it waits for
 * the vault and opens its store with the key the vault gives it. The plain
 * plugin, which injects neither, keeps its store plain: in memory, a test.
 *
 * Each store plugin has an `at-rest.ts` entry of one line, made with this,
 * which the server's tree loads (app/tree.ts).
 */
import type { StoreKey, VaultStore } from "../../spec/vault.ts";
import type { Context, Plugin } from "../../runtime/core.ts";

export function atRest<C>(plugin: Plugin<C>, more: readonly string[] = []): Plugin<C> {
  return { ...plugin, inject: [...new Set([...(plugin.inject ?? []), "vault.store", ...more])] };
}

/** Whether this plugin was loaded at rest: it injected `vault.store`. */
export function isAtRest(ctx: Context): boolean {
  return ctx.fiber.inject.includes("vault.store");
}

/** The key of a store this plugin keeps, when it was loaded at rest and keeps it in a file; else none, and the store is plain. */
export async function keyOf(ctx: Context, store: string, file: string | undefined): Promise<StoreKey | undefined> {
  if (!file || file === ":memory:" || !isAtRest(ctx)) return undefined;
  const key = await ctx.get<VaultStore>("vault.store").key(store);
  // An empty key: the map is kept in clear until it is moved (vault index.ts), and its stores stay plain.
  return key.key ? key : undefined;
}
