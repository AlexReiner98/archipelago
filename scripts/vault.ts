/**
 * A map's keys from the command line (plugins/vault, spec/vault.md).
 * `npm run vault -- <verb>`.
 *
 *   recovery --data <dir> --out <file> [--keys <dir>]
 *        writes a recovery copy of the map's data key to <file>, wrapped
 *        under a secret you choose and keep (at least 12 characters):
 *        with the copy and the secret, the map and its backups open on
 *        another machine. The file must be outside the map's folder; keep
 *        it apart from the map. Offered when a map is set up.
 *   restore --file <file> [--keys <dir>]
 *        reads a recovery copy with its secret, and keeps its data key in
 *        this machine's keys folder, under this machine's root key.
 *   status --data <dir> [--keys <dir>]
 *        where the map's keys are: never a key.
 *
 * The secret is read from ARCHIPELAGO_RECOVERY_SECRET, else asked for on
 * the terminal. The keys folder is `<home>/keys` unless --keys names one;
 * the root key is the system's key store's, or ARCHIPELAGO_ROOT_KEY.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { keysDir, openChain, restoreRecovery, rootKey, ROOT_PLACES, writeRecovery } from "../plugins/vault/keys.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { data: { type: "string" }, out: { type: "string" }, file: { type: "string" }, keys: { type: "string" } },
});
const verb = positionals[0];
const keys = values.keys ? resolve(values.keys) : keysDir();

async function secret(again: boolean): Promise<string> {
  if (process.env.ARCHIPELAGO_RECOVERY_SECRET) return process.env.ARCHIPELAGO_RECOVERY_SECRET;
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    const s = await rl.question("Recovery secret (at least 12 characters, kept by you, never with the map): ");
    if (again && (await rl.question("Again: ")) !== s) throw new Error("the two didn't match");
    return s;
  } finally {
    rl.close();
  }
}

function fail(message: string): never {
  console.error(`refused: ${message}`);
  process.exit(1);
}

try {
  switch (verb) {
    case "recovery": {
      if (!values.data || !values.out) fail("recovery --data <the map's folder> --out <a file outside it>");
      const data = resolve(values.data);
      const chain = openChain({ data, keys, root: rootKey({ keys, make: false }), create: false });
      const out = resolve(values.out);
      const r = writeRecovery(chain, data, await secret(true), out);
      // The keys file says when, so the map's page can.
      const file = join(keys, `${chain.map}.json`);
      const k = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
      writeFileSync(file, JSON.stringify({ ...k, recovery: r.made }, null, 2) + "\n", { mode: 0o600 });
      console.log(`recovery copy of map ${chain.map}'s data key (version ${r.version}) written to ${out}. Keep it, and its secret, apart from the map.`);
      break;
    }
    case "restore": {
      if (!values.file) fail("restore --file <a recovery copy>");
      const got = restoreRecovery(resolve(values.file), await secret(false), keys, rootKey({ keys }));
      console.log(`map ${got.map}'s data key (version ${got.version}) is in ${keys}: the map opens on this machine.`);
      break;
    }
    case "status": {
      if (!values.data) fail("status --data <the map's folder>");
      const root = rootKey({ keys, make: false });
      const chain = openChain({ data: resolve(values.data), keys, root, create: false });
      const k = JSON.parse(readFileSync(join(keys, `${chain.map}.json`), "utf8")) as { recovery?: string };
      console.log(`map ${chain.map}: encrypted at rest; root key in ${ROOT_PLACES[root.place]}; data key version ${chain.version} in ${keys}; ${k.recovery ? `recovery copy written ${k.recovery}` : "no recovery copy yet"}`);
      break;
    }
    default:
      console.log("npm run vault -- recovery --data <dir> --out <file> | restore --file <file> | status --data <dir>   [--keys <dir>]");
      if (verb) process.exit(1);
  }
} catch (err) {
  fail((err as Error).message);
}
