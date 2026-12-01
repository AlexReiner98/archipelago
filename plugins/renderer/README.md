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

**Guarded views** ([guard.ts](guard.ts)): a view whose module is a versioned
copy (under `/ext/@…`, [living](../living/README.md)) that throws as it
draws, or in an effect, says why in its place, and the rest of the page goes
on. Every other plugin's views are drawn as they were given. `renderer.draws`,
this plugin's own key and not a spec contract, has `draw(path)`, which draws
the views from one copy once, out of sight, and says why the first that
throws did; and `watch(on)`, which hears of each that throws on the page.
It can't catch an error in a click, a timer or a request.
