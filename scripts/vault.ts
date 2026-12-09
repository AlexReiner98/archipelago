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
 *   migrate --data <dir> [--keys <dir>]
 *        moves a map kept in SQLite files (in clear, or encrypted) into its
 *        Postgres database, encrypted at rest, with its server stopped:
 *        each store's rows moved, checked by history.verify against the
 *        old, then the SQLite files kept in <dir>/sqlite until you delete
 *        them (plugins/vault/migrate.ts). Stopped anywhere, run it again.
 *   backup --data <dir> --out <file> [--keys <dir>]
 *        a consistent copy of the map's database, encrypted with the map's
 *        backup key, with its server stopped (plugins/vault/db.ts). It holds
 *        no key: it restores only where the map's data key is.
 *   restore-backup --file <file> --data <dir> [--keys <dir>]
 *        puts a backup back as the map's database (<dir>/postgres, which
 *        must be empty: move the old one away first), with its server
 *        stopped.
 *
 * The secret is read from ARCHIPELAGO_RECOVERY_SECRET, else asked for on
 * the terminal without being shown (hidden.ts). The keys folder is `<home>/keys` unless --keys names one;
 * the root key is the system's key store's, or ARCHIPELAGO_ROOT_KEY.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { keysDir, openChain, restoreRecovery, rootKey, ROOT_PLACES, writeRecovery } from "../plugins/vault/keys.ts";
import { migrate } from "../plugins/vault/migrate.ts";
import { backup, backupKey, dbKey, openMap, restore } from "../plugins/vault/db.ts";
import { DATABASE } from "../plugins/vault/index.ts";
import { folderState } from "../plugins/vault/pgfs.ts";
import { hiddenReader } from "./hidden.ts";
import { servers } from "./maps.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { data: { type: "string" }, out: { type: "string" }, file: { type: "string" }, keys: { type: "string" } },
});
const verb = positionals[0];
const keys = values.keys ? resolve(values.keys) : keysDir();

async function secret(again: boolean): Promise<string> {
  if (process.env.ARCHIPELAGO_RECOVERY_SECRET) return process.env.ARCHIPELAGO_RECOVERY_SECRET;
  // Never echoed: what is typed stays off the screen and out of its scrollback.
  const ask = hiddenReader(process.stdin, process.stderr);
  const s = await ask("Recovery secret (at least 12 characters, kept by you, never with the map; not shown as you type): ");
  if (again && (await ask("Again: ")) !== s) throw new Error("the two didn't match");
  return s;
}

/** The server serving a data folder, in words; none, undefined. */
function servedBy(data: string): string | undefined {
  const s = servers().find((x) => x.running && resolve(x.data) === data);
  return s ? `map ${s.map} in ${data} is served by pid ${s.pid}${s.port ? ` on port ${s.port}` : ""}` : undefined;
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
      const state = folderState(join(resolve(values.data), DATABASE));
      const database = state === "encrypted" ? "its database encrypted at rest" : state === "empty" ? "no database yet" : "its database in clear (move it: npm run vault -- migrate)";
      console.log(`map ${chain.map}: ${database}; root key in ${ROOT_PLACES[root.place]}; data key version ${chain.version} in ${keys}; ${k.recovery ? `recovery copy written ${k.recovery}` : "no recovery copy yet"}`);
      break;
    }
    case "migrate": {
      if (!values.data) fail("migrate --data <the map's folder>, with its server stopped");
      const data = resolve(values.data);
      // A server serving this folder holds its stores: the move waits for it to stop.
      const busy = () => servedBy(data);
      const done = await migrate({ data, keys, root: rootKey({ keys }), busy, say: (l) => console.log(l) });
      console.log(
        `${done.finished ? "finished" : "moved"}: map ${done.map} is encrypted at rest (${done.checked.sets} sets, ${done.checked.items} items, ${done.checked.differ} differing, as before). ` +
          `The SQLite files are kept in ${done.kept} until you delete them${done.keptInClear ? " (they hold the map in clear: delete them once the map is as you expect)" : ""}. Keep a recovery copy: npm run vault -- recovery --data ${data} --out <a file outside the map>`,
      );
      break;
    }
    case "backup": {
      if (!values.data || !values.out) fail("backup --data <the map's folder> --out <a file outside it>, with its server stopped");
      const data = resolve(values.data);
      const out = resolve(values.out);
      const busy = servedBy(data);
      if (busy) fail(`${busy}; stop it first (a backup reads the database the server holds)`);
      const chain = openChain({ data, keys, root: rootKey({ keys, make: false }), create: false });
      const db = await openMap(join(data, DATABASE), dbKey(chain.dataKey, chain.map));
      try {
        const h = await backup(db, out, backupKey(chain.dataKey, chain.map), { map: chain.map, key: chain.version });
        console.log(`backup of map ${h.map} written to ${out} (${h.bytes} bytes of database, encrypted). It opens only where this map's data key is: keep a recovery copy apart from it.`);
      } finally {
        await db.close();
        chain.dataKey.fill(0);
      }
      break;
    }
    case "restore-backup": {
      if (!values.file || !values.data) fail("restore-backup --file <a backup> --data <the map's folder>, with its server stopped");
      const data = resolve(values.data);
      const busy = servedBy(data);
      if (busy) fail(`${busy}; stop it first`);
      const chain = openChain({ data, keys, root: rootKey({ keys, make: false }), create: false });
      const db = await restore(resolve(values.file), join(data, DATABASE), { backup: backupKey(chain.dataKey, chain.map), db: dbKey(chain.dataKey, chain.map) }, chain.map);
      await db.close();
      chain.dataKey.fill(0);
      console.log(`map ${chain.map}'s database restored from ${values.file} into ${join(data, DATABASE)}.`);
      break;
    }
    default:
      console.log("npm run vault -- recovery --data <dir> --out <file> | restore --file <file> | status --data <dir> | migrate --data <dir> | backup --data <dir> --out <file> | restore-backup --file <file> --data <dir>   [--keys <dir>]");
      if (verb) process.exit(1);
  }
} catch (err) {
  fail((err as Error).message);
}
