# vault

The map's keys ([spec](../../spec/vault.md), edition 15): every store in the
map's data folder encrypted at rest, and each item's content sealed in the
journal with a key of its own, so it can be forgotten
(`history.forget`, [history](../history/README.md)).

| Provides | Gives |
|---|---|
| `vault.store` | A store's key, derived from the map's data key (HKDF, `storeInfo`), given to the first plugin that names the store and refused to any other; `about()`, where the keys are |
| `vault.seal` | Seals values with their item's key (AES-256-GCM, `aad`), making the key the first time; opens them: the value, its digest where the key is forgotten, or `broken` |
| `vault.forgotten` | Which keys are forgotten: `has`, `since` (tombstones in order), `watch` |
| `vault.forget` | Destroys keys and writes tombstones in one transaction (`secure_delete`, the WAL truncated after); given to `history` alone, the provider of `history.forget` |

## The key chain

```
root key     the system's key store (keys.ts), never in a data folder
 └ data key  one per map, random, wrapped by the root key: <keys>/<map>.json
    ├ store keys  HKDF-SHA256(data key, storeInfo(map, store))
    └ item keys   random, wrapped by the data key, in vault.sqlite
```

- **The root key.** Windows: a DPAPI blob bound to the person's sign-in,
  `<keys>/root.dpapi` (made through PowerShell's `ProtectedData`, which
  opens only for that person on that machine). macOS: the Keychain
  (`security`, service `archipelago`). Linux: the Secret Service
  (`secret-tool`). `ARCHIPELAGO_ROOT_KEY` (64 hex digits) for a server with
  none, and `config.root` for a host that gives its own. Without any, the
  vault refuses to start, saying so.
- **The keys folder** is `<home>/keys` (`ARCHIPELAGO_HOME`, default
  `~/.archipelago`), or `config.keys`. It is refused inside the data folder:
  no copy or backup of a map carries its key.
- **The data folder** says which key opens it, in clear and nothing else:
  `vault.json`, `{ map, key }`. A folder that holds a store in clear and no
  `vault.json` (a map written before this edition) is **kept in clear**:
  served as it is, no key made, the journal not sealed, and
  `about().migrate` gives the command that moves it (below).
- **In memory** (no `config.data`): a random id and data key, nothing kept.

## Recovery

The data key never travels in a backup, so a backup opens only where its
key is. `npm run vault -- recovery --data <map folder> --out <file>` writes
the data key wrapped under a secret the person keeps (scrypt, at least 12
characters), outside the map; `npm run vault -- restore --file <file>`
keeps it on another machine under that machine's root key. A new map says
so on its first start, and the top bar says "No recovery copy" until a copy
is written.

## Moving a map kept in clear

`npm run vault -- migrate --data <map folder>` ([migrate.ts](migrate.ts)),
with the map's server stopped (refused while one serves the folder): each
store copied encrypted into `<map folder>/migrating/` with a new data key,
the exchange's journal sealed a record a line (read and written a piece at
a time, so a journal of any size moves), checked against the old as
`history.verify` does, then switched in: the old files and their
write-ahead logs deleted. Stopped before its copies are whole it starts
again; after, it finishes; while `migrating/` is there the map doesn't
open. The journal's content is sealed per item by the history plugin on
the next start ([upgrade.ts](../history/upgrade.ts)). Run it once per map,
then write a recovery copy.

## Stores at rest

Each store plugin has an `at-rest.ts` entry, the same plugin injecting
`vault.store` too (`atRest`), which the server's tree loads: graph,
history (also `vault.seal` and `types.read`, to seal its journal), schema,
sync and exchange. Its plain entry, which injects neither, keeps its store
plain: in memory, a test. SQLite stores open through
[runtime/sqlite.ts](../../runtime/sqlite.ts) with `storePragmas`; the
exchange's journal is written as sealed records (records.ts).

## Seen working

`vault-status.keys` (status.ts, its own entry: the vault starts before the
action plugin) says where the keys are, never a key. The page
([view.ts](view.ts)) shows a fact at the end of the top bar: "Encrypted",
ticked; "No recovery copy", tinted, until one is written; "In clear", in the
failed colour, when a map waits to be moved. A click opens the vault's page
in the Plugins view, where a section "Keys" (a fill of `docs.page`) says the
root key's place, the data key's version, each store and its plugin,
whether a recovery copy was written and how to write one, and for a map in
clear the command that moves it.

Tests: `test/vault.test.ts`, `test/migrate.test.ts`. Node only, but view.ts.
