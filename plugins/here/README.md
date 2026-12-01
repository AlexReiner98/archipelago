# here

What is being looked at, for one page ([spec](../../spec/here.md)). Provides
`here.declare`, `here.read`, `here.set`; the spec's four keys are declared
from the start. `person` scope (shared with the person's other pages and
agents) is not here yet: every key is the page's.

A key's value goes when the plugin that declared it unloads. `here.hold`,
this plugin's own key and not a spec contract, keeps it while a plugin is
replaced: until `hold()` is undone, a key declared again by the same plugin
has the value it had when it first went ([living](../living/README.md)).
