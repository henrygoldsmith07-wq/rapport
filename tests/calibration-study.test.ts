import { describe, expect, it } from "vitest";
import {
  buildCalibrationPairs,
  learnRetentionHalflives,
  masteryCalibrationReport,
  type PredictionPair,
} from "@/domain/calibration-study";
import { decay, initialSkillState } from "@/domain/mastery";
import { recomputeStates } from "@/domain/events";
import type { DomainEvent } from "@/domain/events";

const DAY = 86_400_000;
const T0 = "2026-05-01T09:00:00.000Z";
const at = (dayOffset: number) => new Date(Date.parse(T0) + dayOffset * DAY).toISOString();

function simEvent(dayOffset: number, score: number, opts: { reliability?: number; difficulty?: number; skillIds?: string[] } = {}): DomainEvent {
  return {
    kind: "simulation-evaluated",
    at: at(dayOffset),
    simulationId: `sim-${dayOffset}-${score}`,
    skillIds: opts.skillIds ?? ["conv.follow-up"],
    performance: score,
    difficulty: opts.difficulty ?? 3,
    reliability: opts.reliability ?? 0.8,
    behaviours: [],
  };
}

function challengeEvent(dayOffset: number, score: number, skillId = "conv.follow-up"): DomainEvent {
  return {
    kind: "challenge-attempted",
    at: at(dayOffset),
    attemptId: `att-${dayOffset}-${score}`,
    skillId,
    outcome: score >= 0.6 ? "yes" : "partly",
    difficulty: 3,
    performance: score,
    reliability: 0.95,
  };
}

describe("buildCalibrationPairs", () => {
  it("pairs a prior estimate with the observed outcome", () => {
    const events = [simEvent(0, 0.85), simEvent(5, 0.8), challengeEvent(35, 0.45)];
    const pairs = buildCalibrationPairs(events);
    expect(pairs.length).toBe(3);
    const last = pairs[pairs.length - 1]!;
    expect(last.source).toBe("challenge");
    expect(last.actual).toBe(0);
    expect(last.elapsedDays).toBeCloseTo(30, 0);
    expect(last.practiceCountAtPrediction).toBe(2);
    expect(last.predictedRetainedMastery).toBeGreaterThan(0);
    expect(last.realisedPerformance).toBeLessThan(0.5);
  });

  it("skips comfort-only and zero-reliability rows entirely", () => {
    const events: DomainEvent[] = [
      simEvent(0, 0.8),
      { kind: "challenge-skipped", at: at(3), attemptId: "s1", skillId: "conv.follow-up" },
      simEvent(6, 0.7, { reliability: 0 }),
    ];
    expect(buildCalibrationPairs(events)).toHaveLength(1);
  });

  it("skips a declined check-in (comfort-only) instead of scoring it as a failed attempt", () => {
    const declined: DomainEvent = {
      kind: "challenge-attempted",
      at: at(5),
      attemptId: "att-no",
      skillId: "conv.follow-up",
      outcome: "no",
      difficulty: 3,
      performance: 0.35,
      reliability: 0.25,
      comfort: 0.3,
    };
    const events: DomainEvent[] = [simEvent(0, 0.85), declined, simEvent(10, 0.8)];
    const pairs = buildCalibrationPairs(events);
    expect(pairs.map((p) => p.source)).toEqual(["simulation", "simulation"]);
    // The calibration walk must match recomputeStates: the non-attempt leaves mastery untouched.
    const projected = recomputeStates("calibration", events.slice(0, 2), at(10)).find((s) => s.skillId === "conv.follow-up")!;
    const last = pairs[pairs.length - 1]!;
    expect(last.predictedRetainedMastery).toBeCloseTo(Number(decay(projected, at(10)).mastery.toFixed(4)), 3);
  });
});

describe("masteryCalibrationReport", () => {
  it("separates a well-calibrated history from an overconfident one", () => {
    const strongEvents = [
      simEvent(0, 0.9),
      challengeEvent(4, 0.9),
      simEvent(8, 0.85),
      challengeEvent(12, 0.55),
      simEvent(16, 0.9),
      challengeEvent(20, 0.75),
      simEvent(24, 0.85),
      challengeEvent(28, 0.65),
      simEvent(32, 0.9),
      challengeEvent(36, 0.85),
    ];
    const inflatedEvents = [
      simEvent(0, 0.95),
      simEvent(1, 0.95),
      simEvent(2, 0.95),
      challengeEvent(10, 0.05),
      challengeEvent(20, 0.05),
      challengeEvent(30, 0.05),
    ];
    const strong = masteryCalibrationReport(strongEvents);
    const inflated = masteryCalibrationReport(inflatedEvents);
    const strongSlice = strong.bySource.find((g) => g.key === "challenge")!;
    const slice = inflated.bySource.find((g) => g.key === "challenge")!;
    expect(slice.n).toBeGreaterThanOrEqual(2);
    // Discrimination lives in direction and structure, not raw Brier: the
    // inflated history predicts success then catastrophically misses.
    expect(slice.bias).toBeGreaterThan(0.15);
    expect(slice.expectedCalibrationError!).toBeGreaterThan(0.2);
    expect(slice.bias).toBeGreaterThan(strongSlice.bias! + 0.3);
  });

  it("slices by source, practice count and elapsed gap", () => {
    const exercisePlaceholder = (): DomainEvent => ({
      kind: "exercise-completed",
      at: at(10),
      exerciseId: "ex-1",
      skillId: "conv.follow-up",
      performance: 0.72,
      difficulty: 3,
    });
    const events = [simEvent(0, 0.8), challengeEvent(5, 0.7), exercisePlaceholder(), simEvent(20, 0.75), challengeEvent(100, 0.6)];
    const report = masteryCalibrationReport(events);
    expect(report.bySource.map((g) => g.key).sort()).toEqual(["challenge", "exercise", "simulation"]);
    expect(report.byPracticeCount.length).toBe(4);
    const firstAttempt = report.byPracticeCount.find((b) => b.label === "first attempt")!;
    expect(firstAttempt.stat.n).toBeGreaterThan(0);
    const oldGap = report.byElapsedGap.find((b) => b.label === "≥90d")!;
    expect(oldGap.stat.n).toBe(0);
  });
});

describe("learnRetentionHalflives", () => {
  function mkPair(skillId: string, gapDays: number, trueHalfLife: number): PredictionPair {
    const r = Math.exp((-Math.LN2 * gapDays) / trueHalfLife);
    return {
      skillId,
      source: "challenge",
      predicted: 0.7,
      actual: r >= 0.6 ? 1 : 0,
      absoluteError: 0,
      brier: 0,
      predictedRetainedMastery: r,
      realisedPerformance: Number(r.toFixed(4)),
      elapsedDays: gapDays,
      practiceCountAtPrediction: 3,
    };
  }

  it("recovers distinct half-lives per skill from clean decay series", () => {
    const pairs = [
      ...[10, 20, 40, 80].map((gap) => mkPair("conv.active-listening", gap, 21)),
      ...[5, 10, 20, 30].map((gap) => mkPair("asrt.disagree", gap, 9)),
      ...[10].map((gap) => mkPair("grp.joining", gap, 21)),
    ];

    const learned = learnRetentionHalflives(pairs);
    // Shrinkage toward the pooled fit compresses both estimates, but the
    // ordering — fast-decaying skill well below slow one — must survive.
    const slowFit = learned.halfLives["conv.active-listening"]!;
    const fastFit = learned.halfLives["asrt.disagree"]!;
    expect(slowFit).toBeGreaterThan(15);
    expect(fastFit).toBeLessThan(18);
    expect(fastFit).toBeLessThan(slowFit);
    expect(learned.sampleCounts["conv.active-listening"]).toBe(4);
    expect(learned.omitted).toContain("grp.joining");
    expect(learned.pooledHalfLife).not.toBeNull();
  });

  it("refuses to invent half-lives without a negative slope", () => {
    const improving: PredictionPair[] = [10, 30, 60, 90].map((elapsedDays, i) => ({
      skillId: "x",
      source: "challenge" as const,
      predicted: 0.6,
      actual: 1,
      absoluteError: 0,
      brier: 0,
      predictedRetainedMastery: 0.6 + i * 0.1,
      realisedPerformance: 1,
      elapsedDays,
      practiceCountAtPrediction: 2 + i,
    }));
    const learned = learnRetentionHalflives(improving);
    expect(Object.keys(learned.halfLives)).toHaveLength(0);
    expect(learned.omitted).toContain("x");
  });
});

describe("learned half-lives change projections", () => {
  it("decay honours a learned curve over the assumed one", () => {
    const base = initialSkillState("u", "conv.follow-up", at(0));
    const practised = { ...base, lastPractisedAt: at(0), mastery: 0.7, successEvidence: 2 };
    const now = at(30);

    const assumed = decay(practised, now);
    const learnedSlow = decay(practised, now, { "conv.follow-up": 120 });

    expect(learnedSlow.retentionEstimate).toBeGreaterThan(assumed.retentionEstimate);
    expect(learnedSlow.retentionEstimate).toBeCloseTo(Math.pow(0.5, 30 / 120), 3);
  });

  it("recomputeStates threads learned half-lives into the projection", () => {
    const events = [simEvent(0, 0.9)];
    const defaultStates = recomputeStates("u", events, at(30));
    const slowStates = recomputeStates("u", events, at(30), { halfLives: { "conv.follow-up": 180 } });
    const before = defaultStates.find((s) => s.skillId === "conv.follow-up")!;
    const after = slowStates.find((s) => s.skillId === "conv.follow-up")!;
    // Retention resets at each observation; the learned curve changes FUTURE decay.
    const agedDefault = decay(before, at(90));
    const agedLearned = decay(after, at(90), { "conv.follow-up": 180 });
    expect(agedLearned.retentionEstimate).toBeGreaterThan(agedDefault.retentionEstimate);
  });
});


