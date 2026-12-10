<!-- Changed for Archipelago, Dec 2026, from impeccable by Paul Bakaus (Apache 2.0): rewritten for Archipelago's views; the other modes and the colour strategies were removed. See ../NOTICE.md. -->

# App screens: familiar on purpose

Every Archipelago view is an app screen: someone is in a task. The rules
are in the core's `guide/ui.md`; this file goes deeper on the same idea.

## The familiarity test

Familiarity is the feature. The test is whether someone who uses ordinary
software can trust the screen at once, or must pause at every subtly-off
component. Name where they have seen this screen before (a file list, a
settings page, a table, a task list, an inbox) and do it that way.

An app screen's failure isn't flatness, it's strangeness without purpose:
over-decorated buttons, mismatched form controls, gratuitous motion,
invented affordances for standard tasks. The tool should disappear into
the task.

## Type, colour and space

- The map's tokens set type, colour, size and space (`spec/style.md`).
  Don't add a typeface, colour or size of your own.
- One family carries headings, buttons, labels, body and data. A fixed
  scale, not fluid: a heading that shrinks in a sidebar looks worse.
- Prose keeps a readable measure (65–75ch); tables and compact UI can run
  denser.
- The accent is for primary actions, current selection and state, never
  decoration. Inactive things carry no strong colour.
- States use one vocabulary everywhere: hover, focus, active, disabled,
  selected, loading, error, warning, success.

## Layout

- Standard navigation: a top bar and side list, tabs, breadcrumbs.
- Responsive behaviour is structural (a side list collapses, a table
  scrolls or stacks), not fluid type.

## Components

- Every interactive part has default, hover, focus, active, disabled,
  loading and error states. Don't ship with half of them.
- Loading shows the shape of what is coming, not a spinner in the middle
  of content.
- Empty states say what to do next, not "nothing here".
- The same thing looks the same everywhere: one button shape, one form
  vocabulary, one icon style. If "save" looks different in two places, one
  is wrong.
- Overlays escape their container: a dropdown inside `overflow: hidden`
  gets clipped; use `<dialog>`, the popover API or `position: fixed`.

## Motion

- 150–250 ms for most transitions. People are in flow.
- Motion says a state changed, gave feedback, is loading or revealed
  something; nothing else. No page-load choreography.

## Refuse

- Decorative motion.
- Reinventing a standard affordance for flavour: custom scrollbars, odd
  form controls, non-standard dialogs.
- A dialog as the first thought. Try inline or progressive first.
- Display fonts in labels, buttons or data.

## Allowed, because it is familiar

- System fonts and ordinary sans defaults.
- Density: many rows, many labels, when people need them.
- The same vocabulary screen to screen. Delight is for a moment, not a page.
