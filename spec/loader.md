# loader

The config tree as a capability. Edition 7, with `loader.entries` from
edition 13. Types: [loader.ts](loader.ts).

| Key | Gives |
|---|---|
| `loader.tree` | The tree now and as it started, each entry's state, edits, a watch |
| `loader.entries` (13) | The template with added entries, a swap that changes a group of entries or none of them, a watch |

The kernel's loader provides both, in each runtime: the page's and the
server's. In Cordis the loader is a plugin too, so plugins can edit the tree
the same way the host does.

- **`base()`** is the tree the host started with: on the page, the one the
  server serves (`pageTree()` in `app/tree.ts`, at `/app/tree.json`), as
  `app/boot.ts` started it.
  It never changes. The template a person's changes lie over is
  `loader.entries`' `template()`.
- **`edit(change)`** applies a new tree. Each fiber changes the least it can:
  a plugin turned off unloads, a new config reloads it, a move only reorders.
  `change` gets the tree copied entry by entry with configs shared (a
  server's config holds functions, which can't be cloned): give an entry a
  new config rather than change one in place.
- Injecting it means trusting the plugin with every other plugin. A UI never
  edits through it directly: a person's change is an action (`page.set`,
  or `switch.set` for both runtimes), which writes an item, and a plugin
  applies that item ([plugins/page](../plugins/page/README.md),
  [plugins/switch](../plugins/switch/README.md)). That way the change is journaled
  and undone like any other.

## Changing a group as one step

Edition 13, proposed and not accepted yet
([issue 82](https://github.com/AlexReiner98/archipelago/issues/82)). `edit`
unloads an entry before it imports what replaces it, and doesn't put it back
when that fails. `loader.entries` has a swap that does.

- **`template()`** is what `base()` gives with every swap's changes. A plugin
  that lays a person's changes over the tree uses it, and follows
  **`watch`**, so it keeps the entries added since. It reads the template
  again inside its edit: a swap may have changed it since it last looked.
- **`swap({ put, remove }, keep)`** changes every entry given, or none.
  - Each `put` is a plugin, not a group: `template` is what goes in the
    template, and `now` is the same one with the saved changes (off, config)
    laid over it. One already there keeps its place, and a new one goes last.
    One put as it already runs isn't touched.
  - **One turn.** No edit, hot reload or other swap runs partway through.
    `keep` runs in that turn, after the new ones start, so it can't use any
    of them: each would wait for the other forever. The tree and the
    template change only after `keep` finishes. If it throws, what ran
    before comes back.
  - **Imports come first.** Until every new module is imported, nothing
    unloads. Code that changed needs a new address: the loader makes none.
  - **What fails it:** a new one that fails, or that waits when the one it
    replaces didn't. So does any other that was active and now fails or
    waits, unless it only waits for something in `remove`, or for another
    that waits for that. Removing a plugin others use is allowed, and
    they wait.
  - **What ran before** starts again from the modules it had. It loses what
    it held in memory inside `apply`. If it can't start, it is `failed`, and
    `at` is `restore`.
- **Stuck.** If an undo of what unloads throws, or takes over 5 seconds, it
  may still be running. Starting another version beside it could let the
  old one's cleanup undo the new one's work. So the entry is `stuck`, and so
  is any it held up: they stay off until the host restarts, and the rest of
  the group comes back. `status()` says `failed`, with "Off until a restart"
  in its error. A later `put` of one is refused. An `edit` of one stays in
  the tree, but nothing starts. A new version that doesn't undo as it is put
  back is stuck too, and the old one doesn't start beside it.
- A plugin that didn't undo cleanly in an earlier reload is still running, so
  it is left as it is and the swap is refused (`at` is `unload`, with
  nothing in `stuck`).
- `at` says where it failed: `plan` (what was asked for, or an entry that is
  stuck already), `import`, `unload`, `apply`, `keep` or `restore`.
  `message` says why.
- **It isn't a transaction.** While entries change, other plugins still run,
  and can see one gone. Only what undo covers is put back. What a plugin
  wrote to the map or did outside it stays.
- **What it can't see:** an undo that returns but leaves something running,
  such as a timer added without an effect. An `apply` that never finishes
  holds the loader's turn, as it does in an `edit`.
- Injecting it means trusting the plugin with every other plugin, as
  `loader.tree` does.
