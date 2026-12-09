/**
 * The ask a plugin at a distance is answering now (box, edition 24): its run
 * reads the map back through the bridge client, and each of those calls
 * names the ask (`/call`'s `ask`), so it is for the person the ask was made
 * for. Carried across awaits with Node's AsyncLocalStorage, reached without
 * importing Node so the browser loads this file too; there nothing is
 * carried, as no ask is answered in a page.
 */

/** An open ask: the stream it came on and its number. */
export interface Asking {
  stream: string;
  ask: number;
}

interface Store {
  run<R>(scope: Asking | undefined, fn: () => R): R;
  getStore(): Asking | undefined;
}
const Als = (globalThis as { process?: { getBuiltinModule?(id: string): any } }).process?.getBuiltinModule?.("node:async_hooks")?.AsyncLocalStorage as
  | (new () => Store)
  | undefined;
const store: Store = Als ? new Als() : { run: (_s, fn) => fn(), getStore: () => undefined };

/** Runs `fn` as the answer to `a`: every bridge call it makes, however deep, names it. */
export const answering = <R>(a: Asking, fn: () => R): R => store.run(a, fn);
/** The ask being answered now, if any. */
export const asking = (): Asking | undefined => store.getStore();
