// ---------------------------------------------------------------------------
// Evaluator capability governance: evidence decides, not vibes.
//
// v4 scores lexically. Candidate v5 capabilities widen the net (semantic-lite
// relatedness, discourse adjacency) but ship DISABLED by default. They earn
// activation through this module's ablation harness:
//
//   for each candidate configuration → score the corpus → MAE vs human scores
//   enable the configuration only if it beats the lexical baseline by a
//   pre-registered margin
//
// The human benchmark is the referee. Nothing activates because it sounds
// sophisticated; a capability that does not reduce disagreement with humans
// stays off, with the measured reason recorded.
// ---------------------------------------------------------------------------

import type { BehaviourKey, Id } from "./types";

export interface EvaluatorCapabilities {
  /** Char-trigram/paraphrase relatedness feeds relevance + listening uptake. */
  semanticLite?: boolean;
  /** Unanswered direct questions (adjacency misses) count against relevance. */
  discourseAdjacency?: boolean;
}

export type EvaluatorCapabilityKey = keyof EvaluatorCapabilities;

export const CAPABILITY_KEYS: EvaluatorCapabilityKey[] = ["semanticLite", "discourseAdjacency"];

/** Ship-state: both dark. Activation is earned via decideCapabilities(). */
export const DEFAULT_CAPABILITIES: Readonly<EvaluatorCapabilities> = {};

/** Minimum MAE improvement (absolute, 0–1) required to activate a capability. */
export const ACTIVATION_MARGIN = 0.03;

let activeCapabilities: Readonly<EvaluatorCapabilities> = DEFAULT_CAPABILITIES;

export function getEvaluatorCapabilities(): Readonly<EvaluatorCapabilities> {
  return activeCapabilities;
}

export function setEvaluatorCapabilities(caps: Readonly<EvaluatorCapabilities>): void {
  activeCapabilities = { ...caps };
}

/**
 * Run `body` under an explicit capability set, restoring the previous active
 * set afterwards. Used by the ablation harness and tests.
 */
export function withEvaluatorCapabilities<T>(caps: Readonly<EvaluatorCapabilities>, body: () => T): T {
  const previous = activeCapabilities;
  activeCapabilities = { ...caps };
  try {
    return body();
  } finally {
    activeCapabilities = previous;
  }
}

// ---------------------------------------------------------------------------
// Corpus shape — deliberately minimal so any stored/imported labelled
// conversation can feed the harness without a full CorpusBenchmark.
// ---------------------------------------------------------------------------

export interface ScoredConversation {
  id: Id;
  /**
   * Corpus rubric slug or internal evaluator key — whatever taxonomy the
   * caller's labels use. The injected score callback resolves it.
   */
  behaviour: string;
  /** Alternating turns, first one from the character. */
  turns: { speaker: "user" | "character"; text: string }[];
  /** Human consensus score for `behaviour`, 0–1. */
  humanScore: number;
}

export interface CapabilityTrialRow {
  capabilities: EvaluatorCapabilities;
  meanAbsoluteError: number | null;
  scored: number;
}

export interface CapabilityDecision {
  enabled: EvaluatorCapabilities;
  baseline: CapabilityTrialRow;
  trials: CapabilityTrialRow[];
  chosen: CapabilityTrialRow | null;
  improvement: number | null;
  reasons: string[];
}

const CONFIGURATIONS: EvaluatorCapabilities[] = [
  {},
  { semanticLite: true },
  { discourseAdjacency: true },
  { semanticLite: true, discourseAdjacency: true },
];

function sameCapabilities(a: EvaluatorCapabilities, b: EvaluatorCapabilities): boolean {
  return !!a.semanticLite === !!b.semanticLite && !!a.discourseAdjacency === !!b.discourseAdjacency;
}

/**
 * Ablate every configuration over the labelled conversations and pick the
 * winner. The baseline ({}) always participates: a candidate must beat it by
 * ACTIVATION_MARGIN or the answer is "stay lexical", with the numbers kept.
 *
 * `score` is injected (normally a thin wrapper over evaluation.ts) so this
 * module has no import cycle with the evaluator itself.
 */
export function decideCapabilities(
  conversations: ScoredConversation[],
  score: (conversation: ScoredConversation, caps: EvaluatorCapabilities) => number | null,
): CapabilityDecision {
  // Taxonomy-agnostic: every labelled conversation participates, and the
  // caller's score callback decides how its behaviour name maps to outputs.

  const trialFor = (caps: EvaluatorCapabilities): CapabilityTrialRow => {
    let errorSum = 0;
    let scoredCount = 0;
    for (const conversation of conversations) {
      const predicted = score(conversation, caps);
      if (predicted === null || !Number.isFinite(predicted)) continue;
      errorSum += Math.abs(predicted - conversation.humanScore);
      scoredCount += 1;
    }
    return {
      capabilities: { ...caps },
      meanAbsoluteError: scoredCount === 0 ? null : Number((errorSum / scoredCount).toFixed(4)),
      scored: scoredCount,
    };
  };

  const baseline = trialFor({});
  const trials = CONFIGURATIONS.filter((cfg) => !sameCapabilities(cfg, {})).map(trialFor);

  let chosen: CapabilityTrialRow | null = null;
  const reasons: string[] = [];

  for (const trial of trials) {
    if (baseline.meanAbsoluteError === null || trial.meanAbsoluteError === null) continue;
    const improvement = baseline.meanAbsoluteError - trial.meanAbsoluteError;
    if (improvement >= ACTIVATION_MARGIN && (chosen === null || (chosen.meanAbsoluteError ?? 1) > trial.meanAbsoluteError)) {
      chosen = trial;
    }
  }

  let improvement: number | null = null;
  if (chosen && baseline.meanAbsoluteError !== null && chosen.meanAbsoluteError !== null) {
    improvement = Number((baseline.meanAbsoluteError - chosen.meanAbsoluteError).toFixed(4));
  }

  if (!chosen || improvement === null || improvement < ACTIVATION_MARGIN) {
    reasons.push(
      `No candidate beat the lexical baseline by ≥${ACTIVATION_MARGIN}. Staying on v4 scoring until the corpus shows otherwise.`,
    );
    for (const trial of trials) {
      reasons.push(
        `${describe(trial.capabilities)}: MAE ${trial.meanAbsoluteError ?? "n/a"} vs baseline ${baseline.meanAbsoluteError ?? "n/a"} (${trial.scored} items).`,
      );
    }
    return { enabled: {}, baseline, trials, chosen: null, improvement, reasons };
  }

  const turnedOn = CAPABILITY_KEYS.filter((key) => chosen!.capabilities[key]);
  reasons.push(
    `${turnedOn.join(" + ")} reduced MAE by ${improvement} over ${chosen.scored} items — activated.`,
  );
  return { enabled: chosen.capabilities, baseline, trials, chosen, improvement, reasons };
}

function describe(caps: EvaluatorCapabilities): string {
  const on = CAPABILITY_KEYS.filter((key) => caps[key]);
  return on.length === 0 ? "lexical-only" : on.join(" + ");
}
