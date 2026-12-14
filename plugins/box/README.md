# box

A plugin's page code the map doesn't trust, in a sandboxed frame
([spec/box.md](../../spec/box.md)). A plugin folder says its boxes under
`box` in its `archipelago.json`; each fills a slot like any view, and
reaches the map only through messages to the page, as the plugin, for the
person at the page (edition 24): their sight and rights apply, so a view
shows each person what they may see, and changes only what they may.

- [host.ts](host.ts), the page side (`box`): fills each box's slot with
  `<iframe sandbox="allow-scripts">` from the box server's origin
  (`allow-scripts allow-downloads` for a box that declares `download`,
  `allow-popups allow-popups-to-escape-sandbox` added for one that
  declares `links`: `boxSandbox`), and
  answers the frame's messages. A message is the box's by the window it
  came from. Only `BOX_CALLS` pass (`graph.read` `get`, `of`, `links`;
  `action.invoke`), to the bridge's `/call` naming the actor
  `box:<plugin>` for the person at the page (`for: "page"`), so each
  change set is the plugin's, made for them (`HeaderFor.for`), and what it
  reads is what they see; an invocation's authority is always the box's own
  judgment. An invocation of the plugin's own action (`<plugin>.…`) that
  isn't registered, as while its plugin reloads, is tried again for up to
  90 s (`REGISTER_MS`, #173) before the box hears the refusal. The style
  tokens go to the frame on `ready` and whenever they change. Each view's
  state (`held`, edition 26, #172) is kept in the page by the view, so a
  new version of it takes up what the person had in progress, and what
  the one before set while it loaded is sent to it as it comes to the
  front. A box's view is the same across reloads of its entry, so it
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
  [spec/box.md](../../spec/box.md) "WebAssembly"). One that declares
  `"download": true` has its page served with `{ download: true }`,
  `allow-downloads` in its `sandbox` (`download` in its config,
  `downloadBoxes` in runtime/folders.ts; "Saving a file"). One that
  declares `"links": true` has its page served with `{ links: true }`,
  `allow-popups allow-popups-to-escape-sandbox` in its `sandbox` (`links`
  in its config, `linkBoxes` in runtime/folders.ts; "Opening a link").
  Nothing outside a folder. A folder with boxes and no
  `page` entries isn't served on the page's origin at all.
- [frame.ts](frame.ts), the box's side, at `/@box/frame.js`: `call`,
  `invoke`, `state.get` and `state.set` (the view's state, with
  `state:changed` when the one before set it later), the tokens set on the box's root as they come (firing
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
import { call, invoke, state } from "/@box/frame.js";
import { page, head, status } from "/@box/ui.js"; // with <link rel="stylesheet" href="/@box/ui.css"> in chart.html
const [item] = await call("graph.read", "get", [["i_1"]]);
await invoke({ action: "items.create", input: { type: "work", title: "Seen" }, reason: "the chart marked it" });
// A note being typed survives a reload of the plugin:
note.value = (await state.get())?.note ?? "";
note.oninput = () => void state.set({ note: note.value });
document.addEventListener("state:changed", (e) => (note.value = e.detail?.note ?? ""));
```

Tested in `test/box.test.ts` (the calls, the policy and the sandbox, a folder's boxes, an
action through a real bridge credited to the plugin, the plugin's own
action tried again while it reloads, and a view's state),
`test/box-state.test.ts` (in headless Chrome or Edge: a draft typed in a
view is in its new version, and what was typed while that loaded reaches
it as it comes to the front),
`test/box-swap.test.ts` (the swap's rules, and a box updated twice in
headless Chrome or Edge: the one before shows until the new one has loaded,
and a version that isn't there leaves it) and
`test/box-browser.test.ts` (in headless Chrome or Edge: the box draws in
its slot, gets the tokens, reads and acts as the plugin, and reaches none
of the page's DOM, cookies, storage or network; only the box that declares
`wasm` compiles WebAssembly, only the one that declares `download`
gets a file saved, and only the one that declares `links` opens a web
link in a new tab).
