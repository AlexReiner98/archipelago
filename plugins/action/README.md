# action

The one way anyone changes anything. Provides `action.register`,
`action.list`, `action.invoke`, `action.attest` (edition 11),
`action.refusals` (edition 13), `action.guard` (edition 20),
`action.may` and `action.hints` (edition 22) ([spec](../../spec/action.md)); injects `graph.commit`, and should be the
only plugin given it, `graph.read`, to find an attestation's test, and
`graph.sight` (edition 18), to tell whose refusals a reader is given.

- A name must start with the registering plugin's id; a taken name is refused.
- Who called is the calling context's: the actor and run interception set,
  else `plugin:<id>` as the actor. The header's plugin is the one that
  registered the outermost action.
- When the reserved `history.undo` ran in the call, the header's `undoes`
  is the `change` it was given.
- What an action and the actions it `call`s write is one change set,
  committed when the outermost returns, or nothing. A refusal anywhere comes
  back as `{ ok: false, refused }`.
- An input is checked against the action's declared `input` before it
  runs ([input.ts](input.ts)): `type`, `required`, `properties`,
  `additionalProperties`, `items`, `enum` and `const`; anything else
  (`anyOf`, `$ref`, bounds) passes here. One that doesn't fit is refused
  `action.input`, its message each path and what it wants, its `detail`
  an `InputRefusal` (edition 11): a fix per path (`path`, `expected`,
  `example`) and the input with every fix applied. An example is what was
  given turned into the wanted kind where that is plain (`"3"` to 3, one
  value to a list of it), else the schema's `examples`, `default` or first
  `enum`, else a `<name>` placeholder; a key the schema shuts out is
  dropped. `fixLine` and `fixIn` write it after a refusal's words and read
  it back, for the mcp plugin and the harness.
- Before the outermost action of a call runs, after its input is checked,
  every guard added with `action.guard` is asked; one that throws refuses
  the call, recorded like any refusal. The share plugin guards with what
  roles grant.
- `action.may` asks each guard's second function, if it gave one, whether
  the caller may run each named action before any input: no if one says
  no (or throws, in its words), else yes with every `where` joined. Null
  for an action not declared now. The mcp plugin's `recall` says it of
  each action it finds ([mcp](../mcp/README.md)). A guard's answer goes
  when it unloads, with its check.
- `action.hints` gives the `readOnly` and `destructive` hints an action
  was declared with (`hinted`), only booleans, `{}` when it said none.
- `action.attest` runs an action on a test's word: the actor is
  `test:<id>` and the authority's basis `test <id> at <version>`. It is
  refused (`action.attest`) when the test isn't on the graph or the
  version is missing. The item page's history marks such a change ▲ with
  the version.
- `action.refusals` records every call answered `{ ok: false }`
  ([refusals.ts](refusals.ts)): in memory, the newest `config.keep`
  (1000), gone when the plugin reloads. Its page half,
  [view.ts](view.ts), shows them on each plugin's page in the Plugins view:
  the ones it refused, and on action's own page every one, with who called,
  what, who refused and why. Where sight is enforced (plugins/share), a
  reader who doesn't see the whole map is given, listed or watched, only
  the refusals of calls they made: another's may name and describe items
  they can't see. An owner is given every one.
