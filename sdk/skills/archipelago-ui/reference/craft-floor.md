<!-- Changed for Archipelago, Dec 2026, from impeccable by Paul Bakaus (Apache 2.0): kept the checks and refusals that apply to app screens; removed the tool's commands, brand and illustration rules. See ../NOTICE.md. -->

# Craft floor

The quality floor under every view. The rules and the tokens come first
(`guide/ui.md`, `spec/style.md`); this is what to check on the rendered
screen, in the same look as the guide's screenshot check.

## Verify

- **Contrast:** body and placeholder text at least 4.5:1, large text 3:1.
- **Spacing:** tight groups, clear separation, more space above a heading
  than below it. Check the computed values; they must be tokens.
- **Type:** prose measure 65–75ch, clear steps in size and weight. Try
  real copy at every width and fix anything that overflows.
- **States:** hover, disabled, loading, error, empty, plus real content,
  working controls, the narrow layout and keyboard focus.
- **Copy:** the product's own words; a control names its action; an error
  names the problem and what to do. Ask before changing factual copy.
- **Coverage:** everything the task needs is there and findable in seconds.

## Refuse

- Grids of same-size icon, heading and text cards as page structure.
  Nested cards are always wrong.
- The hero-metric template: a big number, a small label, supporting stats.
- A small label above every heading ("eyebrow"), and section numbers
  (01 / 02) unless the order matters.
- A dialog for a task that needs neither interruption nor protected focus.
- Gradient text, glass or blur as decoration, glows, hard offset shadows.
- A coloured bar down one side of a box. Use a full border, a tint or a
  leading label.
- Sparklines, progress rings and soft-shadowed boxes standing in for
  content.
- Monospace as a "technical" costume rather than for code or data.
- Unicode glyphs or emoji standing in for icons.
- Emblems tied to militarism, supremacy or hate movements as ornament.
