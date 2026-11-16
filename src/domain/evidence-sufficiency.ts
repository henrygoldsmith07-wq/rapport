import { BEHAVIOUR_KEYS } from "./types";
import type { BehaviourKey } from "./types";
import type { HumanEvidenceItem, HumanEvidenceState, HumanRating } from "./human-evidence";

// ---------------------------------------------------------------------------
// Whether Rapport has earned the right to say its evaluator works.
//
// This module exists because the dangerous failure is not a wrong number. It
// is a confident-looking number with no humans behind it. Rapport scores every
// conversation it sees, and it is very easy for that output to accumulate the
// look of evidence — coloured bars, percentages, a reliability figure — while
// nothing in it has been compared against a person's judgement of a real
// conversation.
//
// So the question is computed here, in the domain layer, with no I/O, and the
// answer is allowed to be "no". It names the shortfall precisely rather than
// collapsing to a vague disclaimer: how many conversations exist, how many
// independent raters have looked at them, how many separate ratings each
// behaviour has, and which of the required behaviours have nobody at all.
//
// The thresholds are deliberately the ones a reviewer would insist on: a corpus
// in the tens of real conversations, at least two people who did not see each
// other's labels, and enough separate judgements per behaviour that agreement
// means something. They are not tuned to make a result appear.
// ---------------------------------------------------------------------------

/** Independent raters required before agreement means anything. */
export const SUFFICIENCY_MIN_RATERS = 2;

/** Real conversations needed before per-behaviour counts say anything. */
export const SUFFICIENCY_MIN_ITEMS = 50;

/** Separate ratings per behaviour before a per-behaviour agreement figure is real. */
export const SUFFICIENCY_MIN_RATINGS_PER_BEHAVIOUR = 20;

/** A rating counts once it is an independent judgement rather than an exclusion. */
const COUNTED_STATUSES = new Set(["independent"]);

export type SufficiencyVerdict = "no-corpus" | "unrated" | "insufficient" | "sufficient";

export interface BehaviourSufficiency {
  behaviour: BehaviourKey;
  /** Items carrying at least one rating of this behaviour. */
  items: number;
  /** Individual rater judgements of this behaviour. */
  ratings: number;
  /** Distinct raters who judged it. */
  raters: number;
  /** Independent judgements per behaviour meet the floor. */
  adequate: boolean;
  /** The single most useful next step for this behaviour. */
  next: string;
}

export interface SufficiencyGap {
  label: string;
  have: number;
  need: number;
  /** Plain-language description of what is missing. */
  detail: string;
}

export interface EvidenceSufficiency {
  verdict: SufficiencyVerdict;
  /** One sentence, suitable as a heading. */
  headline: string;
  /** What this verdict permits the product to say. */
  permitted: string;
  /** What this verdict forbids. */
  forbidden: string;
  /** Real conversations in the corpus. */
  items: number;
  /** Independent raters registered. */
  raters: number;
  /** Individual ratings recorded. */
  ratings: number;
  /** Behaviours with enough separate judgements to talk about. */
  behavioursWithEvidence: number;
  /** Behaviours in the rubric that nobody has judged at all. */
  unratedBehaviours: BehaviourKey[];
  perBehaviour: BehaviourSufficiency[];
  gaps: SufficiencyGap[];
  /** Progress toward the corpus, for a meter. Never above 1. */
  progress: number;
}

function countRatings(
  ratings: HumanRating[],
  behaviour: BehaviourKey,
): { ratings: number; items: Set<string>; raters: Set<string> } {
  const items = new Set<string>();
  const raters = new Set<string>();
  let count = 0;
  for (const rating of ratings) {
    if (!COUNTED_STATUSES.has(rating.status)) continue;
    if (!rating.labels.some((label) => label.key === behaviour)) continue;
    count += 1;
    items.add(rating.itemId);
    raters.add(rating.raterId);
  }
  return { ratings: count, items, raters };
}

/**
 * A corpus item is real human evidence when it is something that happened to or
 * was donated by a person. A simulation evaluation is the app grading its own
 * output and is explicitly excluded: it would let Rapport supply the very
 * reference standard it is being judged against.
 */
function isRealConversation(item: HumanEvidenceItem): boolean {
  return item.kind === "real-world-challenge" || item.source === "donated-transcript";
}

function describeBehaviour(behaviour: BehaviourKey): string {
  return behaviour.replace(/^[a-z]+\./, "").replace(/-/g, " ");
}

export function assessSufficiency(
  state: HumanEvidenceState,
  options: {
    minItems?: number;
    minRaters?: number;
    minRatingsPerBehaviour?: number;
  } = {},
): EvidenceSufficiency {
  const minItems = options.minItems ?? SUFFICIENCY_MIN_ITEMS;
  const minRaters = options.minRaters ?? SUFFICIENCY_MIN_RATERS;
  const minPerBehaviour = options.minRatingsPerBehaviour ?? SUFFICIENCY_MIN_RATINGS_PER_BEHAVIOUR;

  // Only real, donated or observed conversations can support a claim about real
  // conversations. A simulation evaluation is the app grading its own output and
  // does not count towards the corpus floor.
  const realItems = state.items.filter(isRealConversation);
  const realItemIds = new Set(realItems.map((item) => item.id));
  // Only ratings on real conversations may support a claim about real
  // conversations. Ratings on simulation items are the app grading itself; the
  // old code counted them towards raters, per-behaviour adequacy and the
  // "may quote agreement" permission while showing an insufficient corpus.
  const realRatings = state.ratings.filter((rating) => realItemIds.has(rating.itemId));
  const raters = new Set(realRatings.map((rating) => rating.raterId));
  const ratedItemIds = new Set(realRatings.map((rating) => rating.itemId));

  const perBehaviour: BehaviourSufficiency[] = BEHAVIOUR_KEYS.map((behaviour) => {
    const counts = countRatings(realRatings, behaviour);
    const ratersForBehaviour = counts.raters.size;
    const realRated = counts.items.size;
    const adequate = counts.ratings >= minPerBehaviour && ratersForBehaviour >= minRaters;
    return {
      behaviour,
      items: realRated,
      ratings: counts.ratings,
      raters: ratersForBehaviour,
      adequate,
      next: adequate
        ? ""
        : counts.ratings === 0
          ? "Nobody has judged this at all yet."
          : ratersForBehaviour < minRaters
            ? "Needs a second independent rater before agreement can mean anything."
            : "Needs more separate judgements before a per-behaviour figure is worth quoting.",
    };
  });

  const unratedBehaviours = perBehaviour.filter((row) => row.ratings === 0).map((row) => row.behaviour);
  const behavioursWithEvidence = perBehaviour.filter((row) => row.adequate).length;

  const gaps: SufficiencyGap[] = [];
  if (realItems.length < minItems) {
    gaps.push({
      label: "Real conversations",
      have: realItems.length,
      need: minItems,
      detail: "Donated or observed conversations with a person's own labelling.",
    });
  }
  if (raters.size < minRaters) {
    gaps.push({
      label: "Independent raters",
      have: raters.size,
      need: minRaters,
      detail: "People who judged the corpus without seeing each other's labels.",
    });
  }
  for (const row of perBehaviour) {
    if (row.adequate) continue;
    if (row.ratings >= minPerBehaviour) continue;
    gaps.push({
      label: describeBehaviour(row.behaviour),
      have: row.ratings,
      need: minPerBehaviour,
      detail: "Separate judgements before this behaviour can be scored against a person.",
    });
  }

  // Sufficiency requires every floor, so the meter tracks the bottleneck. The
  // old Math.max showed 100% from a full item count with zero ratings.
  const progress = Math.min(
    Math.min(realItems.length / minItems, 1),
    perBehaviour.length
      ? perBehaviour.reduce((sum, row) => sum + Math.min(row.ratings / minPerBehaviour, 1), 0) /
        perBehaviour.length
      : 0,
  );

  let verdict: SufficiencyVerdict;
  let headline: string;
  let permitted: string;
  let forbidden: string;

  if (realItems.length === 0) {
    verdict = "no-corpus";
    headline = "No real human evidence exists yet.";
    permitted =
      "Rapport may report what it measured on your own conversations, and may say those measurements are self-scored.";
    forbidden =
      "Rapport may not describe its scores as accurate, validated, or checked against a person, because no person has checked them.";
  } else if (ratedItemIds.size === 0 || realRatings.filter((rating) => COUNTED_STATUSES.has(rating.status)).length === 0) {
    verdict = "unrated";
    headline = "Corpus items exist but nobody has rated them.";
    permitted =
      "Rapport may report its own scores and state plainly that they are unratified.";
    forbidden =
      "Agreement, reliability and accuracy cannot be stated for any behaviour until at least " +
      minRaters +
      " independent raters have labelled real conversations.";
  } else if (gaps.length > 0) {
    verdict = "insufficient";
    headline =
      "Real human evidence exists but does not yet support a claim about evaluator accuracy.";
    permitted =
      "Rapport may quote per-behaviour agreement for the " +
      String(behavioursWithEvidence) +
      " behaviour(s) with enough judgements, and must name the sample size alongside it.";
    forbidden =
      "Rapport may not generalise from these labels to " +
      String(BEHAVIOUR_KEYS.length) +
      " behaviours, and may not describe the evaluator as validated.";
  } else {
    verdict = "sufficient";
    headline = "Every behaviour in the rubric now has enough independent human evidence to compare Rapport against people.";
    permitted =
      "Rapport may report agreement, disagreement and system-versus-human comparison with their sample sizes.";
    forbidden =
      "Agreement still is not proof of validity: it bounds how consistently people apply this rubric, not whether the rubric captures what matters.";
  }

  return {
    verdict,
    headline,
    permitted,
    forbidden,
    items: realItems.length,
    raters: raters.size,
    ratings: realRatings.filter((rating) => COUNTED_STATUSES.has(rating.status)).length,
    behavioursWithEvidence,
    unratedBehaviours,
    perBehaviour,
    gaps,
    progress,
  };
}
