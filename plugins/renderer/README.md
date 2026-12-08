# renderer

Preact in the page, and the slot broker ([spec](../../spec/slot.md)).
Provides `slot.declare`, `slot.fill`, `slot.read` (with the shared `Slot`)
and `slot.arrange`;
declares `root` and the six regions ([frame](../../spec/frame.md)), and mounts
the fill of `root` at `config.mount` (`#app`). Injects `here.read` for each
fill's `when`. `config.arrange` (`plugin/name` to a region, a slot or `"off"`)
moves or hides fills, and `slot.arrange` lays another arrange over it while
held (a view's, [views](../views/README.md)), with no reload. The page's import map names the one copy
of `preact`, `preact/hooks` and `htm` every plugin imports. Unloading it
unmounts everything.

A plugin that reloads keeps its fills drawn until it is back: one that
unloads and loads again (a new config, a capability it uses provided anew),
or is swapped for a new load of its entry (`loader.entries`, which marks the
old fiber's `handover`). Its new fill of the same name takes the old one's
place, so a view whose component is the same across loads (the box host's)
isn't torn down and built again in between; one it doesn't fill again goes
once it has loaded, or failed to. A plugin turned off or removed takes its
fills at once. Tested in `test/slot.test.ts`.
