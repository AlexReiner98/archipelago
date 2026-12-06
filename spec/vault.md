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

Under that, every store a map keeps in its data folder (the graph, the
journal, the vault, the exchange, sync, any plugin's own) is encrypted as a
whole with a key of the map's, so a copied folder, a stolen disk or a
backup gives up nothing without it ("Encryption at rest", below). The two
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
| `vault.store` (15) | A store's key, to open it encrypted at rest; where the keys are (`about`), never a key |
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
- **Not the graph**: its tables are the projection, not sealed (their
  file is encrypted at rest as a whole, as every store is), so every
  read of the map stays as fast and as simple as it is. Its last kept sets
  (`graph.since`, for watchers) are plaintext too, and a forget reaches
  them (`graph.forget`).
- **Not what is passed**: `graph.commit`, `graph.read` and `graph.watch`
  carry plaintext change sets, as edition 1 fixed. A sealed value leaves
  the journal only opened for its reader (`history.list`, `since`, `get`,
  `at`, `diff`), where a forgotten value reads as its digest.

Sealing is for forgetting. The graph's tables hold the map as it is now
in clear inside their file, and that file, like every store, is encrypted
at rest as a whole (below).

## The vault

- **Keys outside the log.** One row per key: `(id, version, wrapped,
  made)`, in a store of the vault's own beside the map (`vault.sqlite`),
  never in the journal's database or its backups, so the vault's backups
  can be kept for less time than the log's.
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
    ├ store key  per store: HKDF-SHA256(data key, "archipelago-store\0<map>\0<store>")
    └ item key   per item, link or change set: random, wrapped by the data key (the vault)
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
- **A store key** is derived from the data key and the store's name, so
  no two stores share one and a store's key opens nothing else. The vault
  gives it (`vault.store`) to the plugin that owns the store.
- **Rotating the root key** wraps the data key again; nothing else is
  rewritten. **Rotating the data key** re-encrypts every store (SQLite's
  `rekey`) and wraps every item key again.
- **Recovery.** Because the data key is not in a backup, a backup opens
  only where its key is. A person or firm that wants to restore elsewhere
  keeps a recovery copy of the data key, wrapped under a recovery secret
  of their own, outside the map; erasing the map erases that copy too.

### Stores

- **A SQLite store** is a database encrypted page by page in the SQLCipher
  4 format (AES-256-CBC, an HMAC-SHA512 on every page, a random salt in the
  first page), opened with its store key as a raw key, so no key
  derivation runs on open. The database, its write-ahead log and its
  rollback journal are all encrypted; temporary tables stay in memory
  (`temp_store = MEMORY`), and deleted content is zeroed (`secure_delete`).
  A file in this format has no SQLite header: it is not a database to a
  reader without the key.
- **Any other file** a plugin keeps in the data folder (an append-only
  log such as the exchange's) is written as sealed records, one a line:
  `{ "$n", "$c" }`, AES-256-GCM with the store key, the additional data
  `archipelago-record\0<store>`. Nothing in a data folder is written in
  clear but each store's name, its layout and the version of its key, and
  `vault.json`: the vault's id and its data key's version, which say which
  key opens the folder (store keys are derived with the id, so it can't be
  inside a store).
- **What a plugin owns, it opens.** A plugin opens its own store with the
  key `vault.store` gives it for its name; the vault keeps the names
  given, so a store is never opened with another's key. A plugin that
  writes content into the data folder any other way breaks this contract,
  as one that writes past the action plugin does.
- **Backups** are copies of encrypted files, and stay encrypted: a SQLite
  copy is made with `VACUUM INTO`, which keeps the key (the backup call
  refuses to copy an encrypted store into a plain one).
- **Not covered**: the server's memory while it runs (it must open the
  map to serve it); files the map writes for agents into people's own
  folders (skills, memory, hooks), which agents read as they are; and the
  server's own output, which carries ids and never content.

### Tried (3 Dec 2026)

`node:sqlite` can't open these files: the cipher is a build of SQLite
(SQLite3MultipleCiphers), not an extension it can load. The package
`better-sqlite3-multiple-ciphers` (MIT, prebuilt for Windows, macOS and
Linux, x64 and arm64, so nothing is compiled) opened a SQLCipher 4 store
with a raw key from Node 24, in WAL mode: no plaintext in the database or
its WAL; no key or a wrong one refused ("not a database"), as was the old
key after a `rekey`; `VACUUM INTO` gave an encrypted copy. It takes the
calls the stores make (`prepare`, `get`, `all`, `run` with `changes` and
`lastInsertRowid`, `iterate`, `exec`, `json_each`). 20,000 inserts in one
transaction took 181 ms against 71 plain (65 with `node:sqlite`); 20,000
reads by id 93 against 84 (146); 50 opens 207 against 186. One run on one
laptop: the cost is in writing, a few microseconds a row.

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
- leave no plaintext of the journal on the disk: written to a new file,
  which replaces the old, the old file and its write-ahead log deleted. A
  backup taken before still holds plaintext until it expires (step 6);
- be resumable: stopped anywhere, it starts again from the old journal.

Every store is moved to encryption at rest the same way: each encrypted
into a new file with its store key, checked by opening it and, for the
graph and journal, by `history.verify`; then the plaintext file and its
write-ahead log deleted. A map is on one layout or the other, never half.

Built in two parts (step 4):

- **`npm run vault -- migrate --data <folder>`**, with the map's server
  stopped (plugins/vault/migrate.ts): each store's write-ahead log folded
  in, the log checked against the graph's tables as `history.verify`
  does; a data key made and each store copied encrypted into
  `<folder>/migrating/` (the exchange's journal a sealed record a line,
  read back), with `vault.sqlite` and `vault.json`; the copies checked
  the same way, else refused, the copies and the new key deleted. Then
  `migrating/READY`, and each copy replaces its old file, the old file's
  write-ahead log deleted, and the folder goes. Stopped before READY, a
  run starts again from the old files; after it, a run finishes the
  switch. While `migrating/` is there the map doesn't open.
- **The journal's content sealed on its first load at rest**
  (plugins/history/upgrade.ts): a journal of layout 1 in an encrypted
  store is sealed in place by the history plugin, which knows the types
  that decide what is sealed, in one transaction, in log order; it
  commits only when the sealed log, replayed and opened, makes every item
  as the log in clear made it, else rolls back and the plugin doesn't
  load. Then the store is vacuumed and its write-ahead log truncated.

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
  the journal and the graph are separate SQLite files, and a forget is
  made safe by its order (the log first, then keys, then digests), not by
  one transaction.
- **Keys don't travel.** The old download carried the vault, its keys
  wrapped under a one-time key. Sync opens and reseals instead; how a
  backup carries keys is step 6's.
- **Whole stores are encrypted too.** The old core sealed content only;
  its projections were in clear in Postgres. Here every store is
  encrypted at rest under a data key that never travels in a backup.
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
   so it can be swapped.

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
