# Trust

What keeps your map and your computer safe today, what doesn't, and the
principles for what comes next. A plugin runs one of two ways:

- **From your own trusted folder, with no sandbox.** Every plugin in this
  repository or a plugin folder you keep runs in the server, with its
  rights, so only load plugins you trust ([SECURITY.md](../SECURITY.md)).
  This is how a map one person keeps runs its plugins.
- **At a distance, sandboxed.** A map a team shares takes plugins from
  GitHub repositories connected through the GitHub app. They run sandboxed,
  in the host's box: their views in a sandboxed frame, their server side
  outside the map, reaching it through a few calls
  ([Plugins for a shared map](shared-maps.md)).

The rest of this page is mostly about the first: what holds a plugin you
trust in check, and what doesn't.

## The idea

Reversibility protects the data. Isolation protects the host. Archipelago
means to use each where it belongs, and never a review queue. Isolation is
the host's, at a distance; a plugin in a trusted folder has none yet.

Changes to the map are covered: each is a declared action, journaled in
full and undone by its inverse. Undo doesn't cover four things:

1. **Effects outside the map**: a file written, a prompt sent to a model.
2. **Reads**: nothing un-reads what a plugin has seen.
3. **Liveness**: a plugin stuck in a loop stops the server or the page.
4. **Enforcement**: a plugin can import its way around capabilities.

## What there is today

This is for an owner running plugins they trust. It shows more and limits a
little. It doesn't stop a malicious or stuck plugin.

| Gap | Today | What it doesn't do |
|---|---|---|
| Effects | A plugin can declare its effects ([effect](../spec/effect.md)). The Plugins view shows them even while it's off, and marks an action irreversible when it has one that can't be undone | Nothing checks the list, so a plugin can leave one out. None declared isn't none. Nothing is delayed, or recorded each time it happens |
| Reads | A plugin can read with `graph.scoped`: only the types granted to it, each read recorded ([graph-scope](../plugins/graph-scope/README.md)). Its page in Plugins says whether it can read every type | It limits only a plugin with no other way to read the map. `graph.read` isn't limited or recorded. Nothing is granted by default, and no plugin here uses scoped reads yet |
| Liveness | Nothing | A stuck plugin still stops the server or the page |
| Enforcement | `ctx.get` refuses a key a plugin didn't inject | Imports and globals aren't limited: any plugin can import `node:fs` |
| At a distance | A box view runs in a sandboxed frame with no network; a plugin's server side can run outside the map and add through the bridge ([Plugins for a shared map](shared-maps.md)) | Isolating its server side is the host's job: here it is only a protocol |

An AI client and map sync's command aren't plugins, so they're described
where you use them. The map says what a connected client sends before you
connect it, and `npm run map -- sync` with no map named says what a sync
sends and what undo leaves.

Declared effects and scoped reads are proposed edition 13 of the
[spec](../spec/README.md). It isn't accepted yet, so they can still change.

## Principles

The direction, and mostly not built: "What there is today" says what is.

- **No human gates.** Safety comes from undo, scope and isolation, never
  from a change waiting for review. Every change still applies.
- **Every effect is a change.** An effect outside the map goes through a
  declared action and the journal, the same as a change to the map.
- **The world waits; the map doesn't.** A change to the map applies at once.
  An effect outside it waits out an undo window first, unless its action is
  marked trusted. Undoing it in the window cancels it.
- **What can't be undone says so.** An action whose effect can't be
  reversed is marked, and the Plugins view shows it, before it runs.
- **A capability list is a permission.** A plugin gets only the keys it
  injects, and that is enforced, not assumed.
- **Reads are bounded, scoped and recorded.** A read gets ids or a page
  (already the rule), only the types it was granted, and leaves a record.
  You can't un-read, so you limit and audit.
- **No plugin can stop the host.** Code that may hang runs where it can be
  killed.
- **Trust is earned, not installed.** This repository's plugins and the
  owner's own are trusted. A plugin from a shared map, another person, or
  an agent starts as a guest, and is promoted by the owner's choice or by
  its record.
- **The boundary stays optional.** Capabilities stay async and
  serializable, so a plugin moves between trusted and guest with no change
  to its code.
- **Keep it small.** Each of these is a plugin or a capability, not kernel
  code, except where the loader has to change.

## Later

None of this is built.

- **The outbox**, when an effect needs to wait: pending effects, an undo
  window, and cancel on undo. None found so far clearly needs it.
- **Compartments**, when the first plugin the owner didn't write arrives: a
  plugin gets only the keys it injects. Many plugins here import `node:`
  modules, so trusted ones need another way to do that work.
- **The guest tier**, at the same time, with guests in Workers:

| | Trusted | Guest |
|---|---|---|
| Who | this repository, the owner's own plugin folders | shared, imported, agent-written until promoted |
| Runs | in process, full speed | in a Worker, in Node or the page |
| Capabilities | the keys it injects, enforced by a compartment | the keys it injects, proxied over a message port |
| A hang | reported | the guest is killed, its effects torn down |
| Outside effects | through the outbox | through the outbox, never trusted |

## Open

- Are declared effects and scoped reads accepted in edition 13, or 14?
- Do effects that already follow the map, model calls and agent runs have
  to wait too? How long is the undo window, and is it per action?
- Compartments need Hardened JavaScript (`ses`), and the runtime has no
  dependencies. Does the kernel take one, or does a loader plugin?
- Is a guest promoted by a person only, or by its record in the learning
  loop too?

Issue 71 has the reasons for how effects are declared and reads are scoped.
A spec change is discussed first ([CLAUDE.md](../CLAUDE.md), "Rules").
