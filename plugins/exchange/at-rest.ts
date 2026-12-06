/**
 * The exchange plugin at rest: its journal encrypted with the key the vault
 * gives it, each run's content sealed with the run's own key (`vault.seal`),
 * and `exchange.forget`, which destroys that key (`vault.forget`) and takes
 * the run out of the journal (`action.register`). See README.
 */
import plugin from "./index.ts";
import { atRest } from "../vault/at-rest.ts";

export default atRest(plugin, ["vault.seal", "vault.forget", "action.register"]);
