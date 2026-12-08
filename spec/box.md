# box

A plugin's page code the map doesn't trust, in a sandboxed frame. Edition
14, proposed. A page plugin runs in the page as the person at it: it reads
what they read and can do what they can. A box is the other way in, for
code nobody has vouched for (a member's own plugin on a shared map): it
draws in a slot like any fill, and reaches the map only through
messages, as the plugin. Types: [box.ts](box.ts).

The trusted way stays as it is: a plugin folder's `page` entries load into
the page itself ([runtime/folders.ts](../runtime/folders.ts)).

## What holds it

- **A frame with `sandbox="allow-scripts"`** (`SANDBOX`), never
  `allow-same-origin`. Its origin is opaque: it reads none of the page's
  DOM, cookies or storage, and a request it made would carry no session.
- **Served from another origin** than the page's, with the policy
  `boxPolicy(ancestors)` as a header: `sandbox allow-scripts` again, so a
  box opened on its own is held the same; `connect-src 'none'`, so it has
  no network of its own; scripts, styles and pictures from the box's own
  server only; and only the page's origins may frame it.
- **The page host**, a page plugin the map trusts, fills the box's slot
  with the frame and answers its messages. It knows a message is the
  box's by the window it came from, never by anything the message says.

## What reaches it

Messages, with `postMessage`, each carrying `channel: "archipelago.box"`
(`CHANNEL`):

| From the box | The host |
|---|---|
| `{ ready: true }` | sends the tokens |
| `{ id, key, method, args }` | calls it, if `BOX_CALLS` has it, and answers `{ id, value }` or `{ id, error, refusal? }` |
| `{ height }` | sizes the frame to it |

- **Calls**: `graph.read` `get`, `of` and `links` (bounded, as
  [graph](graph.md) says), and `action.invoke` `invoke`
  ([action](action.md)). Anything else is refused in the page, and never
  reaches the server.
- **As the plugin.** Every call is made as `boxActor(<plugin>)`,
  `{ id: "box:<plugin>", kind: "agent" }`, where `<plugin>` is the
  folder's name. Its change sets are the plugin's, not the person's, and
  undo takes them back like any other. An invocation's authority is
  always `of: "agent"`, the box's own judgment, whatever the box said: no
  person told it (`basis` is kept).
- **Seen by both** (edition 23, #155). A read gives only what the plugin
  sees that the person at the page sees too. The host makes the read as
  the plugin, then reads the same ids again as the person (which they may
  do anyway), and takes out each they don't get back: `get` keeps its
  place as `null`, as a missing id does, and a page keeps its `next`, so
  it may come back shorter than asked. On a map that enforces sight
  ([share](share.md), "Who sees what"), a member opening a plugin's view
  sees there only what they see anywhere else. It is both, not the
  person alone, so a view never gets what the person sees and the plugin
  doesn't, which it could write into the plugin's own items. An action's
  output isn't cut: it is the plugin's to give. On a map that enforces
  nothing, both see everything, and nothing changes.
- **Tokens.** The host sends `{ tokens }`, every token of
  [style](style.md) as the page has it where the frame is, on `ready` and
  each time they change (the style comes or goes, the scheme turns). The
  frame sets each as a custom property on its own root, so a box's sheet
  refers to `var(--fg)` as any view's does.
- The host posts to the frame with the target `*`, as an opaque origin
  can't be named. What it sends is the plugin's own answers and the
  tokens, nothing of the person's.

## A plugin folder's box

`archipelago.json` says it under `box`:

```json
{ "name": "chart",
  "box": [{ "name": "chart", "slot": "right", "title": "Chart", "src": "box/chart.html" }] }
```

`slot`, `title` and `when` are a fill's ([slot](slot.md)). `src` is the
box's HTML, inside the folder. A box's code uses the frame side
(`/@box/frame.js` on the box's server: `call`, `invoke`, and the tokens
set for it), or speaks the messages itself. The box's server also serves
the map's parts for a box, so it can look like any view: `/@box/ui.js`
(sdk/box-ui.ts, the markup of sdk/ui.ts in plain DOM) and `/@box/ui.css`
(their sheet, with the style's typeface from `/@box/fonts/`). They are
the box's own origin's, so the policy above holds; a box needn't use them.
