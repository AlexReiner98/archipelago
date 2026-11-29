# Security

Please report a vulnerability privately, through this repository's
**Security** tab, under **Report a vulnerability**. Don't open a public issue
for it.

## What to know

- Archipelago runs on one machine for one person. Its servers listen on
  127.0.0.1 only.
- Plugins are code, and they run with the server's rights: they can read and
  write what your user account can. They are not sandboxed, so only load
  plugins you trust.
- The Plugins view shows the effects a plugin declares and whether it asks
  for a direct way to read the map. Neither protects you: a plugin can
  leave effects out, and can import its way around capabilities. Undo
  covers changes to the map, and not everything a plugin does outside it
  ([Trust](guide/trust.md)).
- Data lives in the ignored `.data/` folder, never in the repository.
