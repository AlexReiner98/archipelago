# box

A plugin's page code the map doesn't trust, in a sandboxed frame
([spec/box.md](../../spec/box.md)). A plugin folder says its boxes under
`box` in its `archipelago.json`; each fills a slot like any view, and
reaches the map only through messages to the page, as the plugin, for the
person at the page (edition 24): their sight and rights apply, so a view
shows each person what they may see, and changes only what they may.

- [host.ts](host.ts), the page side (`box`): fills each box's slot with
  `<iframe sandbox="allow-scripts">` from the box server's origin, and
  answers the frame's messages. A message is the box's by the window it
  came from. Only `BOX_CALLS` pass (`graph.read` `get`, `of`, `links`;
  `action.invoke`), to the bridge's `/call` naming the actor
  `box:<plugin>` for the person at the page (`for: "page"`), so each
  change set is the plugin's, made for them (`HeaderFor.for`), and what it
  reads is what they see; an invocation's authority is always the box's own
  judgment. The style tokens go to the frame on `ready` and whenever they
  change. A box's view is the same across reloads of its entry, so it
  stays in use while the entry reloads; a new `version` in the entry (a
  host's generation of the plugin's code, added to the frame's URL as
  `?v=`) or a new `src` loads in a hidden frame behind it, with a thin
  line at the view's top, and the two swap in one step once the new one
  has loaded and its file is there. One that isn't there, or takes over
  30 s, leaves the one before, with a line saying so and "Try again". A
  frame is hidden until it has loaded, and takes the light scheme a box
  names by default, so it stays see-through over the page's own surface
  (no white in a dark page). One entry per folder with boxes (`boxEntries` in
  [runtime/folders.ts](../../runtime/folders.ts)); the page adds the
  bridge's address ([app/boot.ts](../../app/boot.ts)). A host that knows
  the plugin's repository gives it as `config.repo` (`acme/job-search`),
  and the views menu names it beside the plugin's views.
- [server.ts](server.ts), the server side (`box-server`): serves the
  folders' files on an origin of their own, three ports above the page
  ([app/server.ts](../../app/server.ts)), each with `boxPolicy`: a
  sandbox even when opened on its own, no network, framed only by the
  page's origins. A box that declares `"wasm": true` has its page served
  with `boxPolicy(ancestors, { wasm: true })`, so it may compile
  WebAssembly (`wasm` in its config, `wasmBoxes` in runtime/folders.ts;
  [spec/box.md](../../spec/box.md) "WebAssembly"). Nothing outside a folder. A folder with boxes and no
  `page` entries isn't served on the page's origin at all.
- [frame.ts](frame.ts), the box's side, at `/@box/frame.js`: `call` and
  `invoke`, the tokens set on the box's root as they come (firing
  `style:changed`), and the frame sized to its content. The host puts the
  frame in a box that fills the slot and scrolls when the content is taller.
- The map's parts for a box: `/@box/ui.js` ([sdk/box-ui.ts](../../sdk/box-ui.ts),
  the markup of `sdk/ui.ts` in plain DOM) and `/@box/ui.css` (the parts'
  sheet, `UI_CSS`, with the style's typeface from `/@box/fonts/`), so a
  box looks like the rest of the map. Link the sheet; import the parts.

```json
{ "name": "chart",
  "box": [{ "name": "chart", "slot": "right", "title": "Chart", "src": "box/chart.html" }] }
```

```js
// box/chart.js, loaded by box/chart.html as a module
import { call, invoke } from "/@box/frame.js";
import { page, head, status } from "/@box/ui.js"; // with <link rel="stylesheet" href="/@box/ui.css"> in chart.html
const [item] = await call("graph.read", "get", [["i_1"]]);
await invoke({ action: "items.create", input: { type: "work", title: "Seen" }, reason: "the chart marked it" });
```

Tested in `test/box.test.ts` (the calls, the policy, a folder's boxes, and
an action through a real bridge credited to the plugin),
`test/box-swap.test.ts` (the swap's rules, and a box updated twice in
headless Chrome or Edge: the one before shows until the new one has loaded,
and a version that isn't there leaves it) and
`test/box-browser.test.ts` (in headless Chrome or Edge: the box draws in
its slot, gets the tokens, reads and acts as the plugin, and reaches none
of the page's DOM, cookies, storage or network).
