import { describe, expect, it } from "vitest";
import {
  assignArm,
  compareArms,
  evaluateArmOutcome,
  MIN_USERS_PER_ARM,
  planFocusForArm,
  type ArmMetricRow,
  type ArmOutcomeMetrics,
  type TrialArm,
} from "@/domain/recommender-trial";
import { initialSkillState } from "@/domain/mastery";
import type { DomainEvent } from "@/domain/events";
import type { UserSkillState } from "@/domain/types";

const NOW = "2026-07-01T09:00:00.000Z";
const PREFERENCE = {
  userId: "u",
  intensity: "steady",
  sessionMinutes: 10,
  contexts: ["work"],
  syncEnabled: false,
  aiMayReadReflections: false,
  allowModelTraining: false,
  retentionDays: 0,
  transcriptRetentionDays: 0,
  theme: "system",
  reducedMotion: false,
  voiceEnabled: false,
  assistLevel: "full",
  updatedAt: NOW,
} as unknown as Parameters<typeof planFocusForArm>[1]["preference"];
const DAY = 86_400_000;

function state(skillId: string, overrides: Partial<UserSkillState> = {}): UserSkillState {
  const base = initialSkillState("u", skillId, "2026-06-01T09:00:00.000Z");
  return { ...base, lastPractisedAt: "2026-06-20T09:00:00.000Z", ...overrides };
}

describe("assignArm", () => {
  it("is stable per user and spreads users across all three arms", () => {
    expect(assignArm("user-42")).toBe(assignArm("user-42"));
    const counts: Record<TrialArm, number> = { rapport: 0, "weakest-skill": 0, "spaced-simple": 0 };
    for (let i = 0; i < 300; i += 1) counts[assignArm(`user-${i}`)] += 1;
    for (const arm of Object.keys(counts) as TrialArm[]) expect(counts[arm]).toBeGreaterThan(40);
  });
});

describe("planFocusForArm", () => {
  const states = [
    state("conv.follow-up", { mastery: 0.35, attemptCount: 3, retentionEstimate: 0.5 }),
    state("asrt.disagree", { mastery: 0.7, attemptCount: 4, lastPractisedAt: "2026-05-01T09:00:00.000Z", retentionEstimate: 0.25 }),
    state("emp.validation", { mastery: 0.55, attemptCount: 2, retentionEstimate: 0.8 }),
  ];
  const input = { states, goals: [], preference: PREFERENCE, focusHistory: [], recentEvidence: [], now: NOW };

  it("weakest-skill picks the lowest-mastery due skill", () => {
    const pick = planFocusForArm("weakest-skill", input);
    expect(pick.skillId).toBe("conv.follow-up");
    expect(pick.source).toBe("weakest-due");
  });

  it("spaced-simple picks the lowest-retention attempted skill", () => {
    const pick = planFocusForArm("spaced-simple", input);
    expect(pick.skillId).toBe("asrt.disagree");
    expect(pick.source).toBe("lowest-retention");
  });

  it("rapport delegates to the adaptive engine", () => {
    const pick = planFocusForArm("rapport", input);
    // The engine may legitimately choose any skill — what matters is that it answered.
    expect(pick.source.startsWith("adaptive")).toBe(true);
    expect(pick.skillId).not.toBeNull();
  });
});

function event(dayOffset: number, kind: DomainEvent["kind"], extra: Record<string, unknown> = {}): DomainEvent {
  return {
    at: new Date(Date.parse(NOW) - (30 - dayOffset) * DAY).toISOString(),
    kind,
    ...extra,
  } as unknown as DomainEvent;
}

function scoredSim(dayOffset: number, score: number): DomainEvent {
  return event(dayOffset, "simulation-evaluated", {
    simulationId: `sim-${dayOffset}`,
    skillIds: ["conv.follow-up"],
    performance: score,
    difficulty: 3,
    reliability: 0.8,
    behaviours: [],
  });
}

function challenge(dayOffset: number, score: number): DomainEvent {
  return event(dayOffset, "challenge-attempted", {
    attemptId: `att-${dayOffset}`,
    skillId: "conv.follow-up",
    outcome: score >= 0.6 ? "yes" : "no",
    performance: score,
    difficulty: 3,
    reliability: 0.95,
  });
}

describe("evaluateArmOutcome", () => {
  it("computes improvement-per-minute, success rate and transfer from a real log", () => {
    const events: DomainEvent[] = [
      scoredSim(1, 0.45),
      challenge(6, 0.75), // success
      scoredSim(10, 0.62), // transfer evidence: above pre-challenge level
      challenge(16, 0.3), // failure
      event(20, "session-completed", { sessionId: "s1", focusSkillId: "conv.follow-up" }),
    ];
    const finalStates = [state("conv.follow-up", { mastery: 0.58 })];
    const metrics = evaluateArmOutcome("u1", events, finalStates, { now: NOW, minutesPerSession: 10 });

    expect(metrics.challengeSuccessRate).toBeCloseTo(0.5, 3);
    expect(metrics.sessionCompletionRate).toBe(1);
    expect(metrics.improvementPerMinute).not.toBeNull();
    expect(metrics.daysSinceLastActivity).toBeCloseTo(10, 0);
    expect(metrics.confidenceCalibrationBias).not.toBeNull();
  });

  it("reports nulls with notes when there is nothing to measure", () => {
    const metrics = evaluateArmOutcome("u-empty", [], [], { now: NOW });
    expect(metrics.improvementPerMinute).toBeNull();
    expect(metrics.challengeSuccessRate).toBeNull();
    expect(metrics.sampleNotes.length).toBeGreaterThan(0);
  });

  it("does not score a declined check-in as a performance observation", () => {
    const events: DomainEvent[] = [
      scoredSim(1, 0.8),
      challenge(6, 0.8),
      event(10, "challenge-attempted", {
        attemptId: "att-no",
        skillId: "conv.follow-up",
        outcome: "no",
        performance: 0.35,
        difficulty: 3,
        reliability: 0.25,
        comfort: 0.3,
      }),
      event(20, "session-completed", { sessionId: "s1", focusSkillId: "conv.follow-up" }),
    ];
    const metrics = evaluateArmOutcome("u1", events, [], { now: NOW, minutesPerSession: 10 });
    expect(metrics.improvementPerMinute).toBe(0);
    expect(metrics.transferRate).toBeNull();
  });

  it("counts only a full 'yes' as a challenge success — 'partly' is an attempt, not a completion", () => {
    const partly: DomainEvent = event(2, "challenge-attempted", {
      attemptId: "att-partly",
      skillId: "conv.follow-up",
      outcome: "partly",
      performance: 0.5,
      difficulty: 3,
      reliability: 0.95,
    });
    const yesAndPartly = evaluateArmOutcome("u1", [challenge(1, 0.8), partly], [], { now: NOW });
    expect(yesAndPartly.challengeSuccessRate).toBeCloseTo(0.5, 3);

    const declined: DomainEvent = event(3, "challenge-attempted", {
      attemptId: "att-no",
      skillId: "conv.follow-up",
      outcome: "no",
      performance: 0.2,
      difficulty: 3,
      reliability: 0.95,
    });
    const allThree = evaluateArmOutcome("u1", [challenge(1, 0.8), partly, declined], [], { now: NOW });
    expect(allThree.challengeSuccessRate).toBeCloseTo(1 / 3, 3);
  });
});

// Augmented metric row shape used only by this fixture (transferCandidates is internal).
declare module "@/domain/recommender-trial" {}

describe("compareArms verdict logic", () => {
  const mkRow = (arm: TrialArm, userId: string, ipm: number | null, overrides: Partial<ArmOutcomeMetrics> = {}): ArmMetricRow => ({
    arm,
    userId,
    metrics: {
      improvementPerMinute: ipm,
      transferRate: null,
      challengeSuccessRate: null,
      sessionCompletionRate: null,
      daysSinceLastActivity: null,
      confidenceCalibrationBias: null,
      sampleNotes: [],
      ...overrides,
    },
  });

  it("keeps the adaptive engine when it significantly beats weakest-skill", () => {
    const rows: ArmMetricRow[] = [];
    for (let i = 0; i < MIN_USERS_PER_ARM + 2; i += 1) {
      rows.push(mkRow("rapport", `r${i}`, 0.002 + i * 0.0001));
      rows.push(mkRow("weakest-skill", `w${i}`, 0.0004));
      rows.push(mkRow("spaced-simple", `s${i}`, 0.0006));
    }
    const comparison = compareArms(rows);
    expect(comparison.verdict).toBe("keep-adaptive");
  });

  it("recommends simplification when adaptive does no better than weakest-skill", () => {
    const rows: ArmMetricRow[] = [];
    for (let i = 0; i < MIN_USERS_PER_ARM + 2; i += 1) {
      rows.push(mkRow("rapport", `r${i}`, 0.0005));
      rows.push(mkRow("weakest-skill", `w${i}`, 0.0005));
      rows.push(mkRow("spaced-simple", `s${i}`, 0.0005));
    }
    const comparison = compareArms(rows);
    expect(comparison.verdict).toBe("simplify");
    expect(comparison.verdictNote).toContain("Simplify");
  });

  it("refuses to decide on thin data", () => {
    const rows: ArmMetricRow[] = [mkRow("rapport", "r1", 0.002), mkRow("weakest-skill", "w1", 0.001)];
    const comparison = compareArms(rows);
    expect(comparison.verdict).toBe("insufficient-data");
  });

  it("sign-corrects the bootstrap interval for lower-better metrics", () => {
    const rows: ArmMetricRow[] = [];
    for (let i = 0; i < MIN_USERS_PER_ARM + 2; i += 1) {
      rows.push(mkRow("rapport", `r${i}`, 0.002, { daysSinceLastActivity: 2 + i * 0.01 }));
      rows.push(mkRow("weakest-skill", `w${i}`, 0.001, { daysSinceLastActivity: 6 + i * 0.01 }));
      rows.push(mkRow("spaced-simple", `s${i}`, 0.001, { daysSinceLastActivity: 5 + i * 0.01 }));
    }
    const row = compareArms(rows).perMetric.find((m) => m.metric === "daysSinceLastActivity")!;
    expect(row.direction).toBe("lower-better");
    // Rapport has fewer days away, so the sign-corrected delta is positive and
    // the interval must bracket it on the same scale.
    expect(row.deltaRapportVsWeakest!).toBeGreaterThan(0);
    expect(row.ciLow!).toBeGreaterThan(0);
    expect(row.ciLow!).toBeLessThanOrEqual(row.deltaRapportVsWeakest!);
    expect(row.ciHigh!).toBeGreaterThanOrEqual(row.deltaRapportVsWeakest!);
    expect(row.significant).toBe(true);
  });
});
