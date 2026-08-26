import { describe, expect, it } from "vitest";
import { planFocusForArm, type TrialArm } from "@/domain/recommender-trial";
import type { RecommendationInput } from "@/domain/recommender";
import type { UserSkillState } from "@/domain/types";
import { initialSkillState } from "@/domain/mastery";

const NOW = "2026-07-01T09:00:00.000Z";

const PREFERENCE = {
  userId: "u", intensity: "steady", sessionMinutes: 10, contexts: ["work"],
  syncEnabled: false, aiMayReadReflections: false, allowModelTraining: false,
  retentionDays: 0, transcriptRetentionDays: 0, theme: "system",
  reducedMotion: false, voiceEnabled: false, assistLevel: "full" as const,
  updatedAt: NOW,
} as unknown as Record<string, unknown>;

function mkState(skillId: string, mastery: number, retention: number): UserSkillState {
  const base = initialSkillState("u", skillId, "2026-06-01T09:00:00.000Z");
  return {
    ...base,
    mastery,
    attemptCount: 3,
    successEvidence: 2,
    lastPractisedAt: new Date(Date.parse(NOW) - 7 * DAY).toISOString(),
    retentionEstimate: retention,
  };
}

const DAY = 86_400_000;

function input(states: UserSkillState[]): Parameters<typeof planFocusForArm>[1] {
  return {
    states,
    goals: [],
    preference: PREFERENCE,
    focusHistory: [],
    recentEvidence: [],
    now: NOW,
  };
}

describe("control contamination prevention", () => {
  const states = [
    mkState("conv.follow-up", 0.35, 0.5),
    mkState("asrt.disagree", 0.7, 0.15),
  ];

  it.each(["weakest-skill", "spaced-simple"] as const)("control arm %s never falls back to adaptive selection", (arm) => {
    const pick = planFocusForArm(arm as TrialArm, input(states));
    expect(pick.source).not.toContain("adaptive");
    expect(pick.source).not.toContain("fallback-adaptive");
  });

  it("weakest-skill and spaced-simple produce different picks when evidence diverges", () => {
    const weakest = planFocusForArm("weakest-skill", input(states)).skillId;
    const spaced = planFocusForArm("spaced-simple", input(states)).skillId;
    expect(weakest).not.toBe(spaced);
  });
});
