// CI probe: a one-file change, to time a changed-only run. Not for merging.
/** The graph plugin, its store kept encrypted at rest with the key the vault gives it (plugins/vault/at-rest.ts). */
import plugin from "./index.ts";
import { atRest } from "../vault/at-rest.ts";

export default atRest(plugin);
