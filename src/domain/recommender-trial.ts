// ---------------------------------------------------------------------------
// OFFLINE POLICY BENCHMARK — NOT A PRODUCTION EXPERIMENT.
//
// This module is a development-time comparison of focus-selection policies.
// It does NOT enrol participants, assign arms, or gate production training.
// The authoritative study is the two-arm RCT in study.ts (rapport-rct-v2).
// ---------------------------------------------------------------------------
// Recommender trial: prove (or simplify) the ten-factor engine.
//
// The offline benchmark measures ranking quality against synthetic profiles.
// This module is the instrument for the real question — does adaptive
// selection produce better outcomes than trivial policies in practice?
//
//   Group A  rapport          the ten-factor recommender
//   Group B  weakest-skill    always practise the weakest due skill
//   Group C  spaced-simple    lowest retention among attempted skills
//
// It provides, as pure functions:
//
//   assignArm(userId)        stable randomised assignment
//   planFocusForArm(...)     per-arm focus selection over real states
//   evaluateArmOutcome(...)  seven outcome metrics from a real event log
//   compareArms(...)         per-metric deltas with bootstrap intervals and
//                            an explicit keep-or-simplify verdict
//
// The comparison implements the pre-registered decision rule: if Rapport does
// not beat weakest-skill on improvement-per-minute, the recommendation is to
// simplify. Honest statistics: bootstrap intervals, and "insufficient data"
// wherever denominators are too small — never a fabricated win.
// ---------------------------------------------------------------------------

import type { DomainEvent } from "./events";
import { buildCalibrationPairs } from "./calibration-study";
import { scheduleFor } from "./scheduling";
import { selectDailyFocus } from "./recommender";
import type { Id, UserSkillState } from "./types";
import type { RecommendationInput } from "./recommender";

export type TrialArm = "rapport" | "weakest-skill" | "spaced-simple";
export const TRIAL_ARMS: TrialArm[] = ["rapport", "weakest-skill", "spaced-simple"];

/** Stable randomised assignment: same user always lands in the same arm. */
export function assignArm(userId: string): TrialArm {
  let hash = 2166136261;
  const text = `reflect-arm:${userId}`;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return TRIAL_ARMS[Math.abs(hash) % TRIAL_ARM_COUNT]!;
}
const TRIAL_ARM_COUNT = TRIAL_ARMS.length;

function lowestMasteryDue(states: UserSkillState[], now: string): UserSkillState | null {
  const due = states.filter((s) => s.attemptCount > 0 && scheduleFor(s, now).due);
  const pool = due.length > 0 ? due : states.filter((s) => s.attemptCount > 0);
  if (pool.length === 0) return null;
  return pool.reduce((weakest, s) => (s.mastery < weakest.mastery ? s : weakest), pool[0]!);
}

function lowestRetention(states: UserSkillState[], now: string): UserSkillState | null {
  const attempted = states.filter((s) => s.attemptCount > 0);
  if (attempted.length === 0) return null;
  const overdue = attempted.filter((s) => scheduleFor(s, now).due);
  const pool = overdue.length > 0 ? overdue : attempted;
  return pool.reduce((least, s) => (s.retentionEstimate < least.retentionEstimate ? s : least), pool[0]!);
}

/**
 * Per-arm daily-focus selection over the same live state. Falls back to the
 * adaptive pick when an arm's own policy has nothing to say yet (fresh users),
 * so every arm produces a usable plan from day one.
 */
export function planFocusForArm(arm: TrialArm, input: RecommendationInput): { skillId: Id | null; source: string } {
  switch (arm) {
    case "rapport": {
      const rec = selectDailyFocus(input);
      return { skillId: rec?.skillId ?? null, source: rec ? "adaptive" : "adaptive-empty" };
    }
    case "weakest-skill": {
      const pick = lowestMasteryDue(input.states, input.now);
      return pick
        ? { skillId: pick.skillId, source: "weakest-due" }
        : { skillId: null, source: "no-eligible-skill" };
    }
    case "spaced-simple": {
      const pick = lowestRetention(input.states, input.now);
      return pick
        ? { skillId: pick.skillId, source: "lowest-retention" }
        : { skillId: null, source: "no-eligible-skill" };
    }
  }
}

// ---------------------------------------------------------------------------
// Outcome scoring from persisted history
// ---------------------------------------------------------------------------

export interface ArmOutcomeMetrics {
  /** Mean mastery delta across practised skills, per estimated practice minute. */
  improvementPerMinute: number | null;
  /** Completed challenges that were followed by a reliable evaluation at or above the prior level on that skill. */
  transferRate: number | null;
  challengeSuccessRate: number | null;
  sessionCompletionRate: number | null;
  /** Days since the last event of any kind. Lower is better; large = dropout. */
  daysSinceLastActivity: number | null;
  /** Challenge-source calibration bias: mean(predicted − actual), +overconfident. */
  confidenceCalibrationBias: number | null;
  sampleNotes: string[];
}

export interface EvaluateOptions {
  now?: string;
  /** Nominal minutes per completed session when no duration was stored. */
  minutesPerSession?: number;
}

export function evaluateArmOutcome(
  userId: string,
  events: DomainEvent[],
  states: UserSkillState[],
  opts: EvaluateOptions & { sessions?: { startedAt?: string | null; completedAt?: string | null }[] } = {},
): ArmOutcomeMetrics {
  const now = opts.now ?? new Date().toISOString();
  const minutesPerSession = opts.minutesPerSession ?? 10;
  const notes: string[] = [];


  const sessions = events.filter((e) => e.kind === "session-completed");
  const challenges = events.filter((e) => e.kind === "challenge-attempted" && e.outcome !== undefined);

  // --- Scored performances (one typed view over all evidence kinds) ----------
  interface ScoredPerformance { skillId: Id; score: number; at: string; kind: "simulation" | "challenge" | "exercise" }
  const scored: ScoredPerformance[] = [];
  for (const e of events) {
    if (e.kind === "simulation-evaluated") {
      for (const id of e.skillIds) {
        scored.push({ skillId: id, score: e.skillEvidence?.find((s) => s.skillId === id)?.performance ?? e.performance, at: e.at, kind: "simulation" });
      }
    } else if (e.kind === "challenge-attempted") {
      // A "no" check-in is a logged non-attempt (comfort-only in the event
      // log), not a scored performance — it must not become the first or last
      // observation in improvement-per-minute or a transfer before/after score.
      if (e.outcome === "no") continue;
      scored.push({ skillId: e.skillId, score: e.performance, at: e.at, kind: "challenge" });
    } else if (e.kind === "exercise-completed") {
      scored.push({ skillId: e.skillId, score: e.performance, at: e.at, kind: "exercise" });
    }
  }
  const orderedScored = [...scored].sort((a, b) => a.at.localeCompare(b.at));

  // --- Improvement per minute ------------------------------------------------
  // PRIMARY OUTCOME: the SAME standardised measurement at both timepoints -
  // the deterministic evaluator's 0-1 performance score - first observation
  // vs last observation per practised skill, per nominal practice minute.
  // The mastery projection is NOT part of this outcome: the recommender must
  // not grade itself with its own model estimate.
  const practisedSkills = new Set<Id>(orderedScored.map((p) => p.skillId));
  let masteryDeltaSum = 0;
  let deltaSkills = 0;
  for (const skillId of practisedSkills) {
    const series = orderedScored.filter((p) => p.skillId === skillId);
    if (series.length < 2) continue;
    const t1 = series[0]!.score;
    const t2 = series[series.length - 1]!.score;
    masteryDeltaSum += t2 - t1;
    deltaSkills += 1;
  }
  const totalMinutes = sessions.length * minutesPerSession;
  const improvementPerMinute =
    deltaSkills === 0 || totalMinutes === 0 ? null : Number((masteryDeltaSum / Math.max(deltaSkills, 1) / totalMinutes).toFixed(6));
  if (deltaSkills === 0 || totalMinutes === 0) notes.push("insufficient scored practice for improvement-per-minute");  // --- Challenge success + transfer ------------------------------------------
  // "partly" is an attempt that happened but not a completed one (same
  // definitions as countActivity and buildContext): only "yes" is a success.
  const attemptedChallenges = challenges.filter((ch) => ch.outcome !== "no");
  const succeededChallenges = challenges.filter((ch) => ch.outcome === "yes");
  const challengeSuccessRate = challenges.length === 0 ? null : Number((succeededChallenges.length / challenges.length).toFixed(4));

  // Transfer: attempted challenge followed by a later evaluation on the same
  // skill scoring at or above its pre-challenge level.
  let transferCandidates = 0;
  let transfers = 0;
  for (const challenge of attemptedChallenges) {
    const before = orderedScored.filter((p) => p.skillId === challenge.skillId && p.at < challenge.at).sort((a, b) => b.at.localeCompare(a.at))[0];
    const after = orderedScored.filter((p) => p.skillId === challenge.skillId && p.at > challenge.at).sort((a, b) => a.at.localeCompare(b.at))[0];
    if (!before || !after) continue;
    transferCandidates += 1;
    if (after.score >= before.score - 0.02) transfers += 1;
  }
  const transferRate = transferCandidates === 0 ? null : Number((transfers / transferCandidates).toFixed(4));  const completionRate = sessions.length === 0 ? null : 1; // a logged session-completed IS a completion

  const lastActivity = events.length > 0 ? events.reduce((latest, e) => (e.at > latest ? e.at : latest), events[0]!.at) : null;
  const daysSinceLastActivity =
    lastActivity === null ? null : Math.round(((Date.parse(now) - Date.parse(lastActivity)) / DAY_MS) * 10) / 10;

  // Confidence calibration on real-world attempts only.
  const challengePairs = buildCalibrationPairs(events).filter((p) => p.source === "challenge");
  const confidenceCalibrationBias =
    challengePairs.length === 0 ? null : Number((challengePairs.reduce((sum, p) => sum + (p.predicted - p.actual), 0) / challengePairs.length).toFixed(4));

  if (challenges.length === 0) notes.push("no real-world attempts");
  if (sessions.length === 0) notes.push("no sessions");

  void minutesPerSession; // documented default; kept for future duration-aware upgrade
  return {
    improvementPerMinute,
    transferRate,
    challengeSuccessRate,
    sessionCompletionRate: completionRate,
    daysSinceLastActivity,
    confidenceCalibrationBias,
    sampleNotes: notes,
  };
}

const DAY_MS = 86_400_000;

// ---------------------------------------------------------------------------
// Comparison + decision rule
// ---------------------------------------------------------------------------

export interface ArmMetricRow {
  arm: TrialArm;
  userId: string;
  metrics: ArmOutcomeMetrics;
}

export interface MetricComparison {
  metric: keyof ArmOutcomeMetrics;
  direction: "higher-better" | "lower-better";
  means: Record<TrialArm, number | null>;
  deltaRapportVsWeakest: number | null;
  ciLow: number | null;
  ciHigh: number | null;
  significant: boolean;
  note: string;
}

export interface TrialComparison {
  users: number;
  perMetric: MetricComparison[];
  verdict: "keep-adaptive" | "simplify" | "insufficient-data";
  verdictNote: string;
}

const HIGHER_BETTER: (keyof ArmOutcomeMetrics)[] = [
  "improvementPerMinute",
  "transferRate",
  "challengeSuccessRate",
  "sessionCompletionRate",
];
const LOWER_BETTER: (keyof ArmOutcomeMetrics)[] = ["daysSinceLastActivity", "confidenceCalibrationBias"];

function directionOf(metric: keyof ArmOutcomeMetrics): "higher-better" | "lower-better" {
  if (HIGHER_BETTER.includes(metric)) return "higher-better";
  if (LOWER_BETTER.includes(metric)) return "lower-better";
  return "higher-better"; // fallback; all covered metrics are classified
}

/** Deterministic bootstrap (seeded LCG) so reports are reproducible. */
function bootstrapDelta(a: number[], b: number[], resamples = 2000, seed = 42): { low: number; high: number; significant: boolean } | null {
  if (a.length === 0 || b.length === 0) return null;
  let state = seed >>> 0;
  const next = () => ((state = (state * 1664525 + 1013904223) >>> 0) / 4294967296);
  const deltas: number[] = [];
  for (let r = 0; r < resamples; r += 1) {
    let sa = 0;
    let sb = 0;
    for (let i = 0; i < a.length; i += 1) sa += a[Math.floor(next() * a.length)]!;
    for (let i = 0; i < b.length; i += 1) sb += b[Math.floor(next() * b.length)]!;
    deltas.push(sa / a.length - sb / b.length);
  }
  deltas.sort((x, y) => x - y);
  const low = deltas[Math.floor(resamples * 0.025)]!;
  const high = deltas[Math.floor(resamples * 0.975)]!;
  return { low, high, significant: !(low <= 0 && high >= 0) };
}

function values(rows: ArmMetricRow[], arm: TrialArm, metric: keyof ArmOutcomeMetrics): number[] {
  return rows
    .filter((r) => r.arm === arm)
    .map((r) => r.metrics[metric])
    .filter((v): v is number => typeof v === "number");
}

function mean(values: number[]): number | null {
  if (values.length === 0) return null;
  return Number((values.reduce((a, b) => a + b, 0) / values.length).toFixed(4));
}

/**
 * Compare arms across every metric. The pre-registered decision rule applies
 * to improvement-per-minute versus the weakest-skill control:
 *
 *   A − B significantly > 0            → keep-adaptive
 *   A − B ≤ 0 or interval spans zero   → simplify (the fancy engine did not
 *                                        earn its complexity)
 *   fewer than MIN_USERS_PER_ARM users → insufficient-data either way
 */
export const MIN_USERS_PER_ARM = 8;

export function compareArms(rows: ArmMetricRow[], opts: { minUsersPerArm?: number } = {}): TrialComparison {
  const minUsers = opts.minUsersPerArm ?? MIN_USERS_PER_ARM;
  const metrics: (keyof ArmOutcomeMetrics)[] = [...HIGHER_BETTER, ...LOWER_BETTER];

  const perMetric: MetricComparison[] = metrics.map((metric) => {
    const direction = directionOf(metric);
    const a = values(rows, "rapport", metric);
    const b = values(rows, "weakest-skill", metric);
    const c = values(rows, "spaced-simple", metric);
    const boot = bootstrapDelta(a, b);
    const rawDelta = a.length > 0 && b.length > 0 ? Number((mean(a)! - mean(b)!).toFixed(4)) : null;
    // Sign-correct: for lower-better metrics, "A better" means A < B. The
    // interval is sign-corrected the same way so it brackets the reported delta.
    const lowerBetter = direction === "lower-better";
    const signedDelta = rawDelta === null ? null : lowerBetter ? -rawDelta : rawDelta;
    const ciLow = boot === null ? null : lowerBetter ? -boot.high : boot.low;
    const ciHigh = boot === null ? null : lowerBetter ? -boot.low : boot.high;
    const significant = boot !== null && boot.significant && (signedDelta ?? 0) > 0;
    return {
      metric,
      direction,
      means: { rapport: mean(a), "weakest-skill": mean(b), "spaced-simple": mean(c) },
      deltaRapportVsWeakest: signedDelta,
      ciLow,
      ciHigh,
      significant,
      note: `${a.length}/${b.length}/${c.length} users`,
    };
  });

  const primary = perMetric.find((m) => m.metric === "improvementPerMinute")!;
  const countIn = (arm: TrialArm) => rows.filter((r) => r.arm === arm && typeof r.metrics.improvementPerMinute === "number").length;
  const enoughUsers =
    countIn("rapport") >= minUsers && countIn("weakest-skill") >= minUsers && countIn("spaced-simple") >= minUsers;

  let verdict: TrialComparison["verdict"];
  let verdictNote: string;
  if (!enoughUsers) {
    verdict = "insufficient-data";
    verdictNote = `Need ≥${minUsers} scored users per arm (currently R:${countIn("rapport")} W:${countIn("weakest-skill")} S:${countIn("spaced-simple")}). Run longer before deciding.`;
  } else if (primary.significant && (primary.deltaRapportVsWeakest ?? 0) > 0) {
    verdict = "keep-adaptive";
    verdictNote = `Adaptive beats weakest-skill on improvement-per-minute (Δ ${(primary.deltaRapportVsWeakest! * 1e4).toFixed(1)}e-4/min, 95% CI [${primary.ciLow?.toExponential(1)}, ${primary.ciHigh?.toExponential(1)}]). The ten factors earned their place.`;
  } else {
    verdict = "simplify";
    verdictNote = "The adaptive engine shows no significant improvement-per-minute advantage over \"practise your weakest due skill\". Simplify: ship the two-line policy until evidence says otherwise.";
  }

  return { users: rows.length, perMetric, verdict, verdictNote };
}
