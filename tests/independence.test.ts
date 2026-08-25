import { describe, expect, it } from "vitest";
import { assessIndependence } from "@/domain/independence";
import { initialSkillState } from "@/domain/mastery";
import type { UserSkillState } from "@/domain/types";

const NOW = "2026-08-20T09:00:00.000Z";
const DAY = 86_400_000;

function state(skillId: string, overrides: Partial<UserSkillState> = {}): UserSkillState {
  const base = initialSkillState("u", skillId, "2026-06-01T09:00:00.000Z");
  return {
    ...base,
    attemptCount: 3,
    successEvidence: 4,
    mastery: 0.75,
    masteryUncertainty: 0.15,
    lastPractisedAt: new Date(Date.parse(NOW) - 3 * DAY).toISOString(),
    ...overrides,
  };
}

const READY_A = () => state("conv.follow-up");
const READY_B = () => state("conv.active-listening", { lastPractisedAt: new Date(Date.parse(NOW) - 60 * DAY).toISOString() });

describe("assessIndependence", () => {
  it("starts untrained users at stage 1 with a daily-ish cadence", () => {
    const result = assessIndependence({ states: [], validatedTransfers: 0, unpromptedMissions: 0, now: NOW });
    expect(result.stage).toBe(1);
    expect(result.sessionsPerWeek).toBe(5);
    expect(result.criteria.length).toBeGreaterThan(0);
  });

  it("moves to Practising once repetitions exist but nothing is ready", () => {
    const states = [state("conv.follow-up", { mastery: 0.45, successEvidence: 1 })];
    const result = assessIndependence({ states, validatedTransfers: 0, unpromptedMissions: 2, now: NOW });
    expect(result.stage).toBe(2);
    expect(result.sessionsPerWeek).toBe(4);
  });

  it("reaches Applying when missions land but not every trained skill is ready", () => {
    const states = [READY_A(), state("asrt.disagree", { mastery: 0.5, attemptCount: 2, successEvidence: 1 })];
    const result = assessIndependence({ states, validatedTransfers: 1, unpromptedMissions: 0, now: NOW });
    expect(result.stage).toBe(3);
    expect(result.sessionsPerWeek).toBe(2);
  });

  it("reaches Maintenance when all trained skills are ready and transfers validated", () => {
    const states = [READY_A(), READY_B()];
    const result = assessIndependence({ states, validatedTransfers: 1, unpromptedMissions: 1, now: NOW });
    // B's 60-day gap makes it durable-ready too, so allTrainedReady holds.
    expect(result.stage).toBe(4);
    expect(result.nextCheckInDays).toBe(14);
    expect(result.sessionsPerWeek).toBeNull();
  });

  it("graduates at stage 5 when ready skills survive the durability gap", () => {
    const states = [
      state("conv.follow-up", { lastPractisedAt: new Date(Date.parse(NOW) - 60 * DAY).toISOString() }),
      state("conv.active-listening", { lastPractisedAt: new Date(Date.parse(NOW) - 65 * DAY).toISOString() }),
      state("emp.validation", { lastPractisedAt: new Date(Date.parse(NOW) - 70 * DAY).toISOString() }),
    ];
    // All three trained and ready; all three have gone 56+ days without app practice.
    const result = assessIndependence({ states, validatedTransfers: 2, unpromptedMissions: 1, now: NOW });
    if (result.stage !== 5) console.log("criteria:", result.criteria, "ready:", result.readySkills, "trained:", result.trainedCount);
    expect(result.stage).toBe(5);
    expect(result.nextCheckInDays).toBe(28);
    expect(result.criteria.join(" ")).toContain("without app practice");
  });
});
