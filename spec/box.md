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
| `{ id, state: "get" }`, `{ id, state: "set", value }` | keeps the view's state (edition 26, below), and answers `{ id, value }` |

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
- **For the person at the page** (edition 24, #160; it replaces edition
  23's "seen by both", #155). Each call is made as the plugin for the
  person at the page: the bridge's `/call` names the plugin's agent as
  `actor` and `for: "page"`. The call is for them all the way down
  (`CallerFor.for`, and `caller.as` is theirs, [agent](agent.md) "Who a call
  is for"): on a map that enforces sight ([share](share.md), "Who sees
  what") the view reads what they see, an admin everything and a member
  what is shared with them, made by them or granted by their roles; a
  change is checked against their rights, its change set names them as
  `for` beside the plugin's `actor`, and what it makes is theirs as if
  they made it. An action the plugin runs at a distance, asked for a
  person, is for them too while the plugin answers it: the ask names
  them, and each call the plugin makes back naming the ask (`/call`'s
  `ask: { stream, ask }`, while it waits for its answer) is for them.
  Asked by an actor for no one else (a person, or another agent, such as
  a person's AI client or a script with their token), it is for that
  actor: the plugin reads back with that agent's sight, what it was lent
  and what it made. What the plugin does on its own, outside any call,
  is its agent's alone, and so is an ask its own agent makes. So a
  plugin a person uses may see what they see, during that use: installing
  it means trusting it with that ([trust](../guide/trust.md)). On a map
  that enforces nothing, everyone sees everything, and nothing changes.
- **Tokens.** The host sends `{ tokens }`, every token of
  [style](style.md) as the page has it where the frame is, on `ready` and
  each time they change (the style comes or goes, the scheme turns). The
  frame sets each as a custom property on its own root, so a box's sheet
  refers to `var(--fg)` as any view's does.
- The host posts to the frame with the target `*`, as an opaque origin
  can't be named. What it sends is the plugin's own answers, the tokens
  and the view's own state, nothing else of the person's.
- **While its plugin reloads.** An invocation of the plugin's own action
  (`<plugin>.…`) that is refused as not registered (`action.unknown`) is
  tried again by the host for up to 90 s, at first every quarter second,
  then every few seconds, and answered once it runs or the time is up
  (#173). The page may load a new version of the view before the new
  plugin has registered its actions; an action that wasn't registered
  never ran, so trying it again does nothing twice.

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

## A view's state

Edition 26, proposed (#172). When a plugin reloads, its view loads again
in a new frame, so whatever the person had in progress in it (a
half-typed edit, a pick, a place in a list) would be lost, and the box
can't keep it itself: its origin is opaque, so it has no storage, and a
new frame is a new window. So the page keeps it for each view:

- `{ id, state: "set", value }`: the view's state is now `value`, any JSON
  up to `STATE_MAX` characters (256 KB) as text. Answered `{ id, value:
  null }`, or `{ id, error }` for one too big, which keeps what was there.
- `{ id, state: "get" }`: answered `{ id, value }`, the last one set for
  this view, by this version of it or one before, or `null`.
- `{ state }` from the host, without an id: the one before set it again
  after this one read it, while this one loaded behind it. Sent once, as
  this one comes to the front, so nothing typed meanwhile is lost.

It is kept by the view (`<plugin>/<name>`), in the page only: never
written to the map, never sent anywhere, and gone when the page closes.
Each person's page keeps its own. In `/@box/frame.js` it is `state.get()`,
`state.set(value)`, and the event `state:changed` on the document, whose
`detail` is the value.

## WebAssembly

Edition 25, proposed (#164). A box that compiles WebAssembly (a compiler,
a codec, any library built to it) says so:

```json
{ "name": "typst",
  "box": [{ "name": "doc", "slot": "center", "src": "box/doc.html", "wasm": true }] }
```

Its page, and only its page, is served with
`boxPolicy(ancestors, { wasm: true })`: `'wasm-unsafe-eval'` is added to
`script-src`, and every other directive stays as it is. Without the flag,
`WebAssembly.compile` and `instantiate` are refused by the policy. The
box loads its module's bytes from its own scripts (a JS module with them
embedded), which `script-src 'self'` already allows: `connect-src` stays
`'none'`, and the box server serves no `.wasm`.

Why it doesn't widen the frame:

- `'wasm-unsafe-eval'` allows WebAssembly compilation only, never JS
  `eval` or `new Function`.
- A module reaches only the imports the box's own script hands it: no
  DOM, network or storage of its own, so it does nothing the box's JS
  couldn't already do. Compiling bytes that came in as data is no new
  power either: the box could already interpret them in JS.
- The walls stay: an opaque origin, no network, framed only by the page's
  origins, and only `BOX_CALLS` reach the map.
- What it costs is more of the browser to reach (its wasm compiler, beside
  the JS one) and code that is harder to read. So it is opt-in, and seen:
  the views menu says a view runs WebAssembly
  ([plugins/views](../plugins/views/README.md)).

## Saving a file

Edition 27, proposed (#170). A box that makes a document (a PDF it
compiled, a table as CSV) can give it to the person, if it says so:

```json
{ "name": "typst",
  "box": [{ "name": "doc", "slot": "center", "src": "box/doc.html", "wasm": true, "download": true }] }
```

Its frame is `sandbox="allow-scripts allow-downloads"` (`boxSandbox({
download: true })`), and its page is served with `boxPolicy(ancestors, {
download: true })`, `allow-downloads` in the policy's `sandbox` too: a
browser holds a frame to both, so both say it. Then a link the box makes
to a file of its own (`<a download>` to a `blob:` or `data:` URL) is saved
as any download is, where the person's browser saves them. Without the
flag the browser saves nothing.

Why it doesn't widen the frame:

- It adds no way out but the file, and the file is the person's: the
  browser saves it, and shows it saved. Nothing leaves for a server:
  `connect-src` stays `'none'`, and the frame still opens no window
  (no `allow-popups`, unless it declares `links` too, below) and
  navigates nothing above it.
- What the box could already show the person it can now hand them. A file
  can carry what the plugin read for them, as its view already shows it.
- It is opt-in and seen: the views menu says the view can save files to
  the person's computer ([plugins/views](../plugins/views/README.md)).
  A box may declare `wasm` and `download` both.

## Opening a link

Edition 30, proposed (#200). A box that shows links to pages outside the
map (a paper's references, a product's page) can open them in a new tab,
if it says so:

```json
{ "name": "research",
  "box": [{ "name": "guide", "slot": "center", "src": "box/guide.html", "links": true }] }
```

Its frame is `sandbox="allow-scripts allow-popups
allow-popups-to-escape-sandbox"` (`boxSandbox({ links: true })`, `LINKS`),
and its page is served with `boxPolicy(ancestors, { links: true })`, the
same in the policy's `sandbox`. Then a link the box shows with
`target="_blank"` (best with `rel="noopener noreferrer"`) opens in a new
tab when the person clicks it. `allow-popups-to-escape-sandbox` lets the
page in that tab be an ordinary page: without it, the tab would inherit
the box's sandbox, and most sites would not work there. Without the flag
the browser opens nothing.

What it doesn't change:

- Never `allow-top-navigation`: the box still can't move the map's page
  away. Never `allow-same-origin`: its origin stays opaque, and it reads
  none of the page's DOM, cookies or storage.
- `connect-src` stays `'none'`: the box itself still fetches nothing. The
  tab is the person's browser's, and what it loads goes to that tab, not
  to the box.

What it widens, and why it is opt-in and seen:

- A tab the box opens carries its address. So a box that declares
  `links` could put what it read for the person into a link's address,
  and the person's click would send it to that site. A browser opens a
  tab from a frame only on a person's click, by default (its popup
  blocker), so nothing leaves without one; but a click is all it takes.
- So it is asked for, never given: the views menu says the view can open
  web pages in a new tab ([plugins/views](../plugins/views/README.md)), and
  a person can see which views may. A box may declare `links` with `wasm`
  and `download`.
