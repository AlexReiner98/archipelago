/**
 * The history plugin at rest: its journal encrypted with the key the vault
 * gives it, and every content value in it sealed with its item's key
 * (`vault.seal`), decided by the field's kind (`types.read`); and
 * `history.forget`, which destroys keys (`vault.forget`, `vault.forgotten`)
 * and digests what they sealed, in the journal and the graph's kept sets
 * (`graph.forget`). See README.
 */
import plugin from "./index.ts";
import { atRest } from "../vault/at-rest.ts";

export default atRest(plugin, ["vault.seal", "vault.forget", "vault.forgotten", "types.read", "graph.forget"]);
