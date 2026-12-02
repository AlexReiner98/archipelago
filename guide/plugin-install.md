# Changing one plugin on a running map

**A proposal, partly built. Option B, pinned copies, was chosen on 30 Nov
2026. It has five [parts](#parts):**

- **Safe swap:** a plugin that fails to import or start as it is changed is
  put back. Merged ([what is built](#safe-swap-as-built), main `416d20f`).
  Its spec change is in
  [issue 82](https://github.com/AlexReiner98/archipelago/issues/82), and the
  edition isn't accepted.
- **Folder reload:** while you build a plugin, you can usually edit its code
  and see the change without restarting the server or reloading the page.
  Merged ([what is built](#folder-reload-as-built), main `72d0afd`).
- **Calls and watches:** not built. Its `action.changed` is
  [being discussed](#comment-on-calls-and-watches).
- **Copies and checks**, and **Install:** not built or approved.

Nothing on live is approved, and the other decisions are open. What is said
here about the two merged parts, "Developing a plugin", the comment on calls
and watches, and experiments C1 to C7 are newer. The rest of this page
describes core `c93a4cb`, before any of it was built. It is based on core
`c93a4cb` (`origin/main`, 30 Nov 2026) and on `archipelago-apps` at
`b7329c3`. Once it is settled, what is true moves into the READMEs and this
file goes.

It is in `guide/` beside [live and dev](live-and-dev.md) and
[trust](trust.md), the two pages it would change. Like live and dev, it
isn't in the numbered list in [the guide's index](README.md), so the app's
Guide doesn't show it to new people as something that works.

## Summary

**The problem.** To add or update one plugin today, you change a shared
checkout and restart the server. The server reads its plugin folders only
at start. A folder is a working checkout, so one pull changes every plugin
in it, and the page can load new files while the server still runs old
code.

**What was found.** The loader can already add, update and remove one
plugin while running, in under 300 ms, and can load a new version's helper
files without reloading other plugins. Calling it directly isn't safe yet.
In experiments on scratch maps:

- Switching **any other** plugin on or off removed the new plugin, on the
  server and on the page.
- A version that failed to import left nothing running: the old one had
  already been unloaded.
- An action that was still running saved its change after its plugin had
  been replaced.
- An old version that was slow to unload ran its cleanup after the new one
  had written. With a real file, that could delete the new one's work. The
  test used a list in memory.
- A watch on a plugin's updates went silent after that plugin changed, with
  no error. The test used HTTP, not the page's own client.

**The proposal.** A plugin called `install` runs plugins from **read-only
copies of exact commits**, and changes one with a declared action:
`install.add`, `install.update`, `install.back` or `install.remove`.

1. The new version is copied and checked **while the old one keeps
   running**. If a check fails, the action is refused and nothing changes.
2. The action changes one item on the map, so it is in history and can be
   undone.
3. Pages put the old view away, the server switches, and then pages load
   the matching view. If the switch fails, the old version comes back.
4. One small file, running.json, says which copies run. It is replaced in
   one step, only after the switch worked. **A restart always runs what it
   says and never tries a switch.** The map is then made to match it.

It needs small loader and kernel changes, because only the loader can make
a switch one step. It needs one new capability, `loader.entries`
([draft issue](#draft-issue)).

**What moves together.** Plugins that share running code, a folder or an
entry id move together, and the person sees which before they click. `shop`
moves alone. `game`, `explain`, `typed`, `stream` and `wiki` move together,
and so does most of the learning loop.

**What stays unprotected.** There is no sandbox, and an installed plugin
has the server's rights. Today no action loads new code from outside the
machine, so this would be **a new power for anything that can act on the
map**, agents included. The proposal limits where code can come from to
repositories listed on this computer, with a command rather than an action.
That limits sources and reviews no changes, but it doesn't stop an agent
that can run commands as you. Rolling back changes code, not data the newer
version wrote or anything it did outside the map.

**Not covered.** Changes to the core or kernel still need a restart. Live
would need one careful start on a core that has this. That depends on the
switch plan, which is on hold, and it isn't scheduled here.

**Decisions needed** are in [Decisions](#decisions), each with a pick.

## Recommendation

Build option B below, in five [parts](#parts). Safe swap, calls and
watches, and folder reload are useful without the rest.

| Piece | Where | Why there |
|---|---|---|
| A switch of some entries as one step, and a template that includes added entries | `runtime/loader.ts`, as `loader.entries` | Only the loader knows its template and takes turns. See [why](#why-the-kernel-changes) |
| Whether a plugin's unload failed | `runtime/core.ts` | `Fiber.flush` reports the failure and forgets it |
| A running call whose plugin has changed writes nothing | `plugins/action` | It makes the commit |
| A page finds keys added later, makes its watches again, and says which copy calls | `plugins/bridge` | The bridge's own protocol, not a spec contract |
| Everything else: copies, checks, actions, following the item, the view | plugins/install (new) | A plugin, using capabilities that exist |
| running.json read at start, one mount for copies, the page's list read live | `runtime/folders.ts`, `app/server.ts`, `runtime/serve.ts` | They do the same for folders now |

```
 install.update ──▶ check a copy ──▶ change the item ──▶ follow the item
                        │ fails           (history)            │
                        ▼                                      ▼
                  refused, nothing               ┌─ 1 pages put the view away
                  changed                        ├─ 2 swap on the server ──fails──┐
                                                 ├─ 3 check it as it runs ─fails──┤
 history.undo ──▶ change the item ──▶ follow ────┤                                ▼
                                                 ├─ 4 replace running.json   old version back,
 start ──▶ run running.json,                     └─ 5 pages load the view    item set to match
           then set the item to match
```

### Why the kernel changes

This could mostly be a plugin, but these can't be:

- **Switch and page drop added plugins.** Each lays its changes over
  `loader.base()`, then replaces the whole tree
  ([switch/server.ts](../plugins/switch/server.ts),
  [page/view.ts](../plugins/page/view.ts)). `base()` is defined as "the
  tree the host started with" ([loader.md](../spec/loader.md)), so an added
  plugin isn't in it (E2, E10). Changing what `base()` means would change
  the interface silently. A new key can give the template instead.
- **`edit` isn't a safe switch.** `Loader.reconcile` unloads the old
  version before it imports the new one ([loader.ts](../runtime/loader.ts)).
  If the new one fails to import, or its `apply` throws, neither runs (E3).
  `reload` imports first, but its code doesn't recover when `apply` fails. A
  plugin could import first and edit back after a failure, but another edit
  could land in between, when pages and running.json don't match.

That is about 100 lines in the loader and a few in the kernel. All other
code goes in plugins or the host's start. These sizes are estimates.

## What a person does

In the Plugins view, "Installed" replaces "Plugin folders", and lists both:
what is installed, and the folders used for development. Every button runs
an action. The page writes nothing itself.

| | Person | Action | Result |
|---|---|---|---|
| **Add** | Picks a source, sees its plugins, problems and what moves together, then clicks **Add** | `install.look`, then `install.add` | Its view appears in the open page |
| **Update** | Clicks **Check for update** on the card, sees what changes, then clicks **Update to a1b2c3d** | `install.look`, then `install.update` | "shop: checking, switching, running a1b2c3d", on the card |
| **Roll back** | Clicks **Back to b7329c3**. Undoing the update in Activity does the same | `install.back`, or `history.undo` | The older copy runs. Nothing is fetched |
| **Remove** | Clicks **Remove**. The tip says which plugins stop and how many items stay without a type, as the switch does now | `install.remove` | The plugin goes; its items stay |

While it runs, the card shows each step. If it fails, the card says which
version failed, at which step and why, and that the old version still runs.

### Actions

`plugin` is an entry id such as `shop`. `at` is a branch, tag or commit. It
is turned into a full commit and recorded.

| Action | Input | What it does |
|---|---|---|
| `install.look` | `{ from? or plugin?, at? }` | Fetches a commit and checks it. Answers the commit, its plugins, what moves together, entries added or gone, and problems. Doesn't change the map |
| `install.add` | `{ from, plugin, at? }` | Adds a plugin and everything that moves with it. `at` defaults to the source's main branch |
| `install.update` | `{ plugin, at?, misfits? }` | Changes its version. `at` defaults to the main branch |
| `install.back` | `{ plugin, to? }` | Runs a kept copy: the one before, or `to` |
| `install.remove` | `{ plugin }` | Marks its item superseded and unloads it |
| `install.list` | `{ plugin?, wait_s?, limit?, after? }` | What is wanted, what runs, the step and the last failure. A page at a time; writes nothing |
| `install.settle` | `{}` | The plugin's own: makes the items match running.json. Refused for every other caller |

An action's changes are saved after its `run` returns
([action/index.ts](../plugins/action/index.ts)), so the switch happens
after the answer. The answer says `switching` and includes the change.
`install.list` with `wait_s` (up to 25, as `claim.take` has now) waits for
the result. Most problems are found by the checks, so they refuse the
action before it changes anything.

| Refusal | When |
|---|---|
| `install.source` | The source isn't listed, or its address has a password, a token or a protocol other than https, ssh or a local folder |
| `install.fetch` | Git couldn't get it. Says what Git said, without any secret |
| `install.copy` | It has links or submodules, is too large, or its names clash on Windows |
| `install.manifest` | No readable `archipelago.json`, or no such plugin |
| `install.import` | It doesn't import in the checking process |
| `install.packages` | Code that runs imports a package other than Preact and htm on the page |
| `install.taken` | One of its entry ids is already used by the core, another source or a folder |
| `install.needs` | It would wait for a capability that nothing provides now. Names the capability |
| `install.gone` | That copy isn't kept. Gives the commit, to fetch again |
| `install.writes` | An entry says `"writes": true`. Refused until [ledgers are agreed](#plugins-that-write-files) |
| `install.stuck` | The plugin is stuck until a restart ([below](#when-an-old-version-wont-unload)) |

Action names, types, views and data are known only once the new version
runs. A clash or misfit there makes the switch fail, and the old version
comes back.

### Commands

These run actions on the map while it runs, and print the same answers:

```
npm run map -- plugins look|install|update|back|remove … [--map name]
```

These change only this computer, so they aren't actions:

```
npm run map -- plugins source add|rm|ls <repository> [--map name]   # where plugins may come from
npm run map -- plugins back <plugin> --stopped [--map name]         # only with the map stopped
node app/server.ts … --no-installed                                 # starts with none, and leaves the items as they are
```

The last two are for a version that starts but then crashes the server. The
first changes running.json, and the next start makes the map match it.

## What moves together

The unit is a **plugin as a person sees it**, which would be one card in
the Plugins view. Plugins move together when, in the running version or the
new one, they share:

- an **entry id** (the server and page sides of `shop`),
- a **top folder** of the repository. The Plugins view already does this for
  the core's `plugins/`, but groups plugins from other folders only by id
  (`folderOf` in [docs/read.ts](../plugins/docs/read.ts), `byFolder` in
  [docs/cards.ts](../plugins/docs/cards.ts)), so Install changes that too, or
- **a file that runs**, through relative imports. Type-only imports don't
  count.

Sharing can chain: if A shares with B and B with C, all three move. Looking
at both versions means a new or dropped import can't split a group partway
through. An imported file worked out as it runs can't be followed, so it
is refused.

Sharing a file isn't always a problem, but the code can't show when it is
safe. Both `explain` and `wiki` use `e instanceof CallFailed`, from `typed`.
With `typed` from one copy and `wiki` from another, that check is false
(E9), so a failed model call would no longer be recognised.

A throwaway script applied these rules to both repositories (E11):

| Repository | Groups |
|---|---|
| `archipelago-apps` | `shop` · `reciprocal` · `review` · `operate` · `checks` and `lint` · `game`, `explain`, `typed`, `stream`, `stream-served` and `wiki` |
| `archipelago-loop` (`397ffbd`) | `written` and `placed` · `used`, `lean` and `lean-write` · `loaded` · `transcript` · `profile` · `budget` · `served` · the other 31 entries |

`stream-served` joins only by folder: it shares no running file with the
rest. Without the folder rule, it could be left behind, serving an older
key than `stream` provides.

The group is shown before the click ("Update wiki: game, explain, typed and
stream move too"), `install.look` lists it, and the action's answer names
it. Agents don't need a second step to agree, because it is all one change
set and one undo. To make a group smaller, its code has to change. `wiki`
could check for `e.name === "CallFailed"`, for example, or `typed`'s
interface could go in the spec.

Private capabilities have no version. `shop` at one version can use
another plugin's private capability at a different version, and the checks
only see that it is provided. For this, a repository can add to a
manifest entry, for example `"with": ["typed"]`. That is a new optional field in
`archipelago.json`; current code accepts unknown entry fields
(`entries` in [folders.ts](../runtime/folders.ts)).

## Copies

```
<map data>/
  plugins.json              folders used for development, as now
  installed/
    sources.json            repositories this map may install from
    running.json            the copies that run, and up to 3 before them for each plugin
    copies/<copy>/          read-only, the whole repository at one commit
    git/<source>/           a bare repository to fetch into, never checked out
```

- **Why with the map's data.** A pull can't change it, and everything that
  belongs to the map stays together. `snapshot` ([maps.ts](../scripts/maps.ts))
  copies plugins.json for a copied map; it would also copy running.json
  and its copies, but not sources.json, so a copy of live can't install
  from live's sources without being told to.
- **A copy's name** is the source's manifest name and the start of a SHA-256
  of every path and its bytes. running.json has the whole hash. Two
  plugins can share a copy at the same commit, or use different ones.
- **Exact bytes.** Copies come from Git's stored objects
  (`git ls-tree`, `git cat-file`), **not `git archive`**. On a Windows
  machine with `core.autocrlf=true`, `git archive` changed the bytes of
  shop/plan.ts; turning the setting off gave the committed bytes (E12).
  Reading objects runs no checkout filters or hooks, and LFS files aren't
  fetched. Links, submodules and copies over 20 MB or 5,000 files are refused.
- **Making one.** Write to a temporary folder in `copies/`, hash it, mark
  its files read-only and rename the folder. A stop partway leaves only a
  temporary folder, deleted at the next start.
- **Integrity.** Each running copy is hashed again before its first import
  at start. If it differs, the plugin stays off and the server says why in
  one line. It doesn't run another version instead. The copy can be made
  again from `git/`, or fetched if it is gone. Read-only marks
  prevent mistakes, not deliberate changes, and nothing checks whether a
  person or program edits a copy while the server runs.
- **Dependencies.** None are installed, so no package scripts run. The SDK
  already says a plugin has no packages of its own
  ([sdk](../sdk/README.md)). Imports of `archipelago/…` use the core that
  runs ([node.ts](../runtime/node.ts)), and Preact and htm come from the
  page. A repository that needs packages must include their code. No code
  that runs in apps or the loop imports others; their packages are
  for types and tests.
- **Cleaning up.** At start, before any import, each plugin keeps its
  running copy and the three before it. The rest are deleted. Nothing is
  deleted while running, because open pages and late imports may still need
  a copy. Node never unloads an imported module, so each version also uses
  some memory until the next restart. The card says how many versions have
  been loaded since then.
- **Private repositories.** Git runs as the person, with their usual
  credential helper or SSH key. `GIT_TERMINAL_PROMPT=0` means it fails
  rather than waiting for a password. Addresses with a user name and
  password or a token are refused. Nothing secret is stored, and Git's
  errors are stripped of addresses with one. GIT_ALLOW_PROTOCOL allows
  only https, ssh and file, since Git's ext:: runs a command. Names that
  start with `-` are refused, so they can't be read as options. The item
  has the repository's address. For a local folder, it says only `local`,
  and the path stays in running.json, off the map and out of sync.

### Developing a plugin

A folder in plugins.json, `--plugins` or `ARCHIPELAGO_PLUGINS` still loads
straight from disk. This is for development, and the view calls it
**Development folders**. `plugins try` doesn't change.

At `c93a4cb`, the server watches only the core's `plugins/`, and the page
server doesn't watch mounted folders. A page can then load a new helper file
while the server still runs the old one. Folder reload changes this:

- While hot reload is on, the server and the page server each watch every
  loaded folder. They reload separately, so they can differ for a moment,
  or for longer when one side fails.
- A change that fails to import keeps the old version. The next change that
  reaches any of the same modules reloads all the affected entries. A
  version that imports but doesn't start isn't put back.
- Adding or removing a folder, or changing its `archipelago.json`, still
  needs a restart.
- `--no-watch` watches nothing, but a page reloaded by hand can still get
  newer files.

Use copies for anything that must always match. The view still calls these
**Plugin folders**: Install renames them, when there are copies to tell them
apart from.

If a folder and an install use the same entry id:

- `--plugins` or `ARCHIPELAGO_PLUGINS` wins for that start, and the
  installed plugin is left off in one line.
- Otherwise, the install wins over the same entry in plugins.json. A
  leftover list then can't bring the old code back.
- Either way, the server starts. Today, two entries with one id stop the
  whole tree from loading (`plan` in [loader.ts](../runtime/loader.ts)).
- Removing an install doesn't start the same entry from plugins.json until
  the next start. The card says so. To prevent it, take the folder out first.

## Changing the server and page together

### How each side loads a version

The page server mounts `copies/` once, at `/ext/copies/`. A copy added
later is at a new address, so the mounts can stay fixed. In a real page
(E10):

- v2's view and its own `plan.ts` loaded from
  `/ext/copies/v2/shop/`, with v1's still cached at its own address.
- No other page plugin reloaded, and neither did the page.
- `/spec/action.ts` stayed a single shared copy.

Helper files such as `plan.ts` are covered because relative imports stay in
the same copy. The server works the same way with file addresses: an update
that changed only `plan.ts` ran the new code (E1). Both sides use the
running core's modules, so a copy can't bring its own spec or kernel.

`/app/plugins.json` becomes the current list of page entries, with its
number `n`, rather than the list from start. `copies` becomes a reserved
folder name.

### Order

`n` goes up by one with each switch, and is kept in running.json. The
server's install plugin gives the page `install.state` through
`bridge.serve`. `install` is in the core tree, so each page already has the key.

1. The server says which plugins are `switching`.
2. Each open page unloads their views, shows "Updating shop" in their
   place, and answers. The server waits for open pages to answer, at most
   2 s. A frozen tab can't hold it up.
3. The server swaps, checks and replaces running.json.
4. The server says `running`, with the new `n` and copies.
5. Each page loads those copies, with a swap of its own.

The page only loads a new view after the server runs the matching code, so
**a new view never uses an old server**. Views are away for that moment.
Unsaved text in them is lost, so the button's tip says so.

| Page | What happens |
|---|---|
| **Open and answering** | Never has an old view beside the new server |
| **Offline, frozen or slow** | Keeps its old view on screen, but its calls are refused ([next](#refusing-an-old-page)) |
| **Reconnecting** | The stream's first message says what runs. The page puts old views away before it makes its watches again, so old views get no new data, then loads the right ones |
| **Opened during a switch** | Gets plugins.json without the switching plugins, then loads them at step 4 |
| **Opened just before one** | Compares its `n` with the stream's first message, and catches up |
| **Can't load the view** (browser only) | The server keeps the new version. The card says the view failed, with **Back to b7329c3**. One browser shouldn't decide for every page |

### Refusing an old page

Put-away views can't be guaranteed on a frozen page, so the server also
checks. The bridge's client knows which copy a calling plugin came from,
because the kernel keeps each fiber's module address (`source` in
[core.ts](../runtime/core.ts)). It adds the plugin and copy to every
`/call` and `/watch`. On the server, `install` gives the bridge a check
through a new broker key of the bridge's own, `bridge.check`, like
`bridge.serve`. During a switch, or when the copy isn't the running one,
the call is refused with `bridge.version` and the page catches up.

It covers calls from an installed plugin's own view. It doesn't cover:

- Calls from the core's views. They use the core's code, which doesn't
  change while running.
- What an old view already shows, until the page catches up.
- Scripts that call the bridge directly and don't say which copy they are.
  This catches mistakes and isn't access control.

### Keys added while a page is open

A page reads `/caps` once, as it loads
([client.ts](../plugins/bridge/client.ts)). It gets no keys added later
until it reloads. When a plugin that serves a key changes, calls reach the
new version, but the old watch stays silent: it got v1's updates, then none
from v2 (E8). Calls and watches makes the bridge send its keys when they
change. The client adds and removes them, makes watches again when a served
key changes, and refreshes its copies. `shop` serves no key and doesn't need
this, but `stream` does.

## Checking before the switch

**Before anything changes**, for every group that would move. This process
first reads files without running them, then runs code in a second
process:

| Check | How | Runs the plugin's code? |
|---|---|---|
| The exact bytes, and what a copy can hold | Hash and limits | No |
| Manifest, entry ids and clashes with the running tree | `readFolder` and `loader.entries` | No |
| What moves together, and packages | TypeScript's parser, as `plugins check` does. The server would need `typescript` at run time; it is a development dependency now | No |
| Imports link on both sides, against this core | A second process imports each entry's module, then exits | **Yes** |
| Capabilities it needs | Its `inject` list, read by that process, against what is provided now, including by the rest of the group | That run only |
| Its declared effects | Read by that process and shown in `install.look` | That run only |

**The second process.** Importing a module runs its top-level code. It runs
in a separate Node process with only the file reads it needs, no file
writes, an almost empty environment and a 5 s limit. The code tool runs scripts in
a limited process too, under tighter limits
([code/process.ts](../plugins/code/process.ts)). In a test (E13), this
process:

- imported both sides of `shop` in about 2 s,
- named a missing export, on both sides,
- stopped a module that looped and one that exited, without touching the
  main process, and
- blocked a file write.

**It also reached the network.** It is for mistakes, and isn't a sandbox.
Code that passes then runs in the server without those limits, and a module
can behave differently there. The test covered only import. It never calls
`apply`: without sandboxing, running `apply` could start processes, send
prompts or use services before anyone has installed it. That is especially
unsafe for plugins that declare effects or set `"writes": true`.

**A browser isn't simulated.** It only checks that page modules import.
A view that needs a browser at import fails the check even if it would work.

**The SDK's check isn't required.** `plugins check` refuses `shop` (3
problems, E11) for its type imports from `runtime/core.ts` and
`plugins/find`, and refuses the whole repository (145 problems). Its
problems are shown as notes. A version that imports the core's internals is
more likely to break when the core changes, so the second process checks
those imports against this core. It can't check what they do. The kernel
has no version checks: "a key is its meaning" ([core.ts](../runtime/core.ts)).

**As the new version runs, before it is kept:**

1. Each entry is `active`, or was already off or waiting. `apply` has now
   run: types, action names and slots are registered, and any clash has
   thrown.
2. No other entry that was active is now failed or waiting.
3. Its types, compared with those it defined before: gone, changed base,
   fields removed, changed kinds of field, fewer choices, or a link's
   allowed ends changed. Where a type changed, its items are read in
   bounded pages, up to 1,000 of each type, and checked with the schema's
   pure check ([schema/check.ts](../plugins/schema/check.ts)). Past 1,000,
   the answer says how many weren't checked.

If some no longer fit, an **update** is put back with how many and
examples, unless the call says `misfits: true`. A person or an agent can
say it, so it isn't a gate. **Going back, undoing and removing are never
stopped by data that doesn't fit**; they report it and go ahead. Otherwise
new data could trap a map on a broken version.

These checks can't find a wrong answer, slow code, a leak, something that
only fails later, or what `apply` has already done outside the map.

## The switch, and what can fail

`loader.entries` swaps a group in one turn of the loader's queue. That
keeps any `edit`, HMR reload or other swap from running partway through.

```
import all new modules ─▶ unload old ─▶ start new ─▶ the caller's checks ─▶ replace running.json ─▶ done
        │                     │              │                │                      │
   nothing changed        stuck (below)   old version    old version            old version
```

The old modules are still in memory, so going back doesn't need to import
them again. Their fibers are new, so anything the old version held in
memory inside `apply` is lost. Module-level state stays.

The swap starts in a single step, but other plugins can still read and
write between its async steps. That isn't a database lock. They may see
the plugin's actions and types missing for a moment, as when it is turned
off.

| What fails | What runs then | The map |
|---|---|---|
| Any check before the change | Old version. Nothing unloaded | Refused, no change |
| Saving the change, such as a schema refusal | Old version | Refused, no change |
| Import in the server (it can differ from the second process) | Old version. Nothing unloaded | Item put back by `install.settle` |
| `apply`, or a check as it runs | Old version, started again | Item put back. Data the new version already wrote stays ([below](#what-undo-does)) |
| Writing running.json | Old version, started again | Item put back |
| Starting the old version again | Nothing: the plugin is off and shown as stuck. running.json still names the old one, which the next start tries | Item put back |
| Old version won't unload | Nothing ([below](#when-an-old-version-wont-unload)) | Item put back |
| A page fails | The server's new version | Item stays |
| A check hangs | Its process is stopped after 5 s | Refused |
| **The new code loops in the server** | The server hangs. Nothing in the process can recover. Stop it by force; the table below says what starts | As below |

After a failed import, Node keeps that failure for the address until it
restarts: fixing the file at the same address and adding it again didn't
help (E4). So an address that failed isn't tried again as it is. A
new attempt uses a new copy name with a try number, `<copy>.2`, on both
sides.

### When an old version won't unload

`Fiber.flush` runs each inverse, waits at most 5 s, then reports a hung or
failed one and carries on ([core.ts](../runtime/core.ts)). Today, the new
version then starts while the old cleanup may still be running. In E7, with
a list in memory standing in for a file, v1 wrote, then v2 wrote, then
**v1's late cleanup ran**. For plugins that write people's files, that could
lose data.

So if any undo fails or hangs, neither version starts:

- The swap reports it, and the plugin is **stuck** and off.
- Its card says, "Off until a restart: version b7329c3 didn't unload
  cleanly", and gives the error.
- running.json still names the old version. The item is put back to it,
  and the next start runs it.

One stuck plugin is a smaller problem than two versions writing at once.
The rule doesn't depend on declared effects, since a plugin can leave them
out. Plugins that use it are in the same position: if one of those can't
unload, it and the plugin being changed are stuck. Other plugins keep
running.

An undo that returned normally counts as clean, even if it left a timer or
a file behind. The kernel can't see that. A timer added without
`ctx.effect` is an example ([sdk](../sdk/README.md)).

### A call still running

In E6, an action started in v1, its plugin was changed to v2, and v1's
action still saved its change. Two changes fix the saving:

- The action plugin remembers each action a call used, nested ones too.
  Just before it saves, it checks they are all still registered by the
  same plugin instance. If not, it refuses with `action.changed` and saves
  nothing. The caller shouldn't try again without checking first: the old
  call may already have done something outside the map.
- It documents that a refusal doesn't take back what the old call did
  outside the map, such as a prompt it already sent.

The check runs just before the action plugin gives the change to the graph.
A change already in the graph's queue is still saved if its plugin changes
while it waits (C7). The [comment](#comment-on-calls-and-watches) asks about this,
and about paid work that a refusal would lose.

This covers changes made by actions. An old plugin can still use a
capability it kept, such as `graph.commit`, after it unloads: the kernel
can't take back an object already handed out. That is for a separate
proposal (see [Open questions](#open-questions)).

### After a forced stop

running.json is written to a temporary file, flushed to disk and renamed
over the old one. That rename is the only moment the running version
changes. At start, before it loads plugins:

1. Delete unfinished copies. Read running.json, and run exactly those
   copies. **Never try a switch.**
2. Once the map is running, where the items say something else, make them
   match with one change set by `install.settle`. Its reason says why.

| Stopped | Item | running.json | After a restart |
|---|---|---|---|
| While fetching, copying or checking | old | old | **Old.** Unfinished copy deleted |
| After the item changes, before the switch | new | old | **Old.** Item put back |
| As the old version unloads or the new one starts | new | old | **Old.** Item put back |
| As its checks run | new | old | **Old.** Item put back |
| After writing the temporary file, before the rename | new | old | **Old.** Temporary file deleted, item put back |
| After the rename, before pages hear | new | new | **New.** Pages catch up |
| As a failed switch puts the old version back | new | old | **Old.** Item put back |
| As the item is put back | new or old | old | **Old.** Item put back, if needed |
| As an undo to the old version switches | old | new | **New**, until the rename. Item put back, so the undo must be run again |

A rename replaces one file, but whether it survives a power cut depends on
the filesystem. Node can't flush a folder on the Windows computer used here
(`EPERM`, E14). running.json has a checksum. If it can't be read, or is
missing while `copies/` has any, no installed plugin starts and the items
aren't changed. One line says to use `plugins back --stopped`, which lists
the kept copies for the person to choose from. The server doesn't guess
which ran last. So if that file is damaged, the rule of one known version
means that no installed plugin runs, until a person chooses.
**Not tested:** forced stops and power cuts.

A forced stop doesn't run any unload code. The kernel's inverses don't
clean up effects outside the map, such as a file half-written by v2.
v1 then starts beside whatever v2 left behind.

## History and undo

### What is recorded

Each plugin the person sees is an item of a new flavour, `installed`, of
`record`:

| Field | Value |
|---|---|
| `title` | `shop` |
| `status` | `current`, or `superseded` when removed |
| `plugin` | Its main entry id |
| `entries` | Its entry ids on each side |
| `from` | The repository's address, or `local` |
| `commit` | The full commit |
| `copy` | The copy's hash |

A group's items change together in **one change set**. There is an item for
each plugin, not one for all (as `page` and `server` have), so undoing an
older change to `shop` doesn't conflict with a newer one to `wiki`. An
undo where the same field changed later is refused with `graph.conflict`
([history](../plugins/history/README.md)).

The change set says who made it, its authority, its reason, the action, and
the exact commit and hash before and after. Switches take turns. If an item
changes again during one, the newest change is followed next. A failed
switch adds a second change set by `plugin:install`, with the step and
reason, that puts its items back, unless they have changed again. The log shows both. `history.verify` can still rebuild the
items, but **not which code ran at each moment**: code runs outside the
graph. A failure's full error is in the server's log, not on the map,
because it may contain local paths.

### What undo does

Undoing an update writes its inverse like any other undo. `install` sees
the item change and switches to the copy it names, with the same steps. It
**never fetches** when following an item. If the copy isn't here any more,
the switch fails and the item is put back. The card names the commit, so it
can be fetched with `install.update`.

| What | Going back or undoing |
|---|---|
| **The code**, and what it registered in the map | Changed back, if unloading worked |
| **Data the new version wrote** | **Stays.** It is in its own change sets, which can be undone one by one, newest first |
| **Items whose type is gone**, after a remove or going back to before it | **Stay**, unchanged, but views based on types don't show them. `schema.untyped` lists them and the Plugins view counts them ([schema](../plugins/schema/README.md)). They come back with the type |
| **Fields the older version doesn't define** | **Stay** on their items. Old code may ignore them or fail on them. The schema only checks fields that a change asserts on an existing item, so they aren't refused just for being there |
| **A field whose kind changed** | **Stays** as it was written. Old code may misread it. Reported, not converted |
| **A changed base** | Items keep their values, but a status may no longer be valid. Updates are put back for misfits; going back reports them |
| **A file the plugin wrote** (a skill, settings or Git's exclude file) | Only what the plugin's own ledger and code put back, if they support the older version. Undoing the install doesn't promise it |
| **A prompt sent, a process started, or a request made** | **Stays.** Nothing can take it back |

There are no automatic data conversions. A plugin that has to change
existing data does it in an action of its own, as one change set that can
be undone, and not from `apply`. The check would then say `misfits` and
name that action. Automatic conversion could leave the map half converted,
with no matching version.

### Plugins that write files

Declared effects ([effect](../spec/effect.md), from
[issue 71](https://github.com/AlexReiner98/archipelago/issues/71)) and
plugins' own ledgers are separate:

- **Declared effects** say what can happen and what undo covers. They are
  the plugin's own description, not proof. `install.look` shows the old
  and new declarations side by side, such as "New: sends the reply to a
  model. Undo: no." Before anything changes, the card says what going back
  will leave. An empty list says "None declared", not "none".
- **A ledger** records what a plugin wrote, so that its own code can clean
  up. Today's written and placed ledgers are in separate, unmerged work,
  so this proposal doesn't rely on their format. To change a plugin with
  one, both versions must be able to read its ledger. An older one that
  can't may overwrite or delete files that it didn't write.

A plugin with `"writes": true` or a declared effect gets a **stricter
check**, not approval. Its manifest entry lists the ledger formats it
reads and writes, such as `"ledgers": { "written": { "reads": [1, 2],
"writes": 2 } }`. `install` refuses an update or going back where the next
version can't read what the current one writes. If a side doesn't say, the
card says "Going back may not restore its files", and it goes ahead. It
doesn't read or change the ledger. Agreeing that field waits for the ledger
work. Until then, don't use `install` for `written`, `placed` or
`lean-write`: without the ledger check, it can switch one version into
another that can't read its files. This rule is documented and tested in
the first release's manifest rules: an entry with `"writes": true` is
refused, for any source, with `install.writes`.

`install`'s own effect is declared as "Asks a listed repository for
commits", started by `install.look`, `install.add` and `install.update`,
with undo `no`. Its files are in the map's own data, so they aren't listed
as effects, as [effect](../spec/effect.md) says.

### Changes from another map

Sync sends changes that people and agents make to items
([sync](../plugins/sync/README.md)). **If `install` followed any change to
the item, syncing could make another computer run code.** So `install`:

- switches only for a change made **here** by its own actions, or undoing
  one. Other changes to an `installed` item, such as `sync.apply`,
  `items.set` or an import, are put back;
- never fetches while following an item, and only runs copies this map's
  own actions made; and
- treats running.json as this map's own. A change made elsewhere never
  decides what runs here.

The header gives the action and `undoes`, so `install` can tell these
apart. The bridge has no sign-in, so someone who can call it can still
call `install`'s actions directly. With sync, the same plugin on two maps
may be paired as one item, and each map would put the other's change back
(plugins' own changes aren't sent, so this doesn't loop). A way to leave
items out of sync is an [open question](#open-questions).

### What stays unprotected

There are no human gates and no sandbox ([trust](trust.md)).

- **Installing is running code.** Any caller who can run actions, agents
  included, can install any commit from a listed source. The list is empty
  at first and only a command changes it. It can't stop an agent that can
  run commands or edit that file. A listed source's owner, or anyone who
  takes over that repository, can also put code there. A commit and hash
  say exactly what ran, **not whether it is safe**. Signed commits aren't
  checked.
- **The checking process runs code**, as the same person. It is limited,
  but has the network.
- **An installed plugin can do anything the server can**, such as writing
  running.json, copies, sources.json or any of the person's files.
- **Nothing limits a stuck plugin**, and nothing stops what it has already
  done outside the map.
- **A hosted map doesn't load `install`.** Like the `code` tool's entry
  in [tree.ts](../app/tree.ts), a switch couldn't turn it on there.

## Other plugins

Only entries in the group get new addresses. Plugins that use a capability
the group provides also reload, because their provider changed (Algorithm 3
in [core.ts](../runtime/core.ts)):

| Plugin | What happens |
|---|---|
| In the group | New module and new fiber |
| **Unchanged, but uses a changed plugin's capability**, directly or through others | Unloads first, then loads again when the new provider is ready. Its **module isn't imported again**: in E5 the consumer's module ran once, and it heard v1 then v2. It loses anything it held in memory inside `apply`. `install.look` and the card list these ("Reloads: …"), like the switch's "also stops" |
| **Waiting for a capability** that the new version provides | May start. The card says so |
| **Unrelated** | Keeps its fiber, and what it has in memory. In E1, no other fiber reloaded |
| **Uses types, slots or actions, without injecting the plugin's own capability** | Doesn't reload. Those are the registering plugin's effects, so they go and come back, and watchers hear about it |

"Unrelated" means not a direct or indirect user of a capability from the
group. Core plugins can be users too, so the reload list is computed from
the running fibers and shown before the change. Comparing each fiber's
committed bindings before and after shows a reload, even when its object
stays the same. The experiments used that.

## Still needs a restart

| Change | Today | How the person is told |
|---|---|---|
| `runtime/`, including the loader | Declined by HMR ([node.ts](../runtime/node.ts)) | "Needs a restart" with the files |
| `spec/` | HMR can reload it, but its importers include nearly every plugin. `install` never changes it | A core update needs a restart |
| `app/server.ts`, `app/tree.ts`, `app/page-tree.ts` or `app/boot.ts` | Read only at start, or when the page loads | A core update |
| The core's own `plugins/` | HMR while watching, in place and with no versions. Off for live, which runs with `--no-watch` | A core update |
| Preact, htm and other packages of the core | Declined, as they are in `node_modules` | A core update |
| A stuck plugin | Off until a restart | On its card: "Off until a restart" |
| Modules already loaded | Kept in memory until a restart | How many versions have loaded, on the card |
| A core where an installed plugin can't load | It fails at start, and the rest run | Today, the Plugins view shows the failure. Later, `promote` could check installed copies against the new core first |

## Options

| | A. Connect folders to the loader | **B. Pinned copies (recommended)** | C. A second server, then switch |
|---|---|---|---|
| **How** | An action calls `loader.edit` on folders, and page mounts and entries become live | This proposal | Start a whole server with the new set, check it, then move everyone to it through a proxy |
| **Adding without a restart** | Yes | Yes | The process changes, but people don't notice |
| **One plugin** | No. A folder, and everything in it | Yes, with what must move with it | No. Every plugin reloads |
| **A pull can't change what runs** | No | Yes | Only with copies too |
| **Server and page always match** | No. Files can change between them | Yes, as [above](#order) | Yes, if every stream moves |
| **If the new version fails** | Could edit back, but with no old files to go back to | Old version comes back | Old server keeps running, if the new one touches nothing |
| **A forced stop** | Runs whatever is on disk | One known version | One known version, plus the proxy's own state |
| **Outside effects** | Both versions could overlap | Stuck if unloading fails | **Both servers would run writers at once**, unless every plugin supports a standby mode |
| **Size** | About 250 lines. Still needs the new template, or the next switch drops the plugin (E2) | About 1,500 lines and tests | Larger: a proxy, a standby mode, two servers on one map |
| **Core updates** | No | No | Yes |

Sizes are estimates.

**A is the smallest, but not enough alone.** It fixes adding a new folder
without a restart. But an update at the same address runs Node's cached
module, unless HMR gives each changed file a new version. It can't go back
to files that a pull has replaced, and it can't promise that the page
matches the server. Safe swap and folder reload include what is useful in
it: added plugins stay, a failed change keeps the old one, and development
folders reload.

**C breaks two requirements:** the server process changes, and unrelated
plugins reload. A map also has only one server: a second is refused
([maps.ts](../scripts/maps.ts)), and both would write to the same SQLite
files. It may be useful for core updates one day, but isn't part of this.

**npm packages** would give versions and checksums. But they need
publishing or tokens for private ones, can run scripts as they install, and
still need the same switch, page order and checks. They could be a source
for copies later, and aren't needed now.

## Parts

Each part ships with its tests, docs and UI.

| Part | What | What it fixes alone | How it shows |
|---|---|---|---|
| **Safe swap** (merged) | `loader.entries`. `switch` and `page` use its template. The kernel records failed unloads. Spec issue first | Turning a plugin on or off no longer removes added ones. A changed plugin that fails to import or start is put back | The Plugins view shows "kept the old version", with why, and "stuck" plugins |
| **Calls and watches** | `action.changed`. The bridge sends its key changes and makes watches again | Old calls can't save changes after a reload, including a switch or HMR. Pages hear from a reloaded plugin again | The Plugins view shows served keys going and coming back, and the refusal |
| **Folder reload** (merged) | Watch them on both sides | New page code no longer stays beside old server code while developing | The Plugins view: which folders each side watches, its last reload, and any problem. The server log has the server's reloads, what was sent to pages, and files that couldn't be served. Other failures on a page show only in that page |
| **Copies and checks** | sources.json, Git objects to copies, groups, the second process and `install.look`. No switching | See whether a commit would load here, and what would move, before touching a checkout | The "Look" panel: commit, group, effects and problems |
| **Install** | The actions, items, running.json, start, page order, the check on old pages, undo, cleaning up and commands | Adding, updating, going back and removing without a restart | "Installed" with live progress. Every [acceptance step](#acceptance-test) passes |

Install can't ship without its check on old pages or running.json. It needs
safe swap, calls and watches, and copies and checks first. After these,
moving a map's folders into copies is separate ([below](#an-existing-map)).
Entries that write files stay refused until the ledger work is agreed.

### Safe swap as built

[spec/loader.md](../spec/loader.md) says what it does. The types are as in
the issue. Building it showed four things the issue's rules don't say:

- **Removing a plugin that others use.** The issue says a swap fails when any
  other active plugin would wait. A plugin that others use could then never
  be removed. Those that wait only for what is removed, however far down, are
  now allowed.
- **An earlier reload that didn't undo cleanly.** The plugin is running
  again, but something from before may be too. The swap is refused before
  anything unloads, and the plugin isn't marked stuck.
- **The new version won't unload as it is put back.** It is stuck, and the
  old one doesn't start beside it.
- **Reading why a swap failed.** The Plugins view also shows a failure that
  its caller doesn't report. Each runtime keeps them in memory (`swaps`),
  without a new capability. This is a second small kernel change, besides
  `Fiber.left`.

An `apply` that never finishes still holds the loader's turn, as it does
today.

**Checked on 30 Nov 2026**, on Windows with Node 24.13.1:

- With a 90 s limit for each test, all 668 tests pass. With the normal 20 s
  limit, two tests that start other processes time out, in the files
  test/sdk-check.test.ts and test/sdk-empty.test.ts. The same two time out
  on unchanged `c93a4cb` on this computer.
- The new tests for `switch` and `page` fail with those plugins' old code.
- On a real server with an empty scratch map, `shop` stayed when another
  plugin was switched off and on. It was updated, kept its old version after
  a broken import and after an `apply` error, and kept its machine. A test
  plugin that didn't unload became stuck. `history.verify` found no
  differences. The server process stayed the same.
- In a real page, `shop`'s view stayed after an unrelated `page.set`. It
  was updated, and kept the old version after a broken import. The Plugins
  view showed the kept version and the stuck plugin.
- Not checked: a real plugin with effects outside the map, or anything on
  live.

### Folder reload as built

Merged on 30 Nov 2026 in
[pull request 84](https://github.com/AlexReiner98/archipelago/pull/84)
(main `72d0afd`): `3eb453a`, and `64e59c4`, which fixes its server test.
The [runtime README](../runtime/README.md#editing-a-plugin-folder) says how
it works. It adds no spec capability and doesn't change the loader or the
kernel.

- **Found while building it:** fixing one file could leave another entry on
  old code after a failed change, so a failed change is kept and retried
  with the next one that reaches it. A file added after the import that
  needs it, a folder loaded through a link, and a page file that was broken
  when first loaded now reload too.
- **A test clash, now fixed:** its whole-server test reserved ports in the
  real home folder. It failed 7 of 7 times beside other tests, and its
  6 saved outputs all said its ports were taken. It also briefly wrote to
  that folder. The fixed test uses a temporary home folder, its own range of
  ports, and other ports when its first are taken.
- **Checked again on `64e59c4`**, in a separate copy on Windows with Node
  24.13.1: the runs that failed passed 4 of 4 times (175 tests each), and
  all 686 tests passed at the normal 20 s limit. The names and times in the
  real ports folder were the same before and after.
- **In a browser,** before the final commits, with a throwaway plugin: an
  edit to a shared helper, an edit only the page uses, a syntax error and its
  fix, a folder moved away, and `--no-watch`. These weren't repeated on
  `64e59c4`.
- **In CI,** all four checks passed on `64e59c4`: Linux and Windows, each on
  Node 22.18.0 and the latest version. CI passed on main `72d0afd` too.
- **Not tested:** an error from the system's file watching, more than one
  open page, real plugins, or some of the final wording in a browser.
  Nothing was run on live.

## Acceptance test

Set up with a new empty `--data` folder, no `--map`, `--no-write`, free
ports and a throwaway Git repository made from `archipelago-apps` at
`b7329c3`. No other plugin folder is loaded. Don't use live, a copy of
live, or a real connected folder.

Make test commits in the throwaway repository, all based on `b7329c3`:

| Name | Change |
|---|---|
| **V1** | `b7329c3` as it is |
| **V2** | Only shop/plan.ts: one value that both shop.read and the Shop view show. This catches a helper that didn't reload on either side |
| **B1** | `plan.ts` no longer exports DAY, so linking fails |
| **B2** | shop/index.ts throws in `apply`. It imports fine |
| **B3** | `machine`'s `rate` becomes text, though the sample data has numbers |
| **B4** | `apply` adds an undo that never finishes. Install B4 first, then update it |

Before each step, record the server's pid and start time, every other
entry's committed bindings, the map's `machine`, `job` and runs_on items,
and the log's last seq. A page stays open throughout. It sets
window.\_\_mark, and every 50 ms records the copy its Shop view runs from,
the server's running copy, and the page's link state. It records pairs, not
two separate lists.

| | Do | Check | Automatic? |
|---|---|---|---|
| 1 | `install.look` at V1 | `shop` moves alone, no changes on the map, no new action | Yes |
| 2 | `install.add` at V1, then add the sample shop | 12 `shop.` actions and the Shop view. One change set with the full commit and hash | Yes; view in a browser |
| 3 | Turn off another plugin, then turn it on, on each side | `shop` still runs on both (E2 and E10 today) | Yes; page in a browser |
| 4 | `install.update` to V2 | Server and page both show V2's value. Data is the same. The page loaded its new `plan.ts` from V2's copy. Only `shop` has new bindings | Yes; page in a browser |
| 5 | Update to B1 | `install.import`, which names DAY. No change set, and V2 was never unloaded | Yes |
| 6 | Update to B2 | V2 comes back. Two change sets: the update, and the one that puts it back, with the reason. The card says it | Yes; card in a browser |
| 7 | Update to B3, without `misfits` | V2 comes back, says how many items don't fit, and data is unchanged | Yes |
| 8 | `install.back` to V1. Update to V2, then `history.undo` that update | V1 both times, with nothing fetched and the same data | Yes |
| 9 | Start a slow test action, update its plugin before it finishes | The old call gets `action.changed` and saves nothing | Yes |
| 10 | Update while the page is offline, then reconnect it. Repeat with a frozen page that can't answer | A call from the old view is refused with `bridge.version`. Once connected, the page catches up before its watches return | Yes, in a browser |
| 11 | Open a page while `shop` is switching | It loads no Shop view until the server has switched, then the right one | Yes, in a browser |
| 12 | Remove `shop`, then add V2 | Its actions, types and view go. Every item stays and is in `schema.untyped`, then comes back | Yes |
| 13 | Pull in the source repository, or change its files, while `shop` runs. Change a byte in a copy while stopped, then start | The pull changes nothing that runs. For the changed copy, `shop` stays off with one line, and no other version runs | Yes |
| 14 | Change to another version from B4 | `shop` is stuck and neither version runs. Other plugins keep running. A restart runs B4 | Yes |
| 15 | Run step 4 and stop the server process by force at each point in the [forced-stop table](#after-a-forced-stop), then start it. Do it for `install.back` and `history.undo` too. A test-only hook pauses at each point | The expected version runs, the items match it, and `history.verify` finds no differences. A second restart changes nothing | Yes, in a child process. Power cuts aren't tested |
| 16 | With V1 as the source, look at `wiki` | It lists `game`, `explain`, `typed`, `stream` and `stream-served` as moving with it, before anything changes | Yes |
| 17 | Apply a synced item that names another copy, then set one with `items.set` | Nothing fetches or switches, and the items are put back | Yes |

**Across steps 1 to 12, and again in 16 and 17:**

- The server's pid and start time never change.
- Only the changed plugins, and users of their capabilities, have new
  bindings. For `shop`, only `shop` does.
- The open page's window.\_\_mark stays. In every sample while connected
  and answering, its Shop view is away or uses the copy the server runs.
  During the offline and frozen steps, the old view can stay on screen but
  its calls are refused.
- The shop's items stay the same, except for what a step says.
- `history.verify` finds no differences.

Steps 13 to 15 stop the server, so check the pid before and after each
stop. Steps marked "in a browser" need a real browser, since the in-memory
tests don't draw views. The repository has no automated browser tests: its
current browser page (`test/browser/`) is for manual use. Adding a browser
runner is a decision below. Until then, those steps are checked by hand,
and the rest with `node --test` in test/install.test.ts,
`test/loader.test.ts`, `test/action.test.ts` and `test/bridge.test.ts`.
Forced stops should run on Windows and Linux.

## An existing map

A plan only. None of it is scheduled, and no step on live is approved. Live
can't use any of this until it runs a core that has it. That needs the
careful switch in a separate plan for live, which is on hold. Nothing here
changes it.

1. Rehearse on a made-up map whose plugins.json lists made-up folders.
   Don't use a copy of live.
2. With the map stopped, `npm run map -- plugins adopt <folder> --dry` says
   which commit the folder is at, its groups, where it comes from and
   whether a copy would be exactly the same. It refuses a folder with
   uncommitted or untracked code, or a commit its source doesn't have. It
   refuses entries with `"writes": true` too, so `archipelago-loop` can't
   be adopted until the ledger work is agreed.
3. Without `--dry`, it makes the copies, backs up plugins.json, and writes
   running.json with **the same commit that ran before**. It never updates
   a version at the same time. The folder stays in plugins.json. The
   install wins for each entry they share, so it's reversible.
4. Start the map. It runs the copies and adds the missing items with
   `install.settle`. Check the same plugins run, then take the folder out of
   plugins.json.
5. To go back, stop the map, restore plugins.json, and move
   running.json aside. A core with `install` then starts none of its
   copies and leaves the items as they were, as a missing file does
   [above](#after-a-forced-stop). An older core ignores `installed/`. Either
   way, the folder loads again.

Moving `archipelago-apps` needs one planned restart. Each plugin in it can
then change separately, without another. Both kinds can stay on one map
for as long as needed. The development checkout can be pulled without
affecting the plugins that run from copies.

## Draft issue

Posted on 30 Nov 2026 as [issue 82](https://github.com/AlexReiner98/archipelago/issues/82),
with this text. If the two differ later, go by the issue.

> **Title:** Spec: `loader.entries`, to change some plugins as one step
>
> **For discussion before any spec change is accepted.** Editions 1 to 12
> stay exactly as they are. So does `loader.tree`.
>
> **Edition:** the next one not yet accepted. #62, #68 and #71 propose
> edition 13, and #80 also proposes a spec change. If this is accepted with
> them, it is part of that edition. Otherwise it is the next one. Below,
> that is N.
>
> **Why**
>
> A plugin can add an entry to the tree with `loader.tree.edit`, but:
>
> 1. `switch` and `page` rebuild the tree from `base()`, "the tree the host
>    started with", and drop the added entry. At `c93a4cb`, this happened
>    on the server side in memory, and in a real page.
> 2. `edit` unloads an entry with a new address before it imports the new
>    module. If that fails, neither version runs.
> 3. If `apply` fails, nothing puts the old version back. Another edit can
>    run before the caller does.
> 4. If the old version fails to unload, the new one starts anyway. In a
>    test with a 200 ms limit and a list in memory, the old version's late
>    cleanup ran after the new one had written. With a real file, that
>    cleanup could delete the new one's work.
>
> **What changes**
>
> | Capability | Kind | What it does |
> |---|---|---|
> | `loader.entries` (N) | new, in loader | The template with added entries, and a swap that changes a group of entries or none of them |
>
> `loader.tree` keeps its meaning, including `base()` and `edit`. The page
> and server runtimes each provide the new key.
>
> ```ts
> /** One entry, as its template has it and as it should load now. */
> export interface EntryPut {
>   /** What goes in the template. */
>   template: LoaderEntry;
>   /** The same entry with the saved changes laid over it: off, config. */
>   now: LoaderEntry;
> }
>
> export interface EntrySwap {
>   /** Entries added or replaced, by id. A new one goes last. */
>   put?: EntryPut[];
>   /** Ids taken out of the template and the tree. */
>   remove?: string[];
> }
>
> export type SwapResult =
>   /** Every entry changed, and `keep` finished. */
>   | { ok: true; reloaded: string[] }
>   /** Not changed. What ran before runs again, except what is `stuck`. */
>   | { ok: false; at: "plan" | "import" | "unload" | "apply" | "keep" | "restore"; message: string; stuck: string[] };
>
> /** `loader.entries`. */
> export interface LoaderEntries {
>   /** What `base()` gives, with every change made by `swap`. */
>   template(): LoaderEntry[];
>   /**
>    * Changes these entries, or none of them. `keep` runs after the new
>    * ones start and before another edit can run. If it throws, the old
>    * ones are put back. It must not edit the tree or swap.
>    */
>   swap(change: EntrySwap, keep?: () => Promise<void>): Promise<SwapResult>;
>   /** Calls `on` after the template changes. */
>   watch(on: () => void): Dispose;
> }
> ```
>
> **Rules**
>
> - Every new module is imported before anything unloads. Addresses must
>   change when their code changes; the loader doesn't make new ones.
> - A swap takes one turn with `edit` and hot reload. `keep` runs in that
>   turn, so it can't call either: it would wait for itself.
> - A new entry fails the swap if its state is `failed`, or if it is
>   `waiting` and the entry it replaces wasn't. So does any other active
>   entry that becomes failed or waiting.
> - If undoing anything fails or takes too long, the entry is `stuck`. It
>   and entries that can't unload because of it don't start until the host
>   restarts. The swap never starts a new version while an old one may
>   still be cleaning up. An `edit` that names a stuck entry is kept in the
>   tree, but the entry doesn't start.
> - To go back, it starts new fibers from the old modules. What they held in
>   memory inside `apply` is lost. If one can't start, it is `failed` and
>   the result's `at` is `restore`.
> - Users of a changed entry's capabilities unload and load by the usual
>   rules. Other entries aren't touched. This isn't a write transaction:
>   other plugins can act while the entries change.
> - `switch` and `page` lay their changes over `template()` and follow
>   `watch`. If one is out of date while a swap runs, it reads the
>   template again in its own turn before it edits.
> - Injecting this, like `loader.tree`, means trusting the plugin with
>   every other plugin.
>
> **Kernel change:** a fiber keeps the undo errors and timeouts it already
> reports, so the swap can read them. Reports and the 5 s limit stay as
> they are.
>
> **How we'll see it working:** the Plugins view keeps an added entry when
> another is switched, on both sides. A version that fails to import or
> start leaves the old one running and says why. A plugin that won't unload
> shows "off until a restart". Tests cover each `at` value, taking turns
> with edits and hot reload, saved off states and config, users of changed
> entries, and stuck plugins. The frozen spec test passes.
>
> **Not in this:** copies, installing, checking code, page and server order,
> or stopping a removed plugin that kept a capability.
>
> **Decisions needed**
>
> 1. A new key (recommended), or a changed `base()` and `edit`? They keep
>    the meaning existing plugins rely on only with a new key.
> 2. Should a failed unload leave a plugin off until a restart
>    (recommended), or start the other version anyway?

## Comment on calls and watches

Posted on 30 Nov 2026 as [a comment on issue 82](https://github.com/AlexReiner98/archipelago/issues/82#issuecomment-7282881562),
and edited on 1 Dec to name the part instead of numbering it, with this
text. If the two differ later, go by the comment. Its questions are open,
and it doesn't approve building that part.

> **For discussion: `action.changed`, for a call whose plugin changes while
> it runs**
>
> This is the first half of calls and watches, one part of the plugin
> install design. Nothing is built.
>
> **Why**
>
> An action can take a while. If its plugin is swapped, reloaded or turned
> off before it ends, its old code can still save a change. The new version
> may expect different data, or the plugin may be off.
>
> On `416d20f`, tests in memory with the real loader, graph and action
> plugin showed:
>
> | When its plugin changes while the action runs | Today |
> |---|---|
> | The plugin is swapped for a new version | Saved |
> | The plugin is turned off | Saved |
> | Another plugin's action had already called it, and is still running | Saved, with what it wrote |
> | The same code reloads, because a capability it uses has changed | Saved |
> | The action only reads | Its answer comes back, and nothing is saved |
>
> **Proposal**
>
> The action plugin remembers the exact registration of each action a call
> uses, nested ones included. Just before it gives the change to the graph,
> it checks that each one is still there. If one has gone or been replaced,
> even by the same code, the whole call is refused and none of its changes
> are saved:
>
> ```ts
> { code: "action.changed",
>   message: "shop.optimize changed while this ran, so nothing was saved to the map. Anything it did outside the map wasn't undone: check before trying again.",
>   by: { plugin: "action" },
>   detail: { changed: ["shop.optimize"] } }
> ```
>
> - **Every action used counts**, including one that only read, because its
>   answer may have shaped what is saved.
> - **The same code counts too.** A reload can change what the plugin holds
>   in memory or which capabilities it uses, and the code can't show whether
>   that matters.
> - **An action that writes nothing isn't refused**, even if its plugin
>   changed. Its answer may come from the old code.
> - **If the action fails or is refused for another reason**, that reason
>   comes back instead.
> - `action.attest` and undo follow the same rule.
> - **Nothing retries by itself.** The call may already have done something
>   outside the map.
>
> **What it doesn't cover**
>
> - **Work outside the map isn't undone, and paid work can be lost.** For
>   example, in `archipelago-apps`, the explain plugin's game action waits
>   for a model, then writes the result. If it or another action used in the
>   call changes while it waits, the reply is paid for but not saved as an
>   explanation. Running it again pays again. That is the cost of not saving
>   with old code.
> - **A change already given to the graph is still saved.** The graph saves
>   one change at a time. In a test, a change waiting its turn was saved
>   after an action it used was swapped. Stopping that would need a check in
>   the graph's write path.
> - **It covers only registered actions.** If an action uses a capability
>   whose provider changes, but none of the actions it used is registered
>   again, this doesn't see it. (A plugin that injects the capability
>   reloads, so its own actions do change.) Old code can also still use
>   capabilities it kept. That needs its own proposal.
>
> **The contract**
>
> There is no new capability, and no type in `spec/action.ts` changes. A
> refusal's code is already any text. `spec/action.md` would add
> `action.changed`, proposed for edition 13. Edition 11 added the
> `action.input` refusal, but with a new type for its detail, so it isn't
> quite the same. **It does change when an existing call is refused:** a
> call that would be saved today wouldn't be. Accepted meanings can't
> change, so question 1 below has to be settled first.
>
> **How we'll see it working:** Activity shows the refusal when a person's
> undo gets it. Agents see its code and message. The Plugins view shows the
> last one for each plugin, kept in memory until a restart. Tests cover
> each case above, plus nested calls, `action.attest`, undo and a change
> already given to the graph.
>
> **Decisions needed**
>
> 1. **Can `action.invoke` start refusing these calls?** Recommended: yes,
>    documented in edition 13. The contract already says that a call
>    "applies or is refused", and its types stay the same. If that counts
>    as changing its accepted meaning, it needs a new capability, and
>    callers of `action.invoke` aren't protected until they move to it.
> 2. **Refuse, or save and say the plugin changed?** Recommended: refuse.
>    Saving keeps paid work, but lets code that has been replaced or turned
>    off change the map.
> 3. **Does reloading the same code count?** Recommended: yes. It can refuse
>    some calls that would have been fine, but nothing can tell which.
> 4. **Where should it check?** Recommended: just before the change is given
>    to the graph, in the action plugin. A later check would also catch
>    changes waiting in the graph's queue, but it would need changes to the
>    graph's write path. That can be a separate proposal.

`action.changed` and the bridge's new protocol don't add a spec capability.
The refusal's new code changes when an existing call can be refused, so it
goes in [action.md](../spec/action.md) and is discussed in the same issue.
`installed` is a plugin's own flavour, so it doesn't need a new edition.

## Decisions

| | Decision | Pick |
|---|---|---|
| 1 | Which option? | **Chosen on 30 Nov 2026: B.** Safe swap and folder reload are merged. The other parts are still a proposal |
| 2 | `loader.entries` and the small kernel change? | **Chosen on 30 Nov 2026: yes, to build and test on a branch.** It is merged as part of safe swap, but the edition isn't accepted. Being discussed in [issue 82](https://github.com/AlexReiner98/archipelago/issues/82) |
| 3 | Who can choose where plugins come from? | **A list on this computer, empty at first, changed only by a command.** Any commit from a listed source then installs with no review. Without the list, anything that can act on the map can install code from anywhere |
| 4 | What if a plugin won't unload? | **Chosen on 30 Nov 2026: keep it off until a restart**, whatever effects it declares. That is safer than running two versions at once |
| 5 | What if an update doesn't fit existing data? | **Put it back, unless the call says `misfits: true`.** Going back, undoing and removing always go ahead and report it |
| 6 | Should a view that fails in one browser roll the server back? | **No.** Show the failure and a **Back** button |
| 7 | Plugins that write files? | **Leave them out at first** (`install.writes`), so `written`, `placed` and `lean-write` can't be installed. Add them once ledger formats are agreed |
| 8 | How many old copies? | **Three for each plugin**, deleted only at start |
| 9 | Browser tests? | **Add a browser runner with Install**, or check those acceptance steps by hand. It would be a new development dependency, so it needs its own decision |
| 10 | Live? | **Nothing now.** Return to it once the plan that is on hold is done and all of this works on a scratch map |

## Open questions

- **Items only for this map.** How can sync leave them out? `page` and
  `server` items have the same question, though they can't load new code.
- **Capabilities kept after unloading.** Should a provider refuse a plugin
  that has unloaded? Doing that everywhere changes kernel behaviour for
  cleanup code too, so it needs its own proposal.
- **Ledger formats.** Where should the `"ledgers"` field be agreed, and how
  do plugins test it? This waits for the current ledger work.
- **Checking in a browser.** Would a hidden page that imports the new view
  find problems that Node can't? It would run the code in the person's
  browser.
- **The core as a source.** Could `promote` check a map's installed copies
  against a new core before it restarts?
- **`typescript` at run time.** The check needs a parser. Should it move
  from development to regular dependencies, or should the check be simpler?
- **Very large groups.** Most of the loop moves as one. Is splitting its
  shared code worth it?

## How this was checked

### Read

In the core at `c93a4cb`:

- **Runtime and app:** `folders.ts`, `node.ts`, `loader.ts`, `hmr.ts`,
  `core.ts`, `serve.ts`, `browser.ts` and README in `runtime/`; `server.ts`,
  `boot.ts` and `tree.ts` in `app/`.
- **Spec, guide and scripts:** `spec/loader.*`, `spec/effect.*`,
  `guide/trust.md`, `guide/live-and-dev.md`, and `snapshot` and
  `sourceOf` in `scripts/maps.ts`. Only the `plugins` lines of
  `scripts/archipelago.ts` were found by search.
- **Plugins:** all of `page`'s code; the server side of `switch` and
  `serving`, and part of `serving`'s page side; the action plugin's
  registration and calls; the types plugin; the bridge (its client and most
  of its server); parts of `docs`, `find`, `graph`, `history`, `schema`
  and `sync`, with the schema's check only in part. `code`'s process file
  was only searched for its limits.
- **SDK:** its README and `check.ts`, and most of `testing.ts`.

Elsewhere: in `archipelago-apps` at `b7329c3`, the manifest, part of
`shop`, and the imports, through Git objects; in `archipelago-loop` at
`397ffbd`, the manifest and imports, the same way; issue 71; and
notes on an earlier experiment and the plan for live. Unmerged work wasn't
read.

### Run

On Windows, with Node 24.13.1, on 30 Nov 2026. Everything used throwaway
files, with **no live map, copy of live, real connected folder or
server already in use**. E1 to E7 and E9 ran in memory with the real
`NodeHost`, on 14 of the core's plugins and test plugins. E8 and E10
used a real server process with the core's tree, with writers off and an
empty scratch data folder. It was stopped by its pid, and its ports were
checked to be closed. In E1 to E4, E9, E10 and E13, v1 was a copy of
`b7329c3`. The other versions were copies changed for the test. E13's extra
failure cases, E5 to E8 and the replacement in E3 used small test plugins.

| | What was tried | Result |
|---|---|---|
| E1 | Add `shop` v1, then change it to v2, where only `plan.ts` differs | The new `plan.ts` ran and 1 machine stayed. No other plugin reloaded. The update took 76, 273 and 101 ms in three runs. The first had no machine in it, as its sample input was wrong |
| E2 | Then turn off `views` with `switch.set` | `shop` was **gone from the tree** |
| E3 | Replace a running `shop` with a version that has a missing export. Separately, replace a small running test plugin with one whose `apply` throws | `failed` both times, and the old version wasn't running. `shop` was also added fresh in a version whose `apply` throws: it failed, and editing v1 back worked, with its machine |
| E4 | Fix that missing export at the same address, remove the plugin and add it again | It still failed, with the same error |
| E5 | Change the plugin that provides a capability another one uses | The user reloaded and heard v1 then v2. Its module ran once. No other plugin reloaded |
| E6 | Change a plugin while one of its actions is running | v1's action still saved its change |
| E7 | Change a plugin whose undo takes 600 ms, with the limit set to 200 ms | Reported and skipped. Order: v1 wrote, v2 wrote, **v1's cleanup ran**. This used a list in memory, not a real file |
| E8 | Add a plugin that serves a key to pages, watch the key over HTTP, then change the plugin | `/caps` listed it after it was added. Calls reached v2, but the watch heard **0** updates in 600 ms, after v1's had arrived. The test used HTTP, and didn't check the page's own client, whose single `/caps` read was found in the code |
| E9 | Import `typed` from two copies | CallFailed differs between them, and `instanceof` is false |
| E10 | In a browser page that stayed open, change `shop`'s view from v1 to v2 with `host.loader.edit`, then make an unrelated `page.set` | v2 and its `plan.ts` loaded, no other plugin reloaded, and the page didn't reload. After `page.set`, `shop` was **gone**. The server ran v1 throughout, and nothing here tested its order with the page |
| E11 | Group the entries in each manifest with a throwaway script, and run the SDK's check on apps | The groups [above](#what-moves-together). 145 problems in apps, 3 of them in `shop`. The script doesn't follow imports worked out as they run. Its grouping by folder used each entry's first folder |
| E12 | Compare shop/plan.ts from `git cat-file` and `git archive` | Different hashes with `core.autocrlf=true`. The same with it off |
| E13 | Import versions in a limited second process | As [above](#checking-before-the-switch): v1 took about 2.1 s, and the rest took 0.9 to 1.9 s. This imported modules and never ran `apply` |
| E14 | Flush a folder with Node on this Windows computer | `EPERM` |

E1 to E7 and E9 ran three times. The last run had the sample input fixed
and finished all of them, and `history.verify` found 0 differences at the
end. The second run's output was only read up to E6.

An earlier experiment added and removed the same version of `shop` on cores
`3839342` and `c93a4cb`. It also ran the shop's tests on `3839342`. Those
weren't run again here.

On 30 Nov 2026, these ran on `416d20f` in memory, with the real loader,
graph, action, types and record plugins. The plugins that changed were
small test plugins:

| | What was tried | Result |
|---|---|---|
| C1 | Swap a plugin while its action runs | The old action's change was saved |
| C2 | Turn it off while its action runs | Saved |
| C3 | Swap it while an action that only reads is running | The old version's answer came back, and nothing was saved |
| C4 | Another plugin's action calls it and goes on running. Swap it before that action ends | Saved, with what it wrote |
| C5 | Its action does something outside the map (a list in memory), then the plugin is swapped | Both happened: the outside step, and the save |
| C6 | Swap what it uses, so the same code reloads while its action runs | Saved |
| C7 | Another plugin's action calls it, ends, and gives its change to the graph, where it waits behind another. Then swap the plugin | The call hadn't answered when the swap finished. Its change was saved after that |

### Assumed, or not tested

This is what the design's experiments left out. Safe swap and folder reload
were built after most of them, and say above what was checked.

- When the design was written, nothing in it was built. The install plugin,
  copies, running.json, page order and check on old pages still aren't. The
  acceptance test wasn't run.
- **Forced stops, power cuts, and flushing and renaming files** weren't
  tested. Their tables come from the proposed order.
- Offline, frozen and late pages, and the page's own bridge client when a
  key changes, weren't tested.
- A real plugin with outside effects wasn't loaded. No real model, skill,
  setting or Git exclude file was touched.
- Private repositories, Git errors, fetching one commit, and large or odd
  repositories weren't tested. Copies here came from `git archive` and
  were only for experiments, so they didn't have the committed bytes.
- Changed types and data, and syncing `installed` items, weren't tested.
- Limited processes were only tried on Windows with Node 24. The project
  supports Node 22.18 or later, whose limits weren't checked. On a version
  without them, the check would only have the separate process and time
  limit, and it would say so.
- Memory used by old modules wasn't measured. Nothing ran on Linux or
  macOS, or with live's plugins or data.
- Line counts, the 20 MB, 5,000-file, 1,000-item, 2 s and 5 s limits, and
  keeping three copies are starting points.
