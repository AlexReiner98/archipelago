# plugins

The plugins a map was given from the map itself, in the Plugins view or by
an agent. Edition 21, proposed (#122); workspaces, edition 31, proposed
(decided 18 Dec 2026). Types: [plugins.ts](plugins.ts).

A map of one's own adds a plugin folder from the command line, and a host
runs plugins its own way. Neither was a declared action, so neither was in
the map's history, and the Plugins view could add nothing. Here a plugin
given is an **item on the map**, and every change to it goes through an
action:

- Each is an item of the flavour `plugin` (base `record`): its `name`,
  `source` (a folder or a repository's address; not `from`, which would
  make it a link), `by` (who gave it),
  and `generation`. How it is going (`state`, `detail`, `go`, for a
  generation) is an item of its own, of the flavour `plugin-state`, whose
  `plugin` is the plugin item's id.
- Given and not taken off, it is `current`; taken off, `superseded`.
- **Whatever runs the map follows the items**: it fetches or reads each
  current one and starts it, starts it again when its `generation` moves,
  and stops one that is superseded or gone. It says how each is going with
  `plugins.state`. A map with nothing that follows them takes none
  (`kinds` is empty), and the Plugins view offers no way to add one.

A format, not a capability: nothing is injected, as with [box](box.md).

## The actions

Registered by the plugin that keeps the items. Each is recorded like any
action, with its actor and authority.

| Action | Input | What it does |
|---|---|---|
| `plugins.add` | `{ from }` | Gives the map a plugin. `from` is a folder or a repository's address, of a kind the map takes. Its name is the folder's or the repository's, made a plugin's name (`PLUGIN_NAME`). Refused in words: a kind the map doesn't take, a name another source has, as many as the map runs. One taken off under that name from the same source comes back, a generation on. |
| `plugins.reload` | `{ name }` | Updates it to its source as it is now, a generation on, whatever was last checked: the item's pinned `version` goes, and what runs it fetches the source's default branch and starts it again, then says which version runs. Only the version and the generation move: never the source, the name or who gave it, and no other plugin. An agent may, as a person may (see "Versions"). The output adds `from`, the short version that ran. |
| `plugins.follow` | `{ name, follow }` | From a repository only. `true`: it follows its source's default branch (the default), unpinned, and takes the newest now when one is newer, a generation on. `false`: it is kept on the version that runs, pinned as `version`, until someone reloads it. Undo takes it back. |
| `plugins.remove` | `{ name }` | Takes it off (`superseded`): it stops, and what it added (types, actions, checks, views) goes with it, as when any plugin unloads. |
| `plugins.state` | `{ name, generation, state, detail?, go?, goWords?, runs?, newest? }` | Whatever runs it says how it is going: `installing`, `running`, `failed` or `stopped`, with why in words; the version that runs (`runs`), and the newest at its source (`newest`, kept until said again). Refused for an older generation. |
| `plugins.write` | `{ name, files: [{ path, text }] }` | A workspace only (edition 31): writes each file's text, or removes it (`text: null`), as one change set; a write that changes nothing writes none. Refused in words: a path that isn't a workspace's (`FILE_PATH`), a text over `FILE_TEXT_MAX`, more than `WRITE_FILES_MAX` files at once or `WORKSPACE_FILES_MAX` in all, a plugin taken off. Output `Written`. |
| `plugins.files` | `{ name, text?, limit?, after? }` | Writes nothing (edition 31): a workspace's files, a page at a time (`LIMIT_MAX`), each with its path, size and hash, and its text when `text` is true, with the workspace's `fingerprint`. |
| `plugins.list` | `{ limit?, after? }` | Writes nothing: `{ kinds, help?, items, next? }`, the plugins given a page at a time (`LIMIT_MAX`), each as `Given`. `help` is where to read how to make a plugin for this map, when what runs it gives one (the Add line links it). |

## Workspaces

Edition 31, proposed. A **workspace** is a plugin whose code is not
fetched from anywhere: its files are items on the map. `plugins.add {
from: "workspace:<name>" }` gives the map an empty one, where the map takes
the kind `workspace`. Each file is an item of the flavour `plugin-file`
(`path`, `text`), `part_of` the plugin's item, its id fixed by the plugin's
and the path, so a path is one item. `plugins.write` writes them, and
removes them, as one change set: every write is in history with its actor,
and undo takes it back. There is no git and no reload. A write touches
only its own files, so any write can be undone on its own, as long as no
later write changed the same file.

`plugins.files` gives the workspace's `fingerprint`, a hash over every
file's path and the hash of its text, so it changes with any write and
with any undo. Whatever runs the map reads it every few seconds without
the text; when it is not the one it last read, it reads the files with
their text and makes its copy of the folder the same, then loads the change as a folder
plugin's edit is loaded, at once: a changed module is reloaded, an entry
added to or taken from `archipelago.json` is loaded or unloaded, and what an
unloaded entry added goes with it. It starts the plugin again only where
loading in place can't do it (its packages changed, or a plugin didn't
unload cleanly), and says so with `plugins.state`. `generation` still moves
at add and reload, and a reload of a workspace starts it afresh from its
files. A workspace has no versions: `runs`, `newest` and `follow` are for
repositories.

A workspace runs where the map's repositories run (a host's box), with the
same trust: what may change the plugin's item may write its code, and that
code runs as soon as it is written.

## Versions

A plugin from a repository runs one commit of it: a **version**
(`Version`: `id`, the commit's full hash, `VERSION_ID`; `at`, when it was
made; `words`, its first line). Whatever runs the map says, with
`plugins.state`, which version runs for the generation (`runs`) and the
newest on the source's default branch (`newest`). It checks the source now
and then, on its own schedule and politely (the hosted box: every 10
minutes at most, with the source's cache headers), never because a page
was opened: views and agents read only the map.

`plugins.list` gives each plugin `runs`, `newest`, and `newer` when the
newest isn't the version that runs (or that is wanted), and isn't older
than what runs (both dated: a check from before a fetch of the head). The
Plugins view says it on the plugin's row ("A newer version is available:
2222222, 3 h ago"), with Reload as the view's primary button, and the top
bar says it on every view; an agent reads it in `plugins.list` and in the
`plugins` tool.

A reload takes the item's pin off, a generation on: whatever runs it
fetches the source's default branch as it is now, so a push is taken at
once even when its last check of the source came before it. Whatever runs
it fetches `want`: the pinned `version` (`plugins.follow` false pins what
runs), else the version it said ran at that generation (`ran`, on the
state item, for the last 20), else the head.
So undoing a reload goes back to the version before, even the first time,
when nothing was pinned yet. A version is only ever a commit of the
source's default branch as fetched: whatever runs it checks out only what
its clone of that branch holds.

Who may reload is who may change the plugin's item, as for any action: on
a map that names its owners, its owners and the agents they lend their
rights to (`share.self`, `acts_for`); a plugin given by a member, that
member and their agents. Nothing more: a reload can't change the source,
so it can't bring code from anywhere new.

What following and undo act on is what was said with `plugins.state`, so
only whatever runs the map may say it: a map that names its `runner` (the hosted box,
`agent:box`) refuses `plugins.state` from anyone else (`plugins.runner`).
Each plugin has one state item, its id fixed by the plugin's
(`<plugin>_state`): an item written by hand can't pass for it. The state
item records the source it was said of; given again from another source,
what was said of the old one (`newest`, `ran`) and its pinned `version`
are dropped. An agent reads the newest's hash and date, never the commit's
words: those are the repository author's, not the map's.

## Following the source

A plugin from a repository **follows** its source's default branch unless
a person keeps it on its version: the item's `follow` is absent (follows)
or `false` (kept). `plugins.list` gives `follow` for each from a
repository, and `update` when whatever runs the map should reload it now:
it follows, it is on, the newest isn't the version that runs or is
wanted, that newest isn't older than what runs (both dated: a check from
before a fetch of the head is never followed back), and no undo went back
from it. Whatever runs the map then calls `plugins.reload` itself, as
itself, so the update is a change set in history like a person's, with
its actor, and undo takes it back. The hosted box does this on the first
pass after it sees the new commit: it checks a plugin's source every few
seconds for a while after the plugin was added, reloaded or updated (and
every 10 minutes otherwise), so a push while someone works on it reaches
the map within seconds.

An undo of an update (or of any reload) **stays**: following doesn't take
the version gone back from again (`passed` on the state item, written
when whatever runs it next speaks for the earlier generation; until then,
what was said for a later generation). The next newer version is followed
again. A person may still reload to it, and turning `follow` on again
takes the newest at once.

Kept on its version (`follow: false`), a newer one waits on a person, as
before: "A newer version is available", Reload. Following runs new code
that nobody looked at, from whoever may push to the default branch; that
is the trust already given when the repository was added (its head was
fetched then), and the box runs it sandboxed. A team that wants to look
first keeps the plugin on its version, or protects the branch on GitHub.

## Undo

Undo takes a change back as any other: the item moves back, and what runs
the map follows it. Undoing an add takes the plugin off, undoing a remove
gives it back, undoing a reload starts it once more, at the version before, and a plugin
that follows its source doesn't take that version again (see "Following
the source"). `plugins.state` writes
on the `plugin-state` item, never the plugin's, so an add can be undone
after the plugin started: what was said of it stays, of an item now gone. What a plugin did outside the
map while it ran is not undone ([trust](../guide/trust.md)).

## Waiting on a person

A plugin that can't go on without a person (a private repository, which
needs the host's sign-in with GitHub) is `failed` with a `detail` that
says so and a `go`, the address where they let it, with `goWords`, what
its button says (60 characters at most; absent, "Let it go on"). The view
shows it as waiting on them, not as broken: the detail in plain words, and
the way on as the card's one button, opened beside the map. Once they
have, what runs it tries again by itself, and the view reads again as soon
as the person comes back to it.
