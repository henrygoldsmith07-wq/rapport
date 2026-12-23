// ---------------------------------------------------------------------------
// Predictive validation of the mastery model.
//
// The architecture already separates mastery from confidence and models
// retention explicitly — but retention was a model assumption, never scored
// against reality. This closes that loop with the only test that matters:
//
//   state at T1 → predict performance at T2 → observe → compare
//
// Every reliable performance event becomes a scored prediction record:
//
//   predicted   P(score ≥ 0.6 at T2) derived from the retained estimate
//   actual      score ≥ 0.6 observed
//
// From those pairs: Brier score, expected calibration error, slices by skill /
// evidence source / practice count / elapsed gap, over- vs under-confidence,
// predicted-vs-realised retention, and — the payoff — per-skill half-lives
// *learned* from realised performance instead of assumed. Learned values are
// shrunk toward the pooled fit so one chatty skill cannot run away, and skills
// without enough pairs simply keep the default curve.
//
// Pure functions over the event log. No I/O.
// ---------------------------------------------------------------------------

import { applyEvidence, decay as decayState, initialSkillState } from "./mastery";
import type { Evidence } from "./mastery";
import type { DomainEvent } from "./events";
import { SKILLS } from "./skills";
import type { Id } from "./types";

/** Score at or above this counts as performing well (matches applyEvidence). */
export const SUCCESS_THRESHOLD = 0.6;
/** Declared predictive rule anchors, aligned with the state bands. */
const PREDICTION_FLOOR = 0.35;
const PREDICTION_CEILING = 0.85;
/** Inverse of evidenceTarget: difficulty-adjusted score → 0–1 performance. */
function realisedPerformance(score: number, difficulty: number): number {
  const d = Math.min(5, Math.max(1, difficulty));
  const ceiling = 0.45 + d * 0.11;
  const floor = (d - 1) * 0.1125;
  return Math.max(0, Math.min(1, (score - floor) / (ceiling - floor)));
}

export interface PredictionPair {
  skillId: Id;
  /** Evidence source that settled the prediction. */
  source: "simulation" | "challenge" | "exercise" | "self-report";
  predicted: number;
  actual: number;
  absoluteError: number;
  brier: number;
  /** Model's retained-mastery estimate at T2 (the retention assumption, stated). */
  predictedRetainedMastery: number;
  /** Difficulty-normalised realised performance at T2. */
  realisedPerformance: number;
  elapsedDays: number;
  practiceCountAtPrediction: number;
}

function successProbability(retainedMastery: number): number {
  return Math.max(0, Math.min(1, (retainedMastery - PREDICTION_FLOOR) / (PREDICTION_CEILING - PREDICTION_FLOOR)));
}

interface PerformancePayload {
  kind: PredictionPair["source"];
  score: number;
  reliability: number;
  skillIds: Id[];
  difficulty: number;
}

function performanceOf(event: DomainEvent): PerformancePayload[] {
  switch (event.kind) {
    case "simulation-evaluated":
      return (event.skillEvidence?.length
        ? event.skillEvidence.map((s) => ({ key: s.skillId, score: s.performance, reliability: s.reliability }))
        : event.skillIds.map((skillId) => ({ key: skillId, score: event.performance, reliability: event.reliability }))
      ).map((s) => ({ kind: "simulation" as const, score: s.score, reliability: s.reliability, skillIds: [s.key], difficulty: event.difficulty }));
    case "challenge-attempted":
      // A "no" check-in is a logged non-attempt: the event log marks it
      // comfort-only and recomputeStates never lets it move mastery, so it is
      // not a performance observation to score or predict against.
      if (event.outcome === "no") return [];
      return [{ kind: "challenge", score: event.performance, reliability: event.reliability, skillIds: [event.skillId], difficulty: event.difficulty }];
    case "exercise-completed":
      return [{ kind: "exercise", score: event.performance, reliability: 0.6, skillIds: [event.skillId], difficulty: event.difficulty }];
    default:
      return [];
  }
}

/**
 * Walk the event log exactly as recomputeStates does, snapshotting each
 * skill's state before every reliable performance observation. Only events
 * with reliability > 0 count as observations; comfort-only rows are skipped.
 */
export function buildCalibrationPairs(events: DomainEvent[]): PredictionPair[] {
  const states = new Map<Id, ReturnType<typeof initialSkillState>>(
    SKILLS.map((skill) => [skill.id, initialSkillState("calibration", skill.id, events[0]?.at ?? new Date().toISOString())]),
  );
  const ordered = [...events].sort((a, b) => a.at.localeCompare(b.at));
  const pairs: PredictionPair[] = [];

  for (const event of ordered) {
    const payloads = performanceOf(event);
    if (payloads.length === 0) continue;

    for (const payload of payloads) {
      const state = states.get(payload.skillIds[0]!);
      if (!state || payload.reliability <= 0) continue;

      const evidence: Evidence = {
        skillId: payload.skillIds[0]!,
        performance: payload.score,
        difficulty: payload.difficulty,
        kind: payload.kind,
        reliability: payload.reliability,
        at: event.at,
      };

      // Retain the model's own decay semantics: predict from the state aged to T2.
      const aged = ageForPrediction(state, event.at);
      const elapsedDays =
        state.lastPractisedAt === null
          ? 0
          : Math.max(0, (Date.parse(event.at) - Date.parse(state.lastPractisedAt!)) / 86_400_000);

      pairs.push({
        skillId: payload.skillIds[0]!,
        source: payload.kind,
        predicted: Number(successProbability(aged.mastery).toFixed(4)),
        actual: payload.score >= SUCCESS_THRESHOLD ? 1 : 0,
        absoluteError: 0,
        brier: 0,
        predictedRetainedMastery: Number(aged.mastery.toFixed(4)),
        realisedPerformance: Number(realisedPerformance(payload.score, payload.difficulty).toFixed(4)),
        elapsedDays: Number(elapsedDays.toFixed(2)),
        practiceCountAtPrediction: state.attemptCount,
      });
      const pair = pairs[pairs.length - 1]!;
      pair.absoluteError = Number(Math.abs(pair.predicted - pair.actual).toFixed(4));
      pair.brier = Number(Math.pow(pair.predicted - pair.actual, 2).toFixed(4));

      // Fold the observation in so the next prediction starts from this state.
      states.set(payload.skillIds[0]!, applyEvidence(state, evidence));
    }
  }

  return pairs;
}

// Aged-to-T2 snapshot using the model's own decay (pure, no I/O).
function ageForPrediction(state: ReturnType<typeof initialSkillState>, at: string) {
  return decayState(state, at);
}

// ---------------------------------------------------------------------------
// Aggregate metrics
// ---------------------------------------------------------------------------

export interface GroupCalibration {
  key: string;
  n: number;
  brier: number | null;
  expectedCalibrationError: number | null;
  /** mean(predicted − actual); positive = overconfident, negative = underconfident. */
  bias: number | null;
  predictionsSupported: number;
  predictionsContradicted: number;
}

function groupStats(key: string, group: PredictionPair[]): GroupCalibration {
  if (group.length === 0) return { key, n: 0, brier: null, expectedCalibrationError: null, bias: null, predictionsSupported: 0, predictionsContradicted: 0 };
  const brier = group.reduce((sum, p) => sum + p.brier, 0) / group.length;
  const bias = group.reduce((sum, p) => sum + (p.predicted - p.actual), 0) / group.length;

  // Five equal-width bins on the predicted probability.
  const width = 1 / 5;
  const buckets = Array.from({ length: 5 }, () => ({ predicted: 0, actual: 0, count: 0 }));
  for (const p of group) {
    const index = Math.min(4, Math.floor(p.predicted / width));
    const bucket = buckets[index]!;
    bucket.predicted += p.predicted;
    bucket.actual += p.actual;
    bucket.count += 1;
  }
  let ece = 0;
  for (const bucket of buckets) {
    if (bucket.count === 0) continue;
    ece += (bucket.count / group.length) * Math.abs(bucket.predicted / bucket.count - bucket.actual / bucket.count);
  }

  return {
    key,
    n: group.length,
    brier: Number(brier.toFixed(4)),
    expectedCalibrationError: Number(ece.toFixed(4)),
    bias: Number(bias.toFixed(4)),
    predictionsSupported: group.filter((p) => p.actual === 1).length,
    predictionsContradicted: group.length - group.filter((p) => p.actual === 1).length,
  };
}

export interface MasteryCalibrationReport {
  pairs: PredictionPair[];
  overall: GroupCalibration & { overconfidenceNote: string };
  bySkill: GroupCalibration[];
  bySource: GroupCalibration[];
  byPracticeCount: { label: string; stat: GroupCalibration }[];
  byElapsedGap: { label: string; stat: GroupCalibration }[];
  retention: {
    comparedPairs: number;
    meanPredictedRetainedMastery: number | null;
    meanRealisedPerformance: number | null;
    /** positive ⇒ model retains more than reality supports (over-optimistic decay) */
    retentionBias: number | null;
  };
  learnedHalfLives: Record<Id, number>;
  note: string;
}

const GAP_BUCKETS: { label: string; minDays: number; maxDays: number }[] = [
  { label: "<7d", minDays: 0, maxDays: 7 },
  { label: "7–30d", minDays: 7, maxDays: 30 },
  { label: "30–90d", minDays: 30, maxDays: 90 },
  { label: "≥90d", minDays: 90, maxDays: Infinity },
];

const PRACTICE_BUCKETS: { label: string; test: (n: number) => boolean }[] = [
  { label: "first attempt", test: (n) => n === 0 },
  { label: "attempts 2–3", test: (n) => n >= 1 && n <= 2 },
  { label: "attempts 4–6", test: (n) => n >= 3 && n <= 5 },
  { label: "attempts 7+", test: (n) => n >= 6 },
];

export function masteryCalibrationReport(events: DomainEvent[]): MasteryCalibrationReport {
  const pairs = buildCalibrationPairs(events);
  const overallRaw = groupStats("overall", pairs);
  const biasNote =
    overallRaw.bias === null
      ? ""
      : overallRaw.bias > 0.05
        ? " The model is overconfident: it predicts better follow-up performance than it observes."
        : overallRaw.bias < -0.05
          ? " The model is underconfident: users perform better than predicted."
          : " Predictions are well-centred.";

  const bySkillMap = new Map<Id, PredictionPair[]>();
  const bySourceMap = new Map<PredictionPair["source"], PredictionPair[]>();
  for (const pair of pairs) {
    (bySkillMap.get(pair.skillId) ?? bySkillMap.set(pair.skillId, []).get(pair.skillId)!).push(pair);
    (bySourceMap.get(pair.source) ?? bySourceMap.set(pair.source, []).get(pair.source)!).push(pair);
  }

  const compared = pairs.filter((p) => p.elapsedDays >= 1);
  const meanPredicted = compared.length ? compared.reduce((sum, p) => sum + p.predictedRetainedMastery, 0) / compared.length : null;
  const meanRealised = compared.length ? compared.reduce((sum, p) => sum + p.realisedPerformance, 0) / compared.length : null;

  const learned = learnRetentionHalflives(pairs);

  return {
    pairs,
    overall: {
      ...overallRaw,
      overconfidenceNote: biasNote.trim(),
    },
    bySkill: [...bySkillMap.entries()].map(([key, group]) => groupStats(key, group)),
    bySource: [...bySourceMap.entries()].map(([key, group]) => groupStats(key, group)),
    byPracticeCount: PRACTICE_BUCKETS.map((bucket) => ({
      label: bucket.label,
      stat: groupStats(bucket.label, pairs.filter((p) => bucket.test(p.practiceCountAtPrediction))),
    })),
    byElapsedGap: GAP_BUCKETS.map((bucket) => ({
      label: bucket.label,
      stat: groupStats(bucket.label, pairs.filter((p) => p.elapsedDays >= bucket.minDays && p.elapsedDays < bucket.maxDays)),
    })),
    retention: {
      comparedPairs: compared.length,
      meanPredictedRetainedMastery: meanPredicted === null ? null : Number(meanPredicted.toFixed(4)),
      meanRealisedPerformance: meanRealised === null ? null : Number(meanRealised.toFixed(4)),
      retentionBias:
        meanPredicted === null || meanRealised === null ? null : Number((meanPredicted - meanRealised).toFixed(4)),
    },
    learnedHalfLives: learned.halfLives,
    note:
      pairs.length < 20
        ? `Only ${pairs.length} scored predictions — collect more practice loops before trusting these calibration numbers.`
        : `${pairs.length} scored predictions across ${bySkillMap.size} skills.`,
  };
}

// ---------------------------------------------------------------------------
// Half-life learning
//
// For each skill: normalised realised performance r decays roughly
// exponentially with gap — ln(r) ≈ −ln2 · gap / h. Least squares through the
// origin gives h = −ln2 / slope. Raw fits are shrunk toward the pooled slope
// (pseudo-count k) so thin skills borrow strength instead of lurching, and
// clamped to a plausible range. Skills below the pair threshold keep the
// built-in curve — reported as omitted, not silently blended.
// ---------------------------------------------------------------------------

export interface LearnedRetention {
  halfLives: Record<Id, number>;
  pooledHalfLife: number | null;
  sampleCounts: Record<Id, number>;
  omitted: Id[];
}

const MIN_PAIRS_PER_SKILL = 4;
const SHRINKAGE_PSEUDO_COUNT = 8;
const HALF_LIFE_BOUNDS: [number, number] = [3, 180];

function fitHalfLife(samples: { gapDays: number; r: number }[]): number | null {
  let num = 0;
  let den = 0;
  for (const { gapDays, r } of samples) {
    if (gapDays <= 0) continue;
    const y = Math.log(Math.max(0.02, Math.min(1, r)));
    num += gapDays * y;
    den += gapDays * gapDays;
  }
  if (den === 0) return null;
  const slope = num / den;
  if (slope >= 0) return null; // performance did not decay — no half-life to fit
  return (-Math.LN2 / slope);
}

export function learnRetentionHalflives(pairs: PredictionPair[]): LearnedRetention {
  const bySkill = new Map<Id, { gapDays: number; r: number }[]>();
  for (const pair of pairs) {
    if (pair.elapsedDays <= 0) continue;
    (bySkill.get(pair.skillId) ?? bySkill.set(pair.skillId, []).get(pair.skillId)!).push({
      gapDays: pair.elapsedDays,
      r: pair.realisedPerformance,
    });
  }

  const rawFits = new Map<Id, { h: number; samples: { gapDays: number; r: number }[] }>();
  for (const [skillId, samples] of bySkill) {
    if (samples.length < MIN_PAIRS_PER_SKILL) continue;
    const h = fitHalfLife(samples);
    if (h !== null && Number.isFinite(h)) rawFits.set(skillId, { h, samples });
  }

  // Pooled slope across all skills' samples (shared prior strength).
  const allSamples = [...rawFits.values()].flatMap((f) => f.samples);
  const pooledH = fitHalfLife(allSamples);

  const halfLives: Record<Id, number> = {};
  const sampleCounts: Record<Id, number> = {};
  const omitted: Id[] = [];
  for (const [skillId, samples] of bySkill) {
    sampleCounts[skillId] = samples.length;
    const fit = rawFits.get(skillId);
    if (!fit || pooledH === null) {
      omitted.push(skillId);
      continue;
    }
    // Shrink toward the pooled fit: weight n/(n+k).
    const w = fit.samples.length / (fit.samples.length + SHRINKAGE_PSEUDO_COUNT);
    const shrunk = fit.h * w + pooledH * (1 - w);
    const clamped = Math.max(HALF_LIFE_BOUNDS[0], Math.min(HALF_LIFE_BOUNDS[1], shrunk));
    halfLives[skillId] = Number(clamped.toFixed(2));
  }
  if (Object.keys(halfLives).length === 0 && pooledH !== null) {
    // Nothing met the per-skill bar; report the pooled fit alone is not
    // applied either — the built-in curve stands until evidence accumulates.
  }

  return {
    halfLives,
    pooledHalfLife: pooledH === null ? null : Number(pooledH.toFixed(2)),
    sampleCounts,
    omitted,
  };
}
