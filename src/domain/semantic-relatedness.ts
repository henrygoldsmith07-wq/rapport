// ---------------------------------------------------------------------------
// Non-lexical relatedness primitives for the evaluator's v5 capabilities.
//
// The documented failure mode of purely lexical scoring: a genuinely relevant
// reply that does not reuse the speaker's vocabulary gets under-scored. These
// helpers widen the net WITHOUT a model — they stay deterministic and
// auditable, and are explicitly intermediate steps toward a small trained
// classifier once corpus evidence justifies one.
//
// Three mechanisms, weakest first:
//   character-trigram Dice similarity — robust to inflection and typos
//     ("second-guessing" ≈ "second guessing yourself");
//   negation damping — shared surface form across opposite polarities is not
//     agreement ("I love it" vs "I don't love it");
//   paraphrase families — small closed sets of functionally equivalent moves
//     (gratitude, apology, agreement…), hand-auditable by design.
//
// Every function is pure text-in/score-out.
// ---------------------------------------------------------------------------

const TRIGRAM_SIMILARITY_THRESHOLD = 0.4;
const NEGATION_DAMPING = 0.6;

const NEGATORS = /\b(not|no|dont|don't|didnt|didn't|never|cant|can't|wont|won't|isnt|isn't)\b/i;

const PARAPHRASE_FAMILIES: { name: string; patterns: RegExp[] }[] = [
  { name: "gratitude", patterns: [/\bthanks\b/i, /\bthank you\b/i, /\bappreciate (it|that|you)\b/i, /\bgrateful\b/i] },
  { name: "apology", patterns: [/\bsorry\b/i, /\bmy bad\b/i, /\bapologies\b/i, /\bdidn't mean\b/i, /\bdid not mean\b/i] },
  { name: "agreement", patterns: [/\bexactly\b/i, /\btotally agree\b/i, /\bfair point\b/i, /\bso true\b/i, /\babsolutely\b/i] },
  { name: "disagreement", patterns: [/\bi disagree\b/i, /\bnot sure i buy\b/i, /\bpushing back\b/i, /\bi see it differently\b/i] },
  { name: "acknowledgement", patterns: [/\bgood point\b/i, /\bmakes sense\b/i, /\bi hear you\b/i, /\bfair enough\b/i, /\bthat tracks\b/i] },
];

function normalise(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
}

function trigrams(text: string): Set<string> {
  const padded = `  ${normalise(text)} `;
  const grams = new Set<string>();
  for (let i = 0; i + 3 <= padded.length; i += 1) grams.add(padded.slice(i, i + 3));
  return grams;
}

/** Dice coefficient over character trigrams, 0–1. */
export function charTrigramSimilarity(a: string, b: string): number {
  const ga = trigrams(a);
  const gb = trigrams(b);
  if (ga.size === 0 || gb.size === 0) return 0;
  let shared = 0;
  for (const g of ga) if (gb.has(g)) shared += 1;
  return (2 * shared) / (ga.size + gb.size);
}

function familiesOf(text: string): string[] {
  const names: string[] = [];
  for (const family of PARAPHRASE_FAMILIES) {
    if (family.patterns.some((p) => p.test(text))) names.push(family.name);
  }
  return names;
}

/**
 * Whether a reply genuinely engages the prior turn even without shared
 * vocabulary. Deliberately conservative: damped by negation-polarity flips,
 * and paraphrase matching intersects the functional families present on BOTH
 * sides (a text may carry several moves).
 */
export function semanticallyRelated(replyText: string, priorTurnText: string): boolean {
  const raw = charTrigramSimilarity(replyText, priorTurnText);
  const flipped = NEGATORS.test(replyText) !== NEGATORS.test(priorTurnText);
  const damped = flipped ? raw * NEGATION_DAMPING : raw;
  if (damped >= TRIGRAM_SIMILARITY_THRESHOLD) return true;
  const replyFamilies = familiesOf(replyText);
  if (replyFamilies.length === 0) return false;
  const priorFamilies = new Set(familiesOf(priorTurnText));
  return replyFamilies.some((family) => priorFamilies.has(family));
}

/** A question mark in the final sentence of the turn. */
export function endsWithQuestion(text: string): boolean {
  const trimmed = text.trim();
  return /\?[\s"'”’)]*$/.test(trimmed);
}
