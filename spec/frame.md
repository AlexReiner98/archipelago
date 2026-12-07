# frame

The page around the canvas. Edition 8; the host's links, edition 19. It is built from [slots](slot.md),
and the spec owns only two things: the names of six regions, and what a
fill carries. The frame itself is a plugin, and anyone can write one. Types:
[slot.ts](slot.ts).

```
┌──────────────── top ────────────────┐
├─ left ─┬────── center ─────┬─ right ─┤      over: above all of them
├────────┴──── bottom ───────┴─────────┤
```

## Regions

`top` `left` `center` `right` `bottom` `over` (`REGIONS`). They are
slots, reserved like `root` and declared by the slot broker, so they are
always there. Each is `many`. A region has a place on the page and no
role: nothing in the spec says what goes where.

## A frame

A frame is any plugin that fills `root` and shows the six regions. It
decides how several fills share a region: side by side, stacked, behind
tabs. It reads each region's fills with `slot.read` and draws a fill with
its `Slot`. Turn one frame off and turn another on, and every fill lands
in the new one unchanged.

## A fill

`fill({ slot, name, title, when, view })`, where `slot` is a region, or a
slot a plugin declared.

- **`title`**: what a frame shows for it, as a tab or a heading.
- **`when`**: the fill shows only while `here` matches. `{ "here.view":
  "harness/run" }` matches that value. `{ "here.item": true }` matches
  any value that is set.
- **`here.view`**: the fill shown in `center`, as `plugin/name`. The frame
  sets it. A fill elsewhere uses it to show alongside one view.

## Arranging

Where a fill shows is config, not code. The slot broker's config holds
`arrange`, keyed by `plugin/name`: a region or slot moves the fill there,
and `"off"` hides it. Order stays the config tree's. So a person or an
agent rearranges the page by changing config, which can be undone like
any change.

A plugin may lay another arrange over the config while it holds it
(`slot.arrange`, edition 8): later layers win for a key, and disposing one
takes it back with no reload. A view uses it to say where every fill goes
while it shows ([views](../plugins/views/README.md)).

## The host's links

Edition 19, proposed and not accepted yet (#113). A host that serves the map's
page beside pages of its own (an account, a list of maps, a page about
the map that is open) gives the frame links to them, so a person on the
map's page has a way back. They are the config `links` of the entry that
fills `root`, set by whoever serves the page's tree, as a host sets any
config there. Each is a `HostLink` ([slot.ts](slot.ts)):

- **`label`**: what the link says.
- **`href`**: a path on the page's own origin (`/account`), or an
  `https:` or `http:` URL.
- **`title`**: a longer line, shown on hover; optional.

A frame shows them as plain links that open in the same tab, in the
order given, together, in a place of its choosing that is always on the
page. It drops a link with no label or with any other href (no
`javascript:`, no `//host`), and any past `HOST_LINKS_MAX` (8). With no
`links`, it shows none and takes no room for them: one person's own map
has no host. The links are the host's: the spec says nothing of what they
are or where they go, and a frame adds none of its own.
