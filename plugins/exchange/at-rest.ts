/** The exchange plugin, its store kept encrypted at rest with the key the vault gives it (plugins/vault/at-rest.ts). */
import plugin from "./index.ts";
import { atRest } from "../vault/at-rest.ts";

export default atRest(plugin);
