<!-- Changed for Archipelago, Dec 2026, from impeccable by Paul Bakaus (Apache 2.0): removed the tool's commands, critique storage and native platforms; points to guide/ui.md and the map's parts. See ../NOTICE.md. -->

# Polish

Polish is refinement, never concealed redesign. Preserve the map's look, content, behavior, and everything outside scope. If the concept itself is wrong, say so and recommend a redesign instead of smuggling in a replacement.

Inspect the rendered screen and the real interaction path.

## 1. Establish the system

Read the core's `guide/ui.md`, the tokens (`spec/style.md`), the shared parts (`sdk/ui.ts`, or `/@box/ui.js` in a box) and neighbouring views. Classify each drift before fixing it: a **missing token** that needs a reusable value, a **one-off implementation** that a shared component should replace, a **conceptual mismatch** against comparable product areas, or a **local defect** that is incomplete or inconsistent. Fix the cause at the narrowest correct level, and ask whenever a binding system principle cannot be inferred.

## 2. Gather the evidence

Use the feature yourself, and take the screenshots the guide's check asks for (wide and narrow, dark and light). Check functional completeness, quality bar, time and scope constraints, and real states, content lengths, roles, and input methods.

## 3. Triage

Fix functional defects before cosmetic ones, in order: (1) broken or blocked tasks, data loss, misleading state, and inaccessible paths; (2) missing loading, empty, error, success, disabled, and permission states; (3) flow, hierarchy, responsive, and design-system drift; (4) visual and motion inconsistencies; (5) code and asset cleanup. Do not perfect one corner while leaving the rest below the same quality bar.

## 4. Polish the whole path

- **Flow and hierarchy:** Match neighboring mental models, terminology, disclosure, routing, and save patterns. Make the primary task and state obvious without flattening everything to equal weight, and connect arrival, transition, empty, and recovery states seamlessly.
- **Layout and type:** Align to the grid and spacing scale optically as well as mathematically, with tight groups and generous separation. Keep same-role typography consistent and test measure, wrapping, localization expansion, zoom, font loading, and every supported viewport.
- **Color, imagery, and icons:** Use semantic tokens across themes, verify text, control, and focus contrast in every state, keep icon families and optical alignment coherent, and prevent image layout shift with proper aspect ratios and alt text.
- **Interaction and state:** Complete default, hover, focus, active, disabled, loading, error, and success states with visible keyboard focus, logical tab order, labels, and proper touch targets. Keep motion coherent, interruptible, and purposeful without adding animation just to make polish visible, and test long, missing, localized, offline, slow, and permission-limited content.
- **Content and code:** Keep terminology, capitalization, punctuation, and factual copy consistent, and ask before changing claims. Remove debug code, dead styles, and polish-created duplication, replace one-offs with shared components, and promote only genuinely reusable values to tokens.

## 5. Verify and finish

Walk the complete path again with mouse, keyboard, and touch, wide and narrow. Confirm every state, zoom, contrast, focus, screen-reader name, console health, layout shift, interaction latency, image loading, supported browser or OS behavior, and agreement with `guide/ui.md` and scope. Then run the guide's check.

Fix real defects, document only narrow intentional exceptions, and finish with a clean source diff free of accidental churn or temporary artifacts.
