# vault

The map's keys ([spec](../../spec/vault.md), edition 15): the map's
Postgres database and every file beside it encrypted at rest, and each
item's content sealed in the journal with a key of its own, so it can be
forgotten (`history.forget`, [history](../history/README.md)).

| Provides | Gives |
|---|---|
| `vault.store` | A file store's key (the map's database is opened with its own key by the vault, below), derived from the map's data key (HKDF, `storeInfo`), given to the first plugin that names the store and refused to any other; `about()`, where the keys are |
| `vault.seal` | Seals values with their item's key (AES-256-GCM, `aad`), making the key the first time; opens them: the value, its digest where the key is forgotten, or `broken` |
| `vault.forgotten` | Which keys are forgotten: `has`, `since` (tombstones in order), `watch` |
| `vault.forget` | Destroys keys and writes tombstones in one transaction (`secure_delete`, the WAL truncated after); given to `history` alone, the provider of `history.forget` |

## The key chain

```
root key     the system's key store (keys.ts), never in a data folder
 └ data key  one per map, random, wrapped by the root key: <keys>/<map>.json
    ├ database key  HKDF-SHA256(data key, storeInfo(map, "postgres")): db.ts dbKey
    ├ backup key    the same, for "backup": db.ts backupKey
    ├ store keys    the same, for a file store (vault.sqlite, exchange.jsonl)
    └ item keys     random, wrapped by the data key, in vault.sqlite
```

- **The root key.** Windows: a DPAPI blob bound to the person's sign-in,
  `<keys>/root.dpapi` (made through PowerShell's `ProtectedData`, which
  opens only for that person on that machine). macOS: the Keychain
  (`security`, service `archipelago`). Linux: the Secret Service
  (`secret-tool`). `ARCHIPELAGO_ROOT_KEY` (64 hex digits) for a server with
  none, and `config.root` for a host that gives its own. Without any, the
  vault refuses to start, saying so. The first start makes it holding
  `<keys>/root.lock` and reads again inside, so servers that start at once
  all end with the one key; a lock older than a minute is taken as left
  behind.
- **The keys folder** is `<home>/keys` (`ARCHIPELAGO_HOME`, default
  `~/.archipelago`), or `config.keys`. It is refused inside the data folder:
  no copy or backup of a map carries its key.
- **The data folder** says which key opens it, in clear and nothing else:
  `vault.json`, `{ map, key }`. A folder whose map is still in SQLite files
  (its `graph.sqlite`) and whose database is empty is refused, with the
  command that moves it (below): served, it would look empty.
- **In memory** (no `config.data`): a random id and data key, nothing kept.

## Recovery

The data key never travels in a backup, so a backup opens only where its
key is. `npm run vault -- recovery --data <map folder> --out <file>` writes
the data key wrapped under a secret the person keeps (scrypt, at least 12
characters), outside the map; `npm run vault -- restore --file <file>`
keeps it on another machine under that machine's root key. The secret typed
at either is never shown (scripts/hidden.ts). A new map says
so on its first start, and the top bar says "No recovery copy" until a copy
is written.

## The map's database, encrypted at rest

The map's Postgres database (`<data>/postgres`, PGlite in this process)
runs on [pgfs.ts](pgfs.ts), a filesystem that keeps every file of it,
write-ahead log included, as AES-256-GCM blocks of 8192 bytes, a key per
file from the database key, each block bound to its file and place. A
folder opened with another map's key is refused before Postgres starts,
one in clear given a key is refused with the move's command, and one
encrypted opened with none is refused (`refuseWithoutKey`). The vault gives
runtime/store.ts the folder's filesystem while it runs (`unlock`), so the
graph, the journal and every other store open their schemas as ever and
never hold the key. On a server, the database's encryption is the host's,
with the firm's key (spec, Stores).

[db.ts](db.ts) opens an encrypted map's database for the vault's commands
(`openMap`, with the lean settings every map's Postgres runs with,
runtime/store.ts `LEAN`), and makes and restores **backups**: a consistent copy (a
checkpoint, then the database copied while no query runs), encrypted a
chunk at a time with the backup key, its first line saying which map and
when, nothing else in clear; a restore goes into an empty folder and opens
before it takes the database's place.

```
npm run vault -- backup --data <map folder> --out <file>          (server stopped)
npm run vault -- restore-backup --file <file> --data <map folder> (server stopped; <map folder>/postgres empty)
```

The item keys stay in `vault.sqlite`, apart from the database and its
backups, where a forgotten key is zeroed on the disk at once (spec, The
vault, says why it isn't a Postgres table).

## Moving a map kept in SQLite

`npm run vault -- migrate --data <map folder>` ([migrate.ts](migrate.ts)),
with the map's server stopped (refused while one serves the folder): each
SQLite store (in clear, or encrypted) checked as `history.verify` does,
a sealed journal's values opened with the map's keys before they are compared;
the database built in `<map folder>/migrating/postgres`, encrypted; each
store's rows moved into its schema by its plugin's mover (`fromSqlite` in
`plugins/<plugin>/move.ts`; the graph's is in migrate.ts), a store without
one refused by name; the exchange's journal moved in by its plugin's
`fromFile` where it gives one, else kept a file (sealed a record a line if
it was in clear); a map in clear given its chain and its `vault.sqlite`; then `history.verify`
run by the plugins on the moved database must give what it gave before,
else the copy is dropped. Then the database takes its place and the
SQLite files go, as they are, to `<map folder>/sqlite/`, kept until the
person deletes them. Stopped before its copy is whole it starts again;
after, it finishes; while `migrating/` is there the map doesn't open.

## Stores at rest

Each store plugin has an `at-rest.ts` entry, the same plugin injecting
`vault.store` too (`atRest`), which the server's tree loads, so it starts
after the vault, once the database's key is given. Its plain entry, which
injects neither, keeps its store in memory: a test. A file store (the
exchange's journal) is written as sealed records (records.ts) with its
store key.

## Seen working

`vault-status.keys` (status.ts, its own entry: the vault starts before the
action plugin) says where the keys are, never a key. The page
([view.ts](view.ts)) shows a fact at the end of the top bar: "Encrypted",
ticked; "No recovery copy", tinted, until one is written; "Not encrypted",
in the failed colour, when a map waits to be moved. A click opens the
vault's page in the Plugins view, where a section "Keys" (a fill of
`docs.page`) says where the root key is kept, whether a recovery copy was
made and how to make one, and for a map in clear the command that moves
it.

Tests: `test/vault.test.ts`, `test/vault-db.test.ts` (the database at rest,
backups), `test/migrate.test.ts` (the move from SQLite). Node only, but
view.ts.
