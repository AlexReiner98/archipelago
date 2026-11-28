/**
 * Loaded before a plugin folder's tests (`plugins test`): `archipelago/…`
 * is this checkout, as it is when a map serves the folder
 * (runtime/node.ts), and Preact and htm are this checkout's copies, as they
 * are on the page. So the folder needs no packages of its own.
 */
import { registerHooks } from "node:module";
import { PAGE_PACKAGES } from "./check.ts";

const PACKAGE = "archipelago/";
const ROOT = new URL("../", import.meta.url).href;

registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith(PACKAGE)) return next(new URL(specifier.slice(PACKAGE.length), ROOT).href, context);
    if (PAGE_PACKAGES.includes(specifier)) return next(specifier, { ...context, parentURL: import.meta.url });
    return next(specifier, context);
  },
});
