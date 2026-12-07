# vault

Content is sealed per item, so an item can be forgotten while the change
set log stays add-only, and every store of a map is encrypted at rest.
Edition 15, proposed. Types: [vault.ts](vault.ts).

The log is the truth ([changeset](changeset.md)): the journal keeps every
change set, its facts and inverse whole, and a retraction names the value
it removes. Without more, removing an item leaves everything it said in
the journal, its checkpoints, its snapshots and every backup of them. This
edition seals that content with a key per item, kept apart from the log,
so destroying the key forgets the item everywhere the log is kept, while
every entry stays where it was and replay and verify still pass.

Under that, the map's database (one Postgres database a map, each plugin's
store a schema in it: the graph, the journal, schema, sync, any plugin's
own) is encrypted as a whole with a key of the map's, and so is every file
beside it, so a copied folder, a stolen disk or a backup gives up nothing
without it ("Encryption at rest", below). The two
layers do different work: the map's key protects everything at once, and
a backup opens with it; an item's key is what lets one item be erased even
from a backup. Both hang from one root key.

It takes the old core's design, which was live (sealed values, digests, a
key vault, forgetting by destroying the key), and fits it to this one's
shape: a journal that is a stage after the store, a graph that stays
plaintext, and retractions that carry their value. Where it departs, it
says so (below, "Departures").

## Capabilities

| Key | Gives |
|---|---|
| `vault.seal` (15) | Seal values with their item's key, made with them; open them |
| `vault.forget` (15) | Destroy keys for real (the forget's provider only, and the exchange's from edition 17) |
| `vault.forgotten` (15) | Which keys are gone, in order and live |
| `vault.store` (15) | A file store's key, to keep it encrypted at rest; where the keys are (`about`), never a key. The map's database is opened with its key by the vault itself (Stores) |
| `graph.forget` (15) | Forgotten values out of the sets the graph keeps ([graph](graph.md)) |

## What is sealed, and with which key

Each item has its own 256-bit key, made the first time something of it is
sealed. A link is an item, so it has its own. A change set with a reason
or a basis has one too, under its id.

**Sealed**, with the key of the id the value sits under:

- every field value of an item that is someone's words or figures: `title`,
  `note`, and every field whose declared kind is `text`, `number`, `date`
  or `json`;
- every field not declared at all (anything not known to be structure is
  sealed);
- a link's own fields, with the link's key;
- a change set's `reason` and `authority.basis`, with the change set's key.

**Clear**: what routes, orders, links and verifies without a key.

- every id, every field name, every op;
- `type`, a link's `from` and `to`, the forget's mark `forgotten`
  (`CLEAR_FIELDS`);
- fields of kind `id`, `choice` (a status among them) and `boolean`
  (`CLEAR_KINDS`);
- the whole header but `reason` and `authority.basis`: actor, authority's
  `of`, plugin, action, time, `undoes`, run.

Which fields are sealed is decided once, when a value is written, from the
item's type as `types.read` has it then (`sealable`). A sealed value says
it is one, so nothing that reads the log needs the schema, and a field
whose kind changes later keeps what was sealed sealed.

## The sealed form

```json
["+", "i_k3", "title", { "$k": 1, "$n": "<nonce>", "$c": "<ciphertext+tag>" }]
```

- **AES-256-GCM**, a 12-byte random nonce (`$n`) and the 16-byte tag after
  the ciphertext (`$c`), both base64url. `$k` is the key's version: 1 until
  keys rotate, which this edition doesn't do.
- **Bound to its place.** The additional data is
  `archipelago-seal\0<map>\0<id>\0<field>` (`aad`): the map the key was
  made on (the vault's own id for itself, not a map's name), the id the key
  is for, and the field (`reason` or `authority.basis` for a header). A
  value moved to another item, field or map doesn't open.
- **The plaintext is the value's JSON**, compressed first (raw deflate,
  behind a zero byte) when it is `SQUEEZE_FROM` bytes or more and that
  makes it smaller. Sealed bytes don't compress; JSON never begins with a
  zero byte.
- An object with exactly the keys `$k`, `$n`, `$c` is a sealed value, and
  one with exactly `$h` is a digest. A field value of either shape is
  someone's data: it is sealed, so it is never read as one.

## The digest form

```json
["+", "i_k3", "title", { "$h": "9f2c…41aa" }]
```

`$h` is the hex SHA-256 of the nonce's bytes then the ciphertext-and-tag
bytes. Every sealed value has its digest from the moment it is sealed. A
forget replaces each sealed value under the forgotten key by its digest:
the one change ever made to a stored fact, made only by a forget.

## A retraction names the sealed value

The graph is plaintext, and the journal is the stage after it: it seals
each committed set before writing it. A retraction is written with **the
very sealed form of the assertion it removes**, the field's sealed value
in the journal now, not sealed again. So:

- the retraction and the assertion it takes back are the same bytes, and
  have the same digest before a forget and after it;
- `inverse()` is unchanged, and still needs nothing from the graph: the
  inverse of a sealed set is the same sealed values with the ops flipped;
- replay without a key still pairs every retraction with its assertion
  (by equal sealed form, or equal digest), so it removes what it removed.

The journal keeps each sealed field's sealed value now (a projection of
itself, which replay rebuilds), so it never reads the graph to find it. An
assertion is sealed fresh, with a new nonce, every time, an undo's too.

## Where it is sealed

- **The journal at rest**: entries (facts, inverse, header), checkpoints
  (each item's sealed fields, with that item's key) and snapshots (their
  net facts keep the entries' sealed forms). The layout of the journal
  changes, so a journal says which it is (`LAYOUT`), and one sealed never
  opens as one that isn't.
- **Not the graph**: its tables are the projection, not sealed (the
  database is encrypted at rest as a whole), so every
  read of the map stays as fast and as simple as it is. Its last kept sets
  (`graph.since`, for watchers) are plaintext too, and a forget reaches
  them (`graph.forget`).
- **Not what is passed**: `graph.commit`, `graph.read` and `graph.watch`
  carry plaintext change sets, as edition 1 fixed. A sealed value leaves
  the journal only opened for its reader (`history.list`, `since`, `get`,
  `at`, `diff`), where a forgotten value reads as its digest.

Sealing is for forgetting. The graph's tables hold the map as it is now
in clear inside the database, and the database is encrypted at rest as a
whole (below).

## The vault

- **Keys outside the log, and outside the map's database.** One row per
  key: `(id, version, wrapped, made)`, in a store of the vault's own beside
  the map (`vault.sqlite`), never in the map's database or its backups, so
  a backup of the map holds no item key and a forget reaches every backup
  of the log at once; the vault's own backups can be kept for less time.
  It stays a SQLite file, encrypted with its store key, when the map's
  stores moved to Postgres (5 Dec 2026), for one reason: a forgotten key
  must be gone from the disk when the forget returns, and SQLite zeroes
  what it deletes (`secure_delete`, its write-ahead log truncated after),
  while Postgres keeps a deleted row's bytes in its page until a vacuum
  and in its write-ahead log until the segment is reused, with nothing to
  zero them. Hosted, where many servers serve one map, the same store
  becomes the host's key service (step 5): apart from the database, with
  real deletion.
- **Wrapped.** Each item's key is stored wrapped (AES-256-GCM, its own
  nonce, the additional data `<map>\0<id>\0<version>`) with the map's
  **data key** (below), and the vault's store is itself encrypted at rest
  with its store key. The keys are in the chain "Keys", below.
- **Keys made with what they seal.** `vault.seal` makes a key the first
  time an id is sealed, and the journal writes a set only once its keys
  are kept. An unwrapped key may be cached in memory while the vault runs.
- **Forgotten keys are gone for real.** `vault.forget` deletes every
  version of a key and writes its tombstone (the id and when, nothing
  else) in one transaction, on a store that zeroes what it deletes (SQLite
  `secure_delete`, its write-ahead log truncated after). A tombstone is
  kept for good. Sealing for a forgotten id is refused (`vault.forgotten`),
  so nothing is written to a forgotten item again.
- **Opening.** `vault.open` gives each value, or its digest where its key
  is forgotten, or says `broken` where the key is there and doesn't open
  it (changed after it was sealed, or moved). A broken value is never read
  as a value: a reader of the log is shown its digest, and
  `history.verify` names it `broken`.

`vault.forget` is given only to the provider of `history.forget`, as
`graph.commit` is given only to the action plugin. Edition 17 gives it to
the exchange too, for one kind of key: a run's, `run:<run>`, which seals
that run's events on the exchange ([exchange](exchange.md), "Sealed per
run"), destroyed by `exchange.forget` on a person's word.

## Encryption at rest

### Keys

```
root key      outside the data folder: the system's key store, or the host's key service
 └ data key   one per map, random, kept wrapped by the root key, beside it, never in a backup
    ├ database key  the map's database: HKDF-SHA256(data key, "archipelago-store\0<map>\0postgres")
    ├ backup key    the map's backups: the same, for "backup"
    ├ store key     per file store: the same, for the store's file (vault.sqlite, exchange.jsonl)
    └ item key      per item, link or change set: random, wrapped by the data key (the vault)
```

- **The root key** is never in the data folder, the map's folder or any
  backup of them. Locally it is in the system's key store (Windows'
  credential store under the person's sign-in, macOS Keychain, the Secret
  Service on Linux), or `ARCHIPELAGO_ROOT_KEY` for a server with none.
  Hosted, it is a key in the host's key service, one per firm, which a
  firm may hold in its own (its key, revoked, stops the map opening).
- **The data key** is a map's: made with it, kept wrapped by the root key
  in the keys folder beside it (`<home>/keys/<map>.json`, with its
  version), outside every data folder; Windows keeps the root key there
  too, as a blob only the person's sign-in opens (DPAPI). It never travels in a backup,
  so destroying it (and its recovery copy) makes the map and every backup
  of it unreadable: the end of a map, or of a firm's contract, is one
  deletion that reaches every copy.
- **The database key, the backup key and a store key** are derived from
  the data key and a name, so no two share one and each opens nothing
  else. The vault opens the database with its key itself; it gives a file
  store's key (`vault.store`) to the plugin that owns the file.
- **Rotating the root key** wraps the data key again; nothing else is
  rewritten. **Rotating the data key** writes the database again under the
  new database key (a backup restored into a new folder: Stores, Backups),
  re-encrypts each file store, and wraps every item key again.
- **Recovery.** Because the data key is not in a backup, a backup opens
  only where its key is. A person or firm that wants to restore elsewhere
  keeps a recovery copy of the data key, wrapped under a recovery secret
  of their own, outside the map; erasing the map erases that copy too.

### Stores

A map is one Postgres database (runtime/store.ts), each plugin's store a
schema in it. How it is encrypted at rest depends on where it runs, and
the strongest that works there is taken (decided 5 Dec 2026, below):

- **A map on this machine** (PGlite in its data folder, `<data>/postgres`,
  on Windows, macOS and Linux alike) is encrypted by the filesystem PGlite
  runs on (plugins/vault/pgfs.ts): every file of the database, its
  write-ahead log included, is kept as a header and blocks of 8192 bytes
  (Postgres's page), each AES-256-GCM with a key of the file's own
  (HKDF-SHA256 of the database key with the file's random id, kept in its
  header), a fresh random nonce at every write, and the file's id and the
  block's number as additional data, so a block changed, or moved within
  or between files, doesn't open. The header carries a check of the
  database key (an HMAC of the file's id), so a folder opened with another
  map's key is refused before Postgres starts, with words; one opened with
  none is refused too (store.ts, `refuseWithoutKey`), and one in clear
  given a key is refused with the command that moves it. Nothing reaches
  the disk in clear but the names of the files and folders, their sizes
  and times: which tables a map has and roughly how big, not what they
  hold.
- **A map on a server** (`url`): Postgres's own transparent data
  encryption where the host runs our Postgres (Percona's TDE extension, its
  principal key in the firm's key service through KMIP or Vault), else the
  host's encryption of the database's disks and backups with **the firm's
  own key** in the host's key service (a customer-managed key: one per
  firm, which the firm or the host revokes to stop the map opening, and
  its backups with it). Either way the key is the firm's and revocable;
  the vault holds the item keys apart, as locally. Not built yet: which
  key service, and binding a server's database to its map's chain (a
  check the vault writes in it, so another map's chain is refused, as
  pgfs.ts's check does locally) come with step 5.
- **Any other file** a plugin keeps in the data folder (an append-only
  log such as the exchange's) is written as sealed records, one a line:
  `{ "$n", "$c" }`, AES-256-GCM with the store key, the additional data
  `archipelago-record\0<store>`. Nothing in a data folder is written in
  clear but the database's file names, each file store's name and the
  version of its key, and `vault.json`: the vault's id and its data key's
  version, which say which key opens the folder.
- **The vault's own store**, `vault.sqlite`, stays a SQLite file apart from
  the database, encrypted with its store key in the SQLCipher 4 format
  (The vault, above, says why).
- **A plugin opens the map's database through runtime/store.ts**, which
  the vault gives the database key while it runs (the folder's filesystem,
  `unlock`); a plugin never holds the key. A plugin that writes content
  into the data folder any other way breaks this contract, as one that
  writes past the action plugin does.
- **Not covered**: the server's memory while it runs (it must open the
  map to serve it); a server's host while it runs (it holds the keys to
  serve); files the map writes for agents into people's own folders
  (skills, memory, hooks), which agents read as they are; and the server's
  own output, which carries ids and never content.

**Why not one way for both** (weighed 5 Dec 2026):

| | Local (PGlite, Windows too) | Hosted, our Postgres | Hosted, managed Postgres |
|---|---|---|---|
| Percona TDE | no: a Linux build of Postgres 17 (Percona's), not PGlite's WebAssembly | yes, the strongest there | no: the provider runs its own build |
| PGlite's storage encrypted (pgfs.ts) | **yes**: every file, WAL included, keyed from the chain | no: not PGlite | no |
| The host's disk encryption, the firm's key | BitLocker or FileVault guard a stolen laptop, but not a copied folder or a backup, and not with the map's key | yes, under Percona TDE | **yes**: the only layer there, per firm, revocable |

So: pgfs.ts locally, keyed from the vault's chain; Percona TDE with the
firm's key where we run Postgres; the host's encryption with the firm's
key where we don't.

### Backups

- **A backup** is a consistent copy of the map's database (a checkpoint,
  then the database copied while no query runs), encrypted a chunk of a
  MiB at a time (gzipped first) with the map's backup key: AES-256-GCM, a fresh nonce a
  chunk, bound to the map and the chunk's place, the last chunk marked, so
  a copy cut short, changed or another map's doesn't restore. Its first
  line says, in clear, which map and when; nothing else, not even its
  files' names. It holds no key: it restores only where the map's data
  key is, so destroying the data key and its recovery copy ends every
  backup too. `npm run vault -- backup --data <map folder> --out <file>`,
  with the server stopped (plugins/vault/db.ts).
- **A restore** puts a backup into an empty folder, encrypted with the
  map's database key, and checks it opens before it takes the database's
  place: `npm run vault -- restore-backup --file <file> --data <map folder>`.
  Nothing is overwritten: the old database is moved away by hand first.
- **Point in time, on a server**: where the host offers WAL archiving,
  the map's database is backed up continuously (a base backup and its
  archived WAL, by the host's tools or pgBackRest, encrypted with the
  firm's key), and restored to any moment the archive covers, the
  journal's seq telling which change set was last. That is the host's,
  not this plugin's; locally a backup is whole, not to a moment.
- **A backup is out of a forget's reach only for what it holds in clear
  within the map**: the graph's tables. The journal's content in it is
  sealed with item keys that are never in it, so a forget reaches it.
  How long backups are kept is open (Open questions, 1).

### Tried (3 Dec 2026, SQLite)

The SQLite stores were encrypted in the SQLCipher 4 format, through
`better-sqlite3-multiple-ciphers` (prebuilt for Windows, macOS and Linux):
no plaintext in a database or its WAL, a wrong key refused, `VACUUM INTO`
an encrypted copy, a few microseconds a row on writing. It is kept for
`vault.sqlite` and for reading a map's SQLite files when it is moved.

### Tried (5 Dec 2026, Postgres)

PGlite 0.6 runs Postgres on a filesystem of our own (its `basefs`): every
read and write of a file by position. pgfs.ts ran initdb, 20,000 rows, a
checkpoint, a close and a reopen on Windows, with no plaintext in any of
the database's 977 files, and refused the folder with another key before
Postgres started. One laptop: starting a new database 4.7 s against 2.7
(initdb, once a map), 2,000 inserts each in its own transaction 412 ms
against 425, 2,000 reads by key 775 against 352, a reopen 0.3 s.
Windows gives folders no execute bit; the filesystem reports a folder as
`0700` and a file as `0600`, as Postgres wants them.

## Forget

`history.forget { item, sets? }` (`FORGET`) is the name the spec reserves
beside `history.undo`. It is **the one change that can't be undone**: the
one exception to "any change to the map can be undone". Its provider is
the journal's.

It is refused (`vault.authority`) unless its authority is a person's
(`of: "human"`, the basis saying what they said): an agent forgets only on
a person's word. Then, in order:

1. **The forget's change set**, down the write chain like any change: it
   retracts every sealed field of the item, and of each link with the item
   at either end, and asserts `["+", item, "forgotten", true]`. Ids, type,
   clear fields and links' ends stay: that something of that type existed
   and was linked, not what it said. Its reason is the person's, sealed
   with its own key like any reason.
2. **The keys**: `vault.forget` the item's, each of those links', and
   each change set in `sets`.
3. **Every sealed value under those keys becomes its digest**: in the
   journal's entries (facts, inverses, `reason`, `authority.basis`), its
   checkpoints and snapshots; and in the sets the graph keeps
   (`graph.forget`, given the journal's digest of each value).

The log says forgotten at step 1, so the rest follows from it: on load,
the provider finishes step 2 for any item marked `forgotten` whose keys
aren't tombstoned, and every holder of sealed values digests what
`vault.forgotten` lists that it still holds. A crash anywhere leaves a
forget that completes on the next start.

**Reasons that name it.** A change set's reason or basis is sealed with
the set's own key, not the item's, so a forget leaves why each change was
made. The provider offers the person the sets whose reason or basis names
the item (its id or its title, a page at a time), and only those they
choose go with it (`sets`). Nothing is forgotten with an item without the
person choosing it.

**After a forget:**

- an undo whose inverse holds a forgotten value (a digest, or a value
  whose key is gone) is refused with `vault.forgotten`, naming the items
  and fields; the forget's own set is one of these. An undo of a change to
  the item's clear fields alone still applies;
- a change set that writes a sealed field of a forgotten item is refused
  with `vault.forgotten` (sealing refuses it, before the journal writes);
- reading the log (`history.at`, `diff`, `list`) gives each forgotten
  value as its digest, which a view shows as forgotten.

## Replay and verify

Replay applies sealed values and digests as they are, comparing a
retraction with the field by sealed form or digest, never by plaintext; it
needs no key. A forget's set retracts every sealed field of the item, so
after it replay leaves those fields empty, as the graph has them.

`history.verify` replays the log, opens what is left with the vault (one
unwrap per key), and compares each item with the graph:

- a digest, or a sealed value whose key is forgotten, counts as the field
  removed;
- a broken value is a difference, named `broken` in its example;
- else it compares as before. A forgotten item still verifies.

## Sync and export

A sealed value never travels sealed in this edition, and no key leaves
its vault: a map is sent its peer's log **opened** (`history.since`,
read by the sync plugin for the peer), over the peer's own channel, and
seals what it takes with its own keys as its journal writes it. So each
map's journal and vault are its own, and a forget on one destroys keys
only there.

- **A forget syncs.** A set made by `history.forget` reaching a peer is not
  copied as writes: the peer runs `history.forget` for the item it pairs
  with, on the first set's authority, so the peer forgets it too. A forget
  wins over any change to the item on the other map, whatever its time.
- A value already forgotten reaches a peer as its digest; the peer writes
  nothing for it.
- **A copy outside the map is out of a forget's reach**: an export
  (interchange, plaintext by design), a file an agent was given, a skill or
  memory file the map wrote, what a peer's server read before the forget
  reached it, a backup taken off the machine. The forget says so to the
  person forgetting.

## Migration

A journal written before this edition holds plaintext. Moving one to the
sealed layout must:

- seal every sealable value in every entry, checkpoint and snapshot in
  place, keeping every seq, id and order, each retraction given the sealed
  form of the assertion it removes (or the checkpoint's or snapshot's
  value it removes, where the assertion is before them);
- seal each header's `reason` and `authority.basis` with the set's key;
- end with `history.verify` giving what it gave before (`complete`, no
  difference), and refuse to switch layout otherwise, leaving the old
  journal as it was;
- be resumable: stopped anywhere, it starts again from the old journal.

**A map kept in SQLite files** (the graph, the journal, schema, sync; in
clear, or encrypted with their store keys) moves into its Postgres
database with `npm run vault -- migrate --data <folder>`, its server
stopped (plugins/vault/migrate.ts):

1. Each store's write-ahead log folded in, and the log checked against
   the graph as `history.verify` does.
2. The map's chain read, or for a map in clear made; the database built in
   `<folder>/migrating/postgres`, encrypted with the database key. Each
   store's rows moved into its schema by its plugin's mover (`fromSqlite`
   in `plugins/<plugin>/move.ts`, the graph's in migrate.ts), keeping
   every seq, id and order; a store whose plugin gives none is refused by
   name and nothing moves. `vault.sqlite` stays a store apart, as it is;
   a map in clear gets one. The exchange's journal moves into the database
   where its plugin gives `fromFile` (plugins/exchange/move.ts), its file
   kept with the SQLite files, its runs sealed per run opened and sealed
   with the map's vault keys, which the migration gives the mover; else it stays a file, sealed a record a line
   if it was in clear.
3. `history.verify`, run by the map's plugins on the moved database, gives
   what step 1 gave, else the move is refused and its copy dropped (with a
   key made for it), the SQLite files as they were.
4. `migrating/READY`; then the database takes its place
   (`<folder>/postgres`) and the SQLite files go, as they are, to
   `<folder>/sqlite/`, kept until the person deletes them (a note there
   says whether they hold the map in clear). Stopped before READY it
   starts again; after, it finishes. While `migrating/` is there the map
   doesn't open, and a folder whose map is still in SQLite and whose
   database is empty is refused by the vault, with this command: served,
   it would look empty.

A journal moved in clear is sealed per item by the history plugin on its
first load, when the types that decide what is sealed are known
(plugins/history/upgrade.ts).

## Departures from the old core

- **A retraction carries its sealed value.** The old log's retraction had
  no value; this one's names it, so it names the same sealed bytes and
  `inverse()` stays a pure function of the facts.
- **No hash chain.** The old log hashed each entry over the digests of its
  sealed values, so a forget kept the chain whole. This log has no chain;
  the digest is kept for what the chain needed it for: a forgotten value
  still matches the retraction that names it.
- **The projection is not sealed, nor are the kept sets** (their files are
  encrypted at rest, as every store is). The old core
  sealed operational streams too; here the graph is a cache of the log,
  and a forget reaches it through its own set (its fields retracted) and
  `graph.forget`.
- **The vault is a store of its own**, not a table in the log's database:
  the item keys are never in the map's database or its backups, and a
  forget is made safe by its order (the log first, then keys, then
  digests), not by one transaction.
- **Keys don't travel.** The old download carried the vault, its keys
  wrapped under a one-time key. Sync opens and reseals instead; how a
  backup carries keys is step 6's.
- **The whole database is encrypted too.** The old core sealed content
  only; its projections were in clear in Postgres. Here the database is
  encrypted at rest under a key from a data key that never travels in a
  backup.
- **Fields are sealed by kind**, not by a fixed list of names: this map's
  types declare kinds (types.ts), and anything undeclared is sealed.

## Decided

The owner, 3 Dec 2026, on this edition's first draft:

1. **A forget needs a person's word**: `authority.of: "human"`, else
   `vault.authority`.
2. **A forget syncs and wins**: a peer forgets too, whatever its changes.
3. **Numbers and dates are sealed** (a salary is content).
4. **Encryption at rest comes with this edition**, for every store
   ("super important for firm data").

And on the second draft, the same day, every default it took:

5. **The root key locally** is in the system's key store.
6. **Hosted keys**: one key per firm in the host's key service, a firm's
   own key as an option; which service is step 5's.
7. **Recovery**: a recovery copy of the data key, under a secret the person
   or firm keeps, offered when the map is set up.
8. **The dependency**: every store moves from `node:sqlite` to
   `better-sqlite3-multiple-ciphers`, behind one small module of our own
   so it can be swapped. (Superseded 5 Dec 2026: the stores moved to
   Postgres; SQLite is kept for `vault.sqlite` and to read a map being
   moved.)

And on the move to Postgres, 5 Dec 2026 (issue #99):

9. **Every store moves to Postgres**, a database per map, encrypted at
   rest from the start. How, locally and hosted, is in Stores (decided in
   building, on the map as the answer to the step's open question).

## Changed while building (step 2, 3 Dec 2026)

- `storeInfo` and `recordAad` in vault.ts had NUL characters typed into the
  source as raw bytes (the file read as binary); they are escapes now, and
  the strings are the same.
- The data key is a file in the keys folder, wrapped by the root key, not
  an entry in the system's key store: the store holds the root key only.
- A data folder keeps `vault.json` in clear (above): the one thing the
  vault needs before it can derive any store's key.
- `vault.store` gives `about()` (`VaultAbout`): what a page shows of the
  keys, never a key.
- A store a plugin keeps is named by its file (`graph.sqlite`,
  `history.sqlite`, `schema.sqlite`, `sync.sqlite`, `exchange.jsonl`,
  `vault.sqlite`).

## Changed while building (step 4, 3 Dec 2026)

- **A map kept in clear is served as it is** until it is moved: a data
  folder with stores in clear and no `vault.json` gets no key, its stores
  stay in clear and the journal isn't sealed. `VaultAbout.migrate` gives
  the command that moves it; the header says "in clear" and the Plugins
  view gives the command. (Step 2 refused such a folder.)
- **The journal is sealed by the history plugin, not by the migrate
  command**: what is sealed depends on a field's kind, and the kinds are
  the types the map's plugins define, known only once they run. A type
  defined by a plugin loaded after history has its fields sealed, the
  safe side. So the migration's two parts are each whole on their own:
  every store encrypted, then the journal sealed, each checked, each
  undone if its check fails.
- **Sync**: a set whose facts are all of digests sends nothing; a
  `history.forget` set is never sent as facts, and one the peer's sync
  ran is not sent back; a `forgotten` mark is never sent; a header whose
  reason or basis was forgotten is sent as "(its reason is forgotten)";
  an item forgotten on the map a write goes to takes none. A forget whose
  set the log no longer holds (folded into a checkpoint before a first
  sync) keeps the item from the other map but doesn't forget it there.
  The sets the person chose to forget with the item (`sets`) are
  forgotten only on the map they were chosen on: the peer's copies of
  their reasons are its own sets, offered there by `history.forgetting`.
- **Export**: `node scripts/graph.ts export` opens a store encrypted at
  rest with its map's key, writes in clear by design, and says so, and
  that the copy is out of any forget's reach.
- Found while building, and fixed: a journal whose log begins at a
  checkpoint ignored its snapshots on replay, so with `keep` set the sets
  folded after the checkpoint were lost to `history.verify` (it reported
  them as differing). Older than this edition. Now the replay takes the
  folds after the checkpoint, and a fold never crosses it (history's
  README, "A log begun late gets a checkpoint"); the migration's check
  replays the same way.

## Changed while building (step 3, 3 Dec 2026)

- The offer of reasons that name the item is an action,
  `history.forgetting { item, limit?, after? }`: what a forget would take
  and leave, and `mentions`, a page of sets read at a time. A title names
  the item when it is three characters or more, case aside.
- `forgotten` is a field every type takes (`true` or absent), so the
  schema lets the forget's set through.
- A set that touches `forgotten` other than through `history.forget` is
  refused with `vault.forgotten`: the forget of an item with no sealed
  field has an inverse of clear values only, and this is what keeps its
  undo refused.
- Steps 2 and 3 run in the journal's record stage once the forget's set
  is written, and the chosen `sets` are kept in the journal before the
  commit, so a crash between finishes with them. The forget's own set is
  among those `graph.forget` digests: its retractions held the values.
- A set the journal has folded into a snapshot while the graph still keeps
  it (a journal `keep` below the graph's) keeps its plaintext in the
  graph: the journal holds no sealed form of it to name.

## Changed while building (Postgres, 5 Dec 2026)

- The graph no longer takes a store key: the database is encrypted as a
  whole, keyed by the vault (the database key), not store by store.
- `vault.store` gives keys for file stores only (`vault.sqlite`,
  `exchange.jsonl`); the database's key is given to runtime/store.ts for
  the database's folder, never to a plugin.
- A map in clear is no longer served as it is: with its graph in SQLite
  and an empty database, it would be served empty, so the vault refuses to
  start, saying how to move it. `VaultAbout.migrate` is no longer set.
- The move keeps the SQLite files (`<folder>/sqlite/`) instead of
  deleting them: the person deletes them once the moved map is what they
  expect. A map that was in clear has them in clear until then, and the
  note beside them says so.

## Open questions

1. **How long the vault's backups are kept** (step 6): the old core kept
   them 30 days, so a forget is complete 30 days after at most.
2. **The exchange holds content in clear inside its records**: it is
   encrypted at rest with the rest, but not sealed per item, so a forget
   doesn't reach what an agent was told. A later edition should seal it
   by the same item keys.
3. **The schema's quarantine holds a refused set whole** (step 3 found
   it): encrypted at rest, not sealed, so a forget doesn't reach a refused
   set's values. It could seal them by item as the journal does, or drop
   what names a forgotten item.
