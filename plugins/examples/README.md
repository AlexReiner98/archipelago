# examples

Small plugins to copy, off by default in the page's tree
([app/page-tree.ts](../../app/page-tree.ts)). Each
fills a region of the page ([spec/frame.md](../../spec/frame.md)).

| File | Entry | What it shows you |
|---|---|---|
| [today.ts](today.ts) | `today` | A panel of your own: what's being worked on, in `left` |
| [column.ts](column.ts) | `column` | A frame of your own: the six regions in one column |

## Turn one on

The way a person or an agent turns one on is the same action, and it can be
undone:

```
page.set { plugin: "today", on: true }
page.set { plugin: "frame", on: false }   then   page.set { plugin: "column", on: true }
```

`history.undo` with a change's id takes it back.

## Write your own

To keep it in a folder of your own, outside this repository, start with
the [SDK](../../sdk/README.md) instead. To add it here:

1. Copy `today.ts` to a new file, and change its `id`, region and view.
2. Add an entry to `pageTree()` in `app/page-tree.ts`, and restart the
   server: it serves the page its tree. On dev the page reloads the plugin
   as you edit it.
3. Fill a region by its name: `top`, `left`, `center`, `right`, `bottom` or
   `over`. Add `when` to show it only alongside one view. Use style tokens,
   never colours of your own.
