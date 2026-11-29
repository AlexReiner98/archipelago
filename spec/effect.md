# effect

What a plugin does outside the map, declared so it can be shown before it
happens. `history.undo` takes back changes to the map, but not everything a
plugin does outside it: a prompt sent to a model stays sent. Edition 13.
Types: [effect.ts](effect.ts).

This is a format, not a capability. A plugin carries a fixed list of
effects beside its `about`, and the loader imports plugins that are turned
off, so the list can be read before a plugin runs. The kernel does nothing
with it.

## Declaring them

```ts
const summary: Plugin = {
  id: "summary",
  about: "Writes a short summary after each reply.",
  effects: [
    { does: "Sends the reply to a model.", starts: "By itself, after each reply.", undo: "no" },
    { does: "Sends the text you choose to a model.", starts: "When someone runs summary.make.", actions: ["summary.make"], undo: "no" },
  ],
  // inject, apply
};
```

- **What is an effect:** a file written outside the map's own data, a
  process started, or anything sent to another service. Reading a file or
  running a command that only reads is not one. Neither is keeping the
  map's own data and records, or a page's settings in the browser.
- **`undo`** is what happens when the change that led to the effect is
  undone. `yes`: all of it is taken back, though maybe not at once (a
  writer may do it the next time it brings its files up to date).
  `partly`: `note` says what stays. `no`: none of it is, or there is no
  change to undo, since an action that writes nothing to the map makes no
  change set ([action](action.md)). What a plugin takes back as it unloads
  doesn't count.
- **`actions`** names the plugin's own actions that start it, never
  another plugin's. Absent or empty, no action starts it: it happens by
  itself.
- An action that has effects with different answers has an entry for each.
- The plugin that has the effect declares it. A plugin whose action leads
  to one through another plugin declares it too, under its own action.

## An irreversible action

An action is irreversible when any effect naming it has `undo: "no"`
(`irreversible` in the types). What it writes to the map can still be
undone. The mark isn't on the action's own declaration, whose types are
frozen, so `action.list` doesn't show it: whatever shows the mark reads the
list.

## It is a label

Nothing enforces a declaration, and a plugin can leave an effect out. An
empty or absent list means none declared, not that there are none, and
whatever shows it says so. It limits nothing: every plugin still runs with
the server's rights.

A declaration says what can happen, not that it did. No record is made
each time.

An effect of something that isn't a plugin (a harness's hooks, a command)
isn't declared here. It is described where a person sets it up or runs it.
