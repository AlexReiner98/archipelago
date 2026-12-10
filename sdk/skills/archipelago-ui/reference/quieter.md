<!-- Changed for Archipelago, Dec 2026, from impeccable by Paul Bakaus (Apache 2.0): rewritten for app screens only: quiet means familiar, not distinctive; colour is the map's tokens. See ../NOTICE.md. -->

# Quieter

Reduce visual noise on a screen that is too loud: fewer background
accents, flatter panels, less colour, less motion. The tool should
disappear into the task. Quiet here means familiar and plain, the way
ordinary software looks, not a look of its own.

## Assess

1. **Find the sources of noise**:
   - colour spent on things that don't need the person;
   - too many bold or large elements competing;
   - motion or effects that say nothing about state;
   - decoration: borders, shadows, backgrounds, patterns that separate nothing;
   - everything the same size, so nothing leads.
2. **Know the context**: what the screen is for, who uses it, what is
   working (keep it).

If any of this is unclear from the code, don't guess: ask the person.

## Refine

- **Colour:** the accent only on the primary button, the selection and
  what needs the person; neutrals carry the rest. Only tokens.
- **Weight:** fewer bold elements; hierarchy through size, weight and
  space, not colour.
- **Simplify:** remove gradients, shadows, glows, blur and borders that
  don't separate two things; flatten nesting; no cards in cards.
- **Motion:** keep only motion that says a state changed; short and plain.
- **Composition:** smaller jumps in size, back onto the spacing scale.

Avoid making everything the same size, removing colour that carries
state, or hiding affordances: buttons still look like buttons.

## Verify

- Can people still do the task as easily?
- Is the hierarchy still clear: one thing leads?
- Does it look like ordinary software people already know?

When it reads right, go on to `polish` ([polish.md](polish.md)).
