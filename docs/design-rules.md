# Interface rules

The ten rules from @gkurttech's "How to unslop your UI, part 1" (https://x.com/gkurttech/status/2136014514784989589), as applied in this repo. Every screen and component follows them; a change that breaks one is a regression.

1. **No coloured left borders.** No accent bar on the left of a card, row, quote or callout. Use spacing, weight, a neutral border or a plain background. Quotes and evidence spans sit in neutral bordered boxes; the label says whether it landed.
2. **Delete extra text.** No eyebrows, no subtitle that repeats the heading, no helper sentence that repeats the label. If a label says it, the paragraph under it goes.
3. **Never nest modals.** There are no modals. Panels expand inline (lesson, reflection, preparation plan, adjudication) and focus moves into the panel and back.
4. **Write plain copy.** Short, concrete, human words. No marketing voice, no exclamation marks, no jargon in user-facing headings. Say what the thing does and what happens next.
5. **Critique it, then delete more.** After a first pass, read the screen like a picky designer and remove what does not earn its place.
6. **Badges are for exceptions.** `Badge` marks the unusual state only: "Carried forward", "Not needed today", "Retest due", "needs adjudication", "Missed opportunity", "worth strengthening first". Normal states — difficulty, skill name, counts, confidence, completion, provenance — are plain text.
7. **No layout shift.** Pages that read IndexedDB render a skeleton of the final layout until `store.ready`; async cards (training plan, AI status) show a skeleton instead of `null` or "Checking…". Images carry explicit dimensions; the app uses the system font stack, so there is no font swap.
8. **Make the full row clickable.** A list row is one target. Scenario rows use a stretched link over the card with the delete action above it; preparation cards and plan steps are full-row buttons or links with a hover state; skill rows and corpus queue rows are already full-row links or buttons.
9. **Study real apps.** Neutral surfaces, one accent, a 12px radius, a single type scale and dense but calm lists — the patterns of Linear, Stripe and Notion rather than invented decoration.
10. **Use one skeleton.** One `Skeleton` component (`.skeleton` in `globals.css`: same radius, same shimmer, same shape language) and one loading pattern: `role="status" aria-live="polite" aria-busy="true"` with skeletons sized like the content that replaces them.

Design tokens live in `src/app/globals.css`; components in `src/components/ui.tsx`. `tests/a11y.test.ts` enforces the mechanical parts (theme tokens only, labelled controls, focus outlines, copy contracts).
