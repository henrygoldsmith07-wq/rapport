import { analyseRCT } from "../src/domain/study";
import { describe, expect, it } from "vitest";
import {
  analyseCohort,
  drillDependencySlope,
  MIN_PARTICIPANTS_FOR_CLAIM,
  type ParticipantStudyRecord,
  type ScenarioAttempt,
} from "../src/domain/study";

const BEHAVIOUR = "tb-listening";

function ratings(score: number) {
  return [
    { raterId: "rater-1", targetBehaviourId: BEHAVIOUR, score },
    { raterId: "rater-2", targetBehaviourId: BEHAVIOUR, score },
  ];
}

function attempts(opts: { unseen?: boolean; hints: number; success: boolean; difficulty: number }): ScenarioAttempt[] {
  return [{ scenarioId: `s-${Math.random().toString(36).slice(2, 7)}`, unseen: opts.unseen ?? false, hintsUsed: opts.hints, difficultyLevel: opts.difficulty, secondsSpent: 300, success: opts.success }];
}

/** Synthetic participant engineered so external-rated behaviour goes
 *  50 → 59 (+18%) at post and retains at 57.5 (83% of gain) at week 12. */
const NOW = "2026-08-20T09:00:00.000Z";
function studyParticipant(id: number): ParticipantStudyRecord {
  return {
    participantId: `p${id}`,
    enrolledAt: "2026-01-05",
    targetBehaviourIds: [BEHAVIOUR],
    assessments: {
      baseline: {
        simulated: attempts({ hints: 3, success: true, difficulty: 2 }),
        unseen: attempts({ unseen: true, hints: 3, success: false, difficulty: 2 }),
        externalRatings: ratings(50),
        confidence: 40,
        realWorldChallenges: [{ week: 0, challengeId: "base", attempted: true, succeeded: false }],
      },
      week8: {
        simulated: attempts({ hints: 1, success: true, difficulty: 5 }),
        unseen: attempts({ unseen: true, hints: 1, success: true, difficulty: 5 }),
        externalRatings: ratings(59), // +18% vs baseline 50
        confidence: 58, // +18 pts
        realWorldChallenges: [{ week: 8, challengeId: "post", attempted: true, succeeded: true }],
      },
      week12: {
        simulated: [],
        unseen: [],
        externalRatings: ratings(57.5), // retained (57.5−50)/(59−50) = 83.3%
        confidence: 55,
        realWorldChallenges: [],
      },
    } as ParticipantStudyRecord["assessments"],
    practice: [
      { week: 1, minutesPractised: 90, drillsStarted: 10, drillsNeedingHints: 9 },
      { week: 2, minutesPractised: 80, drillsStarted: 10, drillsNeedingHints: 7 },
      { week: 3, minutesPractised: 70, drillsStarted: 10, drillsNeedingHints: 5 },
      { week: 4, minutesPractised: 60, drillsStarted: 10, drillsNeedingHints: 3 },
    ],
  };
}

describe("prospective cohort analysis", () => {
  it("produces the headline claim once ≥MIN participants reach retention", () => {
    const records = Array.from({ length: MIN_PARTICIPANTS_FOR_CLAIM }, (_, i) => studyParticipant(i));
    const report = analyseCohort(records);
    expect(report.status).toBe("complete");
    expect(report.targetBehaviourImprovementPct).not.toBeNull();
    expect(report.targetBehaviourImprovementPct!).toBeCloseTo(18, 0);
    expect(report.retentionPct!).toBeCloseTo(83.3, 0);
    expect(report.headlineClaim).toMatch(/independently-rated target communication behaviours improved by 18%/);
    expect(report.headlineClaim).toMatch(/retained four weeks after training stopped/);
    // transfer on unseen scenarios: 0% → 100% success
    expect(report.transferGainPct!).toBeGreaterThan(90);
    // independence grows: hint slope negative
    expect(report.hintsTrendPerWeek!).toBeLessThan(0);
    expect(report.confidenceGainPts!).toBe(18);
  });

  it("refuses a claim below the participant floor and says why", () => {
    const report = analyseCohort([studyParticipant(1)]);
    expect(report.status).toBe("insufficient-enrolment");
    expect(report.headlineClaim).toBeNull();
    expect(report.note).toMatch(/recommended participants enrolled/);
    expect(report.note).toMatch(/week-12 assessments/);
  });

  it("marks an in-progress cohort that has post but no retention yet", () => {
    const partial = Array.from({ length: MIN_PARTICIPANTS_FOR_CLAIM }, (_, i) => {
      const p = studyParticipant(i);
      delete p.assessments.week12;
      return p;
    });
    const report = analyseCohort(partial);
    expect(report.status).toBe("in-progress");
    expect(report.participantsCompleted).toBe(MIN_PARTICIPANTS_FOR_CLAIM);
    expect(report.headlineClaim).toBeNull();
  });

  it("keeps retention a percentage: a participant with no meaningful gain is excluded, not averaged in points", () => {
    const improver = studyParticipant(1);
    const flat = studyParticipant(2);
    // No meaningful week-8 gain: 50 → 50.4 (+0.4), week 12 at 50.2.
    flat.assessments.week8!.externalRatings = ratings(50.4);
    flat.assessments.week12!.externalRatings = ratings(50.2);
    const report = analyseCohort([improver, flat]);
    // The improver retained (57.5 − 50) / (59 − 50) = 83.3%. The flat
    // participant's raw +0.2-point delta must not be averaged into that mean.
    expect(report.retentionPct!).toBeCloseTo(83.3, 0);
    expect(report.note).toMatch(/no meaningful week-8 gain/);
  });

  it("reports no retention percentage when nobody had a meaningful gain to retain", () => {
    const flat = studyParticipant(1);
    flat.assessments.week8!.externalRatings = ratings(50.4);
    flat.assessments.week12!.externalRatings = ratings(50.2);
    const report = analyseCohort([flat]);
    expect(report.retentionPct).toBeNull();
    expect(report.headlineClaim).toBeNull();
  });

  it("excludes zero-baseline behaviours from the relative improvement mean instead of inflating it", () => {
    const improver = studyParticipant(1); // 50 → 59 = +18%
    const fromZero = studyParticipant(2);
    // 0 → 50 has no defined relative improvement; the old `base || 1`
    // substituted a 1-point baseline and reported +5000%.
    fromZero.assessments.baseline!.externalRatings = ratings(0);
    fromZero.assessments.week8!.externalRatings = ratings(50);
    fromZero.assessments.week12!.externalRatings = ratings(45);
    const report = analyseCohort([improver, fromZero]);
    expect(report.targetBehaviourImprovementPct!).toBeCloseTo(18, 0);
    expect(report.note).toMatch(/zero baseline/);
  });

  it("reports no improvement percentage when every baseline is zero", () => {
    const fromZero = studyParticipant(1);
    fromZero.assessments.baseline!.externalRatings = ratings(0);
    fromZero.assessments.week8!.externalRatings = ratings(50);
    const report = analyseCohort([fromZero]);
    expect(report.targetBehaviourImprovementPct).toBeNull();
    expect(report.headlineClaim).toBeNull();
  });

  it("computes drill-dependency slope as decreasing (negative)", () => {
    const slope = drillDependencySlope([
      { week: 1, minutesPractised: 10, drillsStarted: 10, drillsNeedingHints: 9 },
      { week: 4, minutesPractised: 10, drillsStarted: 10, drillsNeedingHints: 3 },
    ]);
    expect(slope).toBeLessThan(0);
  });

  it("aggregates adherence across active weeks only", () => {
    const dropped = { ...studyParticipant(99), withdrewAtWeek: 2 };
    delete dropped.assessments.week8;
    delete dropped.assessments.week12; // withdrew long before post/retention
    // Week-1 practice minutes alone do NOT count as challenge adherence.
    const report = analyseCohort([dropped]);
    expect(report.challengeAdherencePct).toBe(0); // practised in-app, zero real-world challenges logged
    expect(report.participantsCompleted).toBe(0);

    // Logging an actual real-world challenge in an active week does count.
    dropped.assessments.baseline!.realWorldChallenges.push({ week: 1, challengeId: "w1", attempted: true, succeeded: true });
    const adherent = analyseCohort([dropped]);
    expect(adherent.challengeAdherencePct).toBe(0.5); // 1 of 2 active weeks
    expect(adherent.participantsCompleted).toBe(0);
  });
});


describe("analyseRCT", () => {
  function makeRCTParticipant(id: number, group: "rapport" | "active-control") {
    const p = studyParticipant(id);
    return { ...p, group, rct: { studyVersion: "rapport-rct-v2" as const, randomisedAt: NOW, allocationId: `alloc-${id}` } };
  }

  it("splits participants by group and computes per-arm outcomes", () => {
    const rapport = Array.from({ length: 35 }, (_, i) => makeRCTParticipant(i, "rapport"));
    const control = Array.from({ length: 30 }, (_, i) => makeRCTParticipant(100 + i, "active-control"));
    const records = [...rapport, ...control];

    const report = analyseRCT(records);
    expect(report.arms.rapport.n).toBe(35); // v2-only
    expect(report.arms.control.n).toBe(30);
    expect(report.primaryVerdict).not.toBe("insufficient-data");
  });

  it("produces between-arm differences with bootstrap CIs", () => {
    const rapport = Array.from({ length: 35 }, (_, i) => makeRCTParticipant(i, "rapport"));
    const control = Array.from({ length: 30 }, (_, i) => makeRCTParticipant(100 + i, "active-control"));
    const report = analyseRCT([...rapport, ...control]);
    expect(report.betweenArm.length).toBeGreaterThan(0);
    // CIs are computed at the cohort level; null when denominators are zero.
    for (const diff of report.betweenArm) {
      if (diff.absoluteDifference !== null && diff.rapportMean !== null && diff.controlMean !== null) {
        expect(diff.ciLow).toBeDefined();
        expect(diff.ciHigh).toBeDefined();
      }
    }
  });

  it("excludes legacy pilot records from the primary outcome", () => {
    const rapport = Array.from({ length: 30 }, (_, i) => makeRCTParticipant(i, "rapport"));
    const control = Array.from({ length: 30 }, (_, i) => makeRCTParticipant(100 + i, "active-control"));
    // No `rct` membership and no explicit assignment: the analysis promises to
    // exclude these, but they used to enter the bootstrap as rapport participants.
    const legacy = { ...studyParticipant(999), group: "rapport" as const };
    const report = analyseRCT([...rapport, ...control, legacy]);
    expect(report.arms.rapport.n).toBe(30);
    expect(report.analysablePrimaryN.rapport).toBe(30);
    expect(report.analysablePrimaryN.control).toBe(30);
  });

  it("reports insufficient-data when either arm has too few participants", () => {
    const records = [
      makeRCTParticipant(1, "rapport"),
      makeRCTParticipant(2, "rapport"),
      makeRCTParticipant(3, "active-control"),
    ];
    // analyseCohort requires MIN_PARTICIPANTS_FOR_CLAIM; with 3 total the RCT should refuse.
    const report = analyseRCT(records);
    expect(report.primaryVerdict).toBe("insufficient-data");
  });

  it("never reports significance when an arm has no analysable outcomes", () => {
    const rapport = Array.from({ length: 30 }, (_, i) => makeRCTParticipant(i, "rapport"));
    const report = analyseRCT(rapport);
    const primary = report.betweenArm.find((row) => row.metric === "targetBehaviourImprovementPct")!;
    expect(report.primaryVerdict).toBe("insufficient-data");
    expect(primary.significant).toBe(false);
    expect(primary.ciLow).toBeNull();
    expect(primary.ciHigh).toBeNull();
  });

  it("reports the challenge success rate row with real arm values", () => {
    const rapport = Array.from({ length: 30 }, (_, i) => makeRCTParticipant(i, "rapport"));
    const control = Array.from({ length: 30 }, (_, i) => makeRCTParticipant(100 + i, "active-control"));
    // Each synthetic participant logs one attempted challenge that failed and one
    // that succeeded, so both arms have a 0.5 real-world success rate.
    const report = analyseRCT([...rapport, ...control]);
    const row = report.betweenArm.find((diff) => diff.metric === "challengeSuccessRate");
    expect(row).toBeDefined();
    expect(row!.rapportMean).toBe(0.5);
    expect(row!.controlMean).toBe(0.5);
    expect(row!.absoluteDifference).toBe(0);
    expect(report.betweenArm.some((diff) => diff.metric === "realWorldSuccessRate")).toBe(false);
    for (const diff of report.betweenArm) {
      expect(diff.rapportMean === null || Number.isFinite(diff.rapportMean)).toBe(true);
      expect(diff.controlMean === null || Number.isFinite(diff.controlMean)).toBe(true);
      expect(diff.absoluteDifference === null || Number.isFinite(diff.absoluteDifference)).toBe(true);
    }
  });
});
