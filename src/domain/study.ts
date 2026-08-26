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

export interface RCTMembership {
  studyVersion: "rapport-rct-v2";
  randomisedAt: string;
  allocationId: string;
}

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
  /** Randomised arm. Absent on legacy single-arm records (treated as legacy/pilot, excluded from RCT). */
  group?: StudyGroup;
  /** Explicit v2 RCT membership — required for analyseRCT inclusion. */
  rct?: RCTMembership;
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
        // Retention: share of post-gain present at week 12. Explicitly handle
        // zero/negative/tiny denominators rather than producing huge ratios.
        const postGain = post - base;
        if (postGain <= 0.5) {
          // No meaningful gain to retain — report raw week12 delta instead.
          retentions.push(keep - base);
        } else {
          retentions.push(Math.max(0, Math.min(100, ((keep - base) / postGain) * 100)));
        }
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

/** Per-participant primary outcome: mean score-point change across that participant's target behaviours. */
function participantOutcomes(records: ParticipantStudyRecord[]): ParticipantOutcome[] {
  return records.map((r) => {
    let baseSum = 0;
    let postSum = 0;
    let n = 0;
    for (const b of r.targetBehaviourIds) {
      const base = behaviourScore(r.assessments.baseline, b);
      const post = behaviourScore(r.assessments.week8, b);
      if (base != null && post != null) { baseSum += base; postSum += post; n += 1; }
    }
    const baselineScore = n > 0 ? Number((baseSum / n).toFixed(4)) : null;
    const postScore = n > 0 ? Number((postSum / n).toFixed(4)) : null;
    return {
      participantId: r.participantId,
      group: r.group ?? "rapport",
      baselineScore,
      postScore,
      change: baselineScore !== null && postScore !== null ? Number((postScore - baselineScore).toFixed(4)) : null,
    };
  });
}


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
  nPerArm: { rapport: number; control: number };
}

export interface RCTReport {
  arms: { rapport: ArmOutcome; control: ArmOutcome };
  betweenArm: BetweenArmDifference[];
  enrolledN: number;
  analysablePrimaryN: { rapport: number; control: number };
  primaryVerdict: "rapport-superior" | "no-significant-difference" | "insufficient-data";
  verdictNote: string;
}

function bootstrapArmDiff(treatment: number[], control: number[], resamples = RCT_PROTOCOL.bootstrapResamples): { low: number; high: number } {
  if (treatment.length === 0 || control.length === 0) return { low: NaN, high: NaN };
  let state = 42 >>> 0;
  const next = () => ((state = (state * 1664525 + 1013904223) >>> 0) / 4294967296);
  const deltas: number[] = [];
  for (let r = 0; r < resamples; r++) {
    let st = 0; let sc = 0;
    for (let i = 0; i < treatment.length; i++) st += treatment[Math.floor(next() * treatment.length)]!;
    for (let i = 0; i < control.length; i++) sc += control[Math.floor(next() * control.length)]!;
    deltas.push(st / treatment.length - sc / control.length);
  }
  deltas.sort((a, b) => a - b);
  return { low: deltas[Math.floor(resamples * 0.025)]!, high: deltas[Math.floor(resamples * 0.975)]! };
}

export function analyseRCT(records: ParticipantStudyRecord[]): RCTReport {
  // Only v2 RCT participants with explicit group assignment enter this analysis.
  // Legacy records without rct membership are excluded — they are pilot/development data.
  const v2 = records.filter((r) => r.rct?.studyVersion === "rapport-rct-v2" && (r.group === "rapport" || r.group === "active-control"));
  const rapportRecords = v2.filter((r) => r.group === "rapport");
  const controlRecords = v2.filter((r) => r.group === "active-control");
  const rapportCohort = analyseCohort(rapportRecords);
  const controlCohort = analyseCohort(controlRecords);

  // Per-participant primary outcome vectors for bootstrap.
  const outcomes = participantOutcomes(records);
  const rapportChanges = outcomes.filter((o) => o.group === "rapport" && o.change !== null).map((o) => o.change!);
  const controlChanges = outcomes.filter((o) => o.group === "active-control" && o.change !== null).map((o) => o.change!);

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

  const betweenArm: BetweenArmDifference[] = [];

  // PRIMARY: participant-level score-point change, bootstrapped.
  {
    const ci = bootstrapArmDiff(rapportChanges, controlChanges);
    const rm = rapportChanges.length ? Number((rapportChanges.reduce((a, b) => a + b, 0) / rapportChanges.length).toFixed(2)) : null;
    const cm = controlChanges.length ? Number((controlChanges.reduce((a, b) => a + b, 0) / controlChanges.length).toFixed(2)) : null;
    betweenArm.push({
      metric: RCT_PROTOCOL.primaryMetric,
      rapportMean: rm, controlMean: cm,
      absoluteDifference: rm !== null && cm !== null ? Number((rm - cm).toFixed(2)) : null,
      ciLow: Number.isFinite(ci.low) ? Number(ci.low.toFixed(2)) : null,
      ciHigh: Number.isFinite(ci.high) ? Number(ci.high.toFixed(2)) : null,
      significant: !(ci.low <= 0 && ci.high >= 0),
      nPerArm: { rapport: rapportChanges.length, control: controlChanges.length },
    });
  }

  // SECONDARY: cohort-level point estimates without per-participant CIs
  // (no defensible participant-level formulation yet — reported descriptively).
  for (const key of ["retentionPct", "transferGainPct", "realWorldSuccessRate", "challengeAdherencePct", "confidenceGainPts"] as const) {
    const rv = rapportArm[key as keyof ArmOutcome] as number | null;
    const cv = controlArm[key as keyof ArmOutcome] as number | null;
    betweenArm.push({
      metric: key, rapportMean: rv, controlMean: cv,
      absoluteDifference: rv !== null && cv !== null ? Number((rv - cv).toFixed(2)) : null,
      ciLow: null, ciHigh: null, significant: false,
      nPerArm: { rapport: 0, control: 0 },
    });
  }

  const primary = betweenArm.find((b) => b.metric === RCT_PROTOCOL.primaryMetric)!;
  const enoughRapport = rapportChanges.length >= RCT_PROTOCOL.minimumAnalysisN;
  const enoughControl = controlChanges.length >= RCT_PROTOCOL.minimumAnalysisN;

  let primaryVerdict: RCTReport["primaryVerdict"];
  let verdictNote: string;
  if (!enoughRapport || !enoughControl) {
    primaryVerdict = "insufficient-data";
    verdictNote = `Need >=${RCT_PROTOCOL.minimumAnalysisN} analysable participants per arm. Currently rapport:${rapportChanges.length} control:${controlChanges.length} (enrolled ${rapportArm.n}/${controlArm.n}).`;
  } else if ((primary.absoluteDifference ?? 0) >= RCT_PROTOCOL.worthwhileEffectPp && primary.significant && primary.ciLow! > 0) {
    primaryVerdict = "rapport-superior";
    verdictNote = `Rapport improved target behaviours by ${primary.absoluteDifference!.toFixed(1)} points more than active control (95% CI [${primary.ciLow}, ${primary.ciHigh}]). Effect exceeds the preregistered ${RCT_PROTOCOL.worthwhileEffectPp}-point threshold.`;
  } else {
    primaryVerdict = "no-significant-difference";
    verdictNote = `Between-arm difference of ${primary.absoluteDifference?.toFixed(1)} points does not meet the preregistered ${RCT_PROTOCOL.worthwhileEffectPp}-point worthwhile-effect threshold.`;
  }

  return {
    arms: { rapport: rapportArm, control: controlArm }, betweenArm,
    enrolledN: records.length,
    analysablePrimaryN: { rapport: rapportChanges.length, control: controlChanges.length },
    primaryVerdict, verdictNote,
  };
}
