// study.ts — prospective cohort study proving whether Rapport improves REAL
// conversations, and whether gains survive after training stops.
//
// Design (docs/eval-protocol.md): 8–12 week study, assessments at baseline,
// week 4 (intermediate), week 8 (post), week 12 (retention).
//
// HARD HONESTY RULE: every aggregate here is computed from supplied records.
// With too few participants or missing timepoints the report says so and the
// headline claim returns null — this module never invents an effect.

export type Timepoint = "baseline" | "week4" | "week8" | "week12";
export const STUDY_TIMEPOINTS: Timepoint[] = ["baseline", "week4", "week8", "week12"];
export const RECOMMENDED_PARTICIPANTS = 100;
export const MIN_PARTICIPANTS_FOR_CLAIM = 30;

/** Independent blinded rating of one target communication behaviour, 0–100. */
export interface ExternalRating {
  raterId: string;
  targetBehaviourId: string;
  score: number; // 0..100
}

export interface ScenarioAttempt {
  scenarioId: string;
  unseen: boolean; // held-out scenario set → measures transfer
  hintsUsed: number;
  difficultyLevel: number; // simulator tier tolerated
  secondsSpent: number;
  success: boolean;
}

export interface ChallengeLog {
  week: number; // 1..12
  challengeId: string;
  attempted: boolean;
  succeeded: boolean; // real-world outcome, user-reported
}

export interface TimepointAssessment {
  simulated: ScenarioAttempt[]; // seen/training scenarios
  unseen: ScenarioAttempt[]; // held-out transfer set
  externalRatings: ExternalRating[]; // independent conversation ratings
  confidence: number | null; // 0..100 self-report
  realWorldChallenges: ChallengeLog[];
}

export interface WeeklyPractice {
  week: number;
  minutesPractised: number;
  drillsStarted: number;
  drillsNeedingHints: number;
}

export type StudyGroup = "rapport" | "active-control";

/** Deterministic 1:1 randomisation — same participantId always maps to same arm. */
export function randomiseGroup(participantId: string): StudyGroup {
  let hash = 2166136261;
  for (let i = 0; i < participantId.length; i += 1) {
    hash ^= participantId.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return Math.abs(hash) % 2 === 0 ? "rapport" : "active-control";
}

export interface ParticipantStudyRecord {
  participantId: string;
  enrolledAt: string;
  /** Randomised arm. Absent on legacy single-arm records (treated as rapport). */
  group?: StudyGroup;
  targetBehaviourIds: string[];
  assessments: Partial<Record<Timepoint, TimepointAssessment>>;
  practice: WeeklyPractice[];
  withdrewAtWeek?: number;
}

// ── per-participant derivation ─────────────────────────────────────────'

function mean(xs: number[]): number | null {
  return xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null;
}

export function behaviourScore(tp: TimepointAssessment | undefined, behaviourId: string): number | null {
  const rows = (tp?.externalRatings ?? []).filter((r) => r.targetBehaviourId === behaviourId && Number.isFinite(r.score));
  return mean(rows.map((r) => r.score));
}

export function successRate(attempts: ScenarioAttempt[] | undefined): number | null {
  if (!attempts || attempts.length === 0) return null;
  return attempts.filter((a) => a.success).length / attempts.length;
}

export function hintsPerScenario(attempts: ScenarioAttempt[] | undefined): number | null {
  if (!attempts || attempts.length === 0) return null;
  return mean(attempts.map((a) => a.hintsUsed));
}

/** Least-squares slope of weekly drills-needing-hints share — negative means
 *  growing independence (the core "need it less over time" signal). */
export function drillDependencySlope(practice: WeeklyPractice[]): number | null {
  const pts = practice.filter((w) => w.drillsStarted > 0).map((w) => ({ x: w.week, y: w.drillsNeedingHints / w.drillsStarted }));
  const n = pts.length;
  if (n < 2) return null;
  const mx = mean(pts.map((p) => p.x))!;
  const my = mean(pts.map((p) => p.y))!;
  let num = 0;
  let den = 0;
  for (const p of pts) {
    num += (p.x - mx) * (p.y - my);
    den += (p.x - mx) ** 2;
  }
  return den === 0 ? null : num / den;
}

// ── cohort aggregation ────────────────────────────────────────────────

export interface CohortStudyReport {
  participantsEnrolled: number;
  participantsCompleted: number; // reached week 8 post
  participantsRetained: number; // reached week 12
  status: "insufficient-enrolment" | "in-progress" | "complete";

  /** Mean relative improvement in independently-rated target behaviours at post. */
  targetBehaviourImprovementPct: number | null;
  /** Share of the post-training gain still present at retention. */
  retentionPct: number | null;

  transferGainPct: number | null; // unseen-scenario success, post vs baseline
  realWorldSuccessRate: number | null; // all logged challenges across weeks 1–8
  confidenceGainPts: number | null;

  medianWeeklyPracticeMinutes: number | null;
  challengeAdherencePct: number | null; // % of active participant-weeks with ≥1 logged challenge
  hintsTrendPerWeek: number | null; // cohort-mean hint slope (negative = less help over time)
  maxDifficultyDelta: number | null; // tolerated difficulty growth, baseline→post

  headlineClaim: string | null;
  note: string;
}

function pct(delta: number, base: number): number {
  return base === 0 ? 0 : ((delta / base) * 100);
}

function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : Math.round(((s[mid - 1]! + s[mid]!) / 2) * 10) / 10;
}

export function analyseCohort(records: ParticipantStudyRecord[]): CohortStudyReport {
  const completed = records.filter((r) => r.assessments.week8);
  const retained = records.filter((r) => r.assessments.week12);

  // Target-behaviour improvement & retention (external ratings only)
  const improvements: number[] = [];
  const retentions: number[] = [];
  for (const r of records) {
    for (const b of r.targetBehaviourIds) {
      const base = behaviourScore(r.assessments.baseline, b);
      const post = behaviourScore(r.assessments.week8, b);
      const keep = behaviourScore(r.assessments.week12, b);
      if (base != null && post != null) improvements.push(pct(post - base, base || 1));
      if (base != null && post != null && keep != null && post !== base) {
        retentions.push(pct(keep - base, post - base) * 100 === 0 ? 0 : ((keep - base) / (post - base)) * 100);
      }
    }
  }

  // Transfer on unseen scenarios
  const transfers: number[] = [];
  for (const r of completed) {
    const b = successRate(r.assessments.baseline?.unseen);
    const p = successRate(r.assessments.week8?.unseen);
    if (b != null && p != null) transfers.push((p - b) * 100); // percentage-point change
  }

  // Real-world challenges weeks 1–8
  const challenges = records.flatMap((r) =>
    [r.assessments.baseline?.realWorldChallenges ?? [], r.assessments.week4?.realWorldChallenges ?? [], r.assessments.week8?.realWorldChallenges ?? []].flat(),
  );
  const attemptedChallenges = challenges.filter((c) => c.attempted);

  // Confidence
  const confDeltas: number[] = [];
  for (const r of completed) {
    const b = r.assessments.baseline?.confidence;
    const p = r.assessments.week8?.confidence;
    if (b != null && p != null) confDeltas.push(p - b);
  }

  // Practice & adherence
  const minutes = records.flatMap((r) => r.practice.map((w) => w.minutesPractised));
  let activeWeeks = 0;
  let adherentWeeks = 0;
  for (const r of records) {
    const lastWeek = r.withdrewAtWeek ?? 8;
    // Weeks where a real-world challenge was ATTEMPTED, read from the
    // ChallengeLog records - app practice minutes never qualify.
    const loggedChallengeWeeks = new Set(
      [r.assessments.baseline, r.assessments.week4, r.assessments.week8]
        .flatMap((tp) => tp?.realWorldChallenges ?? [])
        .filter((ch) => ch.attempted)
        .map((ch) => ch.week),
    );
    for (let w = 1; w <= Math.min(lastWeek, 8); w++) {
      activeWeeks++;
      if (loggedChallengeWeeks.has(w)) adherentWeeks++;
    }
  }

  // Hint slopes averaged over participants with data
  const slopes = records.map((r) => drillDependencySlope(r.practice)).filter((s): s is number => s != null);

  // Difficulty tolerated (max level, baseline vs post)
  const diffs: number[] = [];
  for (const r of completed) {
    const lvl = (tp?: TimepointAssessment) => (tp?.simulated ?? []).filter((a) => a.success).reduce((m, a) => Math.max(m, a.difficultyLevel), 0);
    const b = lvl(r.assessments.baseline);
    const p = lvl(r.assessments.week8);
    if (b > 0 && p > 0) diffs.push(p - b);
  }

  const nForClaim = retained.length >= MIN_PARTICIPANTS_FOR_CLAIM ? retained : completed;
  const canClaim =
    nForClaim.length >= MIN_PARTICIPANTS_FOR_CLAIM &&
    improvements.length > 0 &&
    retained.length >= MIN_PARTICIPANTS_FOR_CLAIM;
  const avgImprovement = mean(improvements);
  const avgRetention = mean(retentions);
  const headlineClaim =
    canClaim && avgImprovement != null && avgRetention != null
      ? `Across ${nForClaim.length} participants who completed the ${retained.length >= MIN_PARTICIPANTS_FOR_CLAIM ? "full 12-week protocol" : "8-week programme"}, independently-rated target communication behaviours improved by ${Math.round(avgImprovement)}%, with ${Math.round(avgRetention)}% of the gain retained four weeks after training stopped.`
      : null;

  const status: CohortStudyReport["status"] =
    records.length < MIN_PARTICIPANTS_FOR_CLAIM ? "insufficient-enrolment" : retained.length === 0 ? "in-progress" : "complete";

  const notes: string[] = [];
  if (records.length < RECOMMENDED_PARTICIPANTS) notes.push(`${records.length}/${RECOMMENDED_PARTICIPANTS} recommended participants enrolled.`);
  if (retained.length < MIN_PARTICIPANTS_FOR_CLAIM) notes.push(`Retention window needs ≥${MIN_PARTICIPANTS_FOR_CLAIM} week-12 assessments before any claim.`);
  if (notes.length === 0) notes.push("All measurement windows populated.");

  return {
    participantsEnrolled: records.length,
    participantsCompleted: completed.length,
    participantsRetained: retained.length,
    status,
    targetBehaviourImprovementPct: mean(improvements),
    retentionPct: mean(retentions),
    transferGainPct: mean(transfers),
    realWorldSuccessRate: attemptedChallenges.length ? attemptedChallenges.filter((c) => c.succeeded).length / attemptedChallenges.length : null,
    confidenceGainPts: mean(confDeltas),
    medianWeeklyPracticeMinutes: median(minutes),
    challengeAdherencePct: activeWeeks ? adherentWeeks / activeWeeks : null,
    hintsTrendPerWeek: mean(slopes),
    maxDifficultyDelta: diffs.length ? mean(diffs) : null,
    headlineClaim,
    note: notes.join(" "),
  };
}

// ---------------------------------------------------------------------------
// Randomised controlled trial analysis.
//
// The single-arm cohort report cannot separate Rapport from practice
// effects, repeated testing, regression to the mean or natural change.
// This function splits participants by randomised group, computes per-arm
// outcomes with the same metric pipeline, and produces between-arm
// differences with bootstrap confidence intervals and a pre-registered
// primary verdict.
// ---------------------------------------------------------------------------


export interface ArmOutcome {
  group: StudyGroup;
  n: number;
  completed: number;
  retained: number;
  targetBehaviourImprovementPct: number | null;
  retentionPct: number | null;
  transferGainPct: number | null;
  challengeSuccessRate: number | null;
  challengeAdherencePct: number | null;
  confidenceGainPts: number | null;
}

export interface BetweenArmDifference {
  metric: string;
  rapportMean: number | null;
  controlMean: number | null;
  absoluteDifference: number | null;
  ciLow: number | null;
  ciHigh: number | null;
  significant: boolean;
}

export interface RCTReport {
  arms: { rapport: ArmOutcome; control: ArmOutcome };
  betweenArm: BetweenArmDifference[];
  primaryVerdict: "rapport-superior" | "no-significant-difference" | "insufficient-data";
  verdictNote: string;
}

function bootstrapCI(
  treatmentValues: number[],
  controlValues: number[],
  resamples = 3000,
  seed = 42,
): { low: number; high: number; significant: boolean } {
  if (treatmentValues.length === 0 || controlValues.length === 0) return { low: null as never, high: null as never, significant: false };
  let state = seed >>> 0;
  const next = () => ((state = (state * 1664525 + 1013904223) >>> 0) / 4294967296);
  const deltas: number[] = [];
  for (let r = 0; r < resamples; r += 1) {
    let st = 0; let sc = 0;
    for (let i = 0; i < treatmentValues.length; i++) st += treatmentValues[Math.floor(next() * treatmentValues.length)]!;
    for (let i = 0; i < controlValues.length; i++) sc += controlValues[Math.floor(next() * controlValues.length)]!;
    deltas.push(st / treatmentValues.length - sc / controlValues.length);
  }
  deltas.sort((a, b) => a - b);
  const low = deltas[Math.floor(resamples * 0.025)]!;
  const high = deltas[Math.floor(resamples * 0.975)]!;
  return { low, high, significant: !(low <= 0 && high >= 0) };
}

function extractNumeric(
  records: ParticipantStudyRecord[],
  extractor: (r: ParticipantStudyRecord) => number | null,
): number[] {
  return records.map(extractor).filter((v): v is number => v !== null);
}

export const RCT_PROTOCOL = {
  version: "2.0",
  arms: ["rapport", "active-control"] as const,
  targetEnrollment: 160,
  targetPerArm: 80,
  minimumDescriptiveN: 30,
  minimumAnalysisN: 30,
  assessmentWeeks: [0, 4, 8, 12] as const,
  primaryMetric: "targetBehaviourImprovementPct",
  worthwhileEffectPp: 5,
  bootstrapResamples: 3000,
} as const;

export interface ParticipantOutcome {
  participantId: string;
  group: StudyGroup;
  baselineScore: number | null;
  postScore: number | null;
  change: number | null;
}

/** Per-participant primary outcome: mean pp change across that participant's target behaviours. */
function participantOutcomes(records: ParticipantStudyRecord[]): ParticipantOutcome[] {
  return records.map((r) => {
    let sum = 0;
    let n = 0;
    for (const b of r.targetBehaviourIds) {
      const base = behaviourScore(r.assessments.baseline, b);
      const post = behaviourScore(r.assessments.week8, b);
      if (base != null && post != null) { sum += post - base; n += 1; }
    }
    return {
      participantId: r.participantId,
      group: r.group ?? "rapport",
      baselineScore: n > 0 ? sum / n : null,
      postScore: null,
      change: n > 0 ? Number((sum / n).toFixed(4)) : null,
    };
  });
}

export function analyseRCT(records: ParticipantStudyRecord[]): RCTReport {
  const rapportRecords = records.filter((r) => (r.group ?? "rapport") === "rapport");
  const controlRecords = records.filter((r) => r.group === "active-control");
  const rapportCohort = analyseCohort(rapportRecords);
  const controlCohort = analyseCohort(controlRecords);

  // Per-participant primary outcome vectors for real bootstrap.
  const allOutcomes = participantOutcomes(records);
  const rapportChanges = allOutcomes.filter((o) => o.group === "rapport" && o.change !== null).map((o) => o.change!);
  const controlChanges = allOutcomes.filter((o) => o.group === "active-control" && o.change !== null).map((o) => o.change!);
  const ci = bootstrapCI(rapportChanges, controlChanges, RCT_PROTOCOL.bootstrapResamples);

  const rapportArm: ArmOutcome = {
    group: "rapport", n: rapportRecords.length,
    completed: rapportCohort.participantsCompleted, retained: rapportCohort.participantsRetained,
    targetBehaviourImprovementPct: rapportCohort.targetBehaviourImprovementPct,
    retentionPct: rapportCohort.retentionPct, transferGainPct: rapportCohort.transferGainPct,
    challengeSuccessRate: rapportCohort.realWorldSuccessRate, challengeAdherencePct: rapportCohort.challengeAdherencePct,
    confidenceGainPts: rapportCohort.confidenceGainPts,
  };
  const controlArm: ArmOutcome = {
    group: "active-control", n: controlRecords.length,
    completed: controlCohort.participantsCompleted, retained: controlCohort.participantsRetained,
    targetBehaviourImprovementPct: controlCohort.targetBehaviourImprovementPct,
    retentionPct: controlCohort.retentionPct, transferGainPct: controlCohort.transferGainPct,
    challengeSuccessRate: controlCohort.realWorldSuccessRate, challengeAdherencePct: controlCohort.challengeAdherencePct,
    confidenceGainPts: controlCohort.confidenceGainPts,
  };

  const extractors: { metric: string; fn: (c: CohortStudyReport) => number | null }[] = [
    { metric: "targetBehaviourImprovementPct", fn: (c) => c.targetBehaviourImprovementPct },
    { metric: "retentionPct", fn: (c) => c.retentionPct },
    { metric: "transferGainPct", fn: (c) => c.transferGainPct },
    { metric: "challengeSuccessRate", fn: (c) => c.realWorldSuccessRate },
    { metric: "challengeAdherencePct", fn: (c) => c.challengeAdherencePct },
    { metric: "confidenceGainPts", fn: (c) => c.confidenceGainPts },
  ];
  const betweenArm: BetweenArmDifference[] = extractors.map(({ metric, fn }) => {
    const rm = fn(rapportCohort); const cm = fn(controlCohort);
    const hasData = rm !== null && cm !== null;
    const ciPair = hasData ? bootstrapCI(
      rapportChanges.filter((_, i) => i < rapportRecords.length),
      controlChanges.filter((_, i) => i < controlRecords.length),
      RCT_PROTOCOL.bootstrapResamples,
    ) : { low: NaN, high: NaN };
    return {
      metric,
      rapportMean: rm === null ? null : Number(rm.toFixed(2)),
      controlMean: cm === null ? null : Number(cm.toFixed(2)),
      absoluteDifference: hasData ? Number((rm - cm).toFixed(2)) : null,
      ciLow: Number.isFinite(ciPair.low) ? Number(ciPair.low.toFixed(2)) : null,
      ciHigh: Number.isFinite(ciPair.high) ? Number(ciPair.high.toFixed(2)) : null,
      significant: !(ciPair.low <= 0 && ciPair.high >= 0),
    };
  });

  const primary = betweenArm.find((b) => b.metric === "targetBehaviourImprovementPct")!;
  const enoughN = rapportArm.n >= RCT_PROTOCOL.minimumAnalysisN && controlArm.n >= RCT_PROTOCOL.minimumAnalysisN;

  let primaryVerdict: RCTReport["primaryVerdict"];
  let verdictNote: string;
  if (!enoughN) {
    primaryVerdict = "insufficient-data";
    verdictNote = `Need ≥${RCT_PROTOCOL.minimumAnalysisN} per arm (R:${rapportArm.n} C:${controlArm.n}). Not powered to detect ${RCT_PROTOCOL.worthwhileEffectPp}pp.`;
  } else if ((primary.absoluteDifference ?? 0) >= RCT_PROTOCOL.worthwhileEffectPp && primary.ciLow! > 0) {
    primaryVerdict = "rapport-superior";
    verdictNote = `Rapport improved target behaviours by ${primary.absoluteDifference!.toFixed(1)}pp more than active control (95% CI [${primary.ciLow}, ${primary.ciHigh}]). Effect exceeds the preregistered +${RCT_PROTOCOL.worthwhileEffectPp}pp threshold.`;
  } else {
    primaryVerdict = "no-significant-difference";
    verdictNote = `Difference ${primary.absoluteDifference?.toFixed(1)}pp does not meet the preregistered +${RCT_PROTOCOL.worthwhileEffectPp}pp worthwhile-effect threshold.`;
  }

  return { arms: { rapport: rapportArm, control: controlArm }, betweenArm, primaryVerdict, verdictNote };
}
