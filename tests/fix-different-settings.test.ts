import { describe, expect, it } from "vitest";
import { logLadder, newMission } from "@/domain/real-world-mission";
import { supportFadingPlan } from "@/domain/training";
import { initialSkillState } from "@/domain/mastery";
import type { MissionRecord } from "@/domain/real-world-mission";
import type { ChallengeAttempt, UserSkillState } from "@/domain/types";

// ---------------------------------------------------------------------------
// The fading plan's transfer claim — "it works in different settings" — has to
// be built from a count of settings, not a count of attempts.
//
// A mission only records the room it came from when it came from a named
// situation. An ordinary daily mission records no room, so its room is
// unknown: three landings in unknown rooms are three landings, not three
// settings. And three landings from the SAME situation are three landings in
// ONE room, not three rooms.
//
// The claim may only appear when every landing is in a room the app can name,
// and each landing is in its own.
// ---------------------------------------------------------------------------

const NOW = "2026-07-01T09:00:00.000Z";
const SKILL_ID = "conv.follow-up";
const SKILL_NAME = "Follow-up questions";

function attempt(overrides: Partial<ChallengeAttempt> = {}): ChallengeAttempt {
  return {
    id: "att-1",
    userId: "u",
    challengeId: "ch-x",
    assignedAt: "2026-06-30T09:00:00.000Z",
    challenge: {
      id: "ch-x",
      skillId: SKILL_ID,
      behaviour: "followUpQuality",
      difficulty: 2,
      objective: "Ask one follow-up question about something they said.",
      context: "Any conversation.",
      completionCriteria: ["Used a detail they shared", "Asked before changing topic"],
      reflectionPrompt: "",
      contexts: ["social"],
    },
    source: "daily",
    ...overrides,
  };
}

const landedLadder = {
  done: true as const,
  theyResponded: "yes" as const,
  naturalness: 4 as const,
  unpromptedNextTime: "yes" as const,
};

/** A landed mission, from a named situation when one is given. */
function landedMission(id: string, situationId?: string): MissionRecord {
  const a = attempt({ id, situationId, source: situationId ? "social-gps" : "daily" });
  return logLadder(newMission(a, a.assignedAt), { ...landedLadder }, NOW);
}

function readyState(): UserSkillState {
  return {
    ...initialSkillState("u", SKILL_ID, "2026-05-01T09:00:00.000Z"),
    attemptCount: 3,
    successEvidence: 4,
    mastery: 0.75,
    masteryUncertainty: 0.15,
    lastPractisedAt: "2026-06-28T09:00:00.000Z",
  };
}

/** The number of settings the headline claims, or null when it claims none. */
function claimedSettings(headline: string): number | null {
  const match = headline.match(/(\d+)\s+different settings/i);
  return match ? Number(match[1]) : null;
}

function planFor(missions: MissionRecord[]) {
  return supportFadingPlan({
    skillId: SKILL_ID,
    skillName: SKILL_NAME,
    state: readyState(),
    missions,
  });
}

describe("fading plan: the transfer claim counts settings, not attempts", () => {
  it("does not turn three landings in unnamed rooms into three settings", () => {
    const plan = planFor(["m1", "m2", "m3"].map((id) => landedMission(id)));

    // No room is recorded for any of them, so the number of known settings is
    // zero and the headline may not claim a single one.
    expect(claimedSettings(plan.headline) ?? 0).toBe(0);
    expect(plan.headline).not.toMatch(/different settings/i);
  });

  it("does not turn three landings in one named room into three settings", () => {
    const plan = planFor(["m1", "m2", "m3"].map((id) => landedMission(id, "party")));

    // One room, three landings: the claim may not appear at all, and the
    // headline has to say what is actually true.
    expect(plan.headline).not.toMatch(/different settings/i);
    expect(claimedSettings(plan.headline) ?? 0).toBeLessThanOrEqual(1);
    expect(plan.headline).toMatch(/more than once/i);
  });

  it("does not count an unnamed room as a setting of its own", () => {
    const plan = planFor([
      landedMission("m1", "party"),
      landedMission("m2", "close-friends"),
      landedMission("m3"),
    ]);

    // Two named rooms and one unknown: the unknown landing cannot make a
    // third setting, so the claim may not appear.
    expect(plan.headline).not.toMatch(/different settings/i);
    expect(claimedSettings(plan.headline) ?? 0).toBeLessThanOrEqual(2);
  });

  it("still claims the settings when every landing is in its own named room", () => {
    const plan = planFor([
      landedMission("m1", "party"),
      landedMission("m2", "close-friends"),
      landedMission("m3", "meeting-new"),
    ]);

    expect(claimedSettings(plan.headline)).toBe(3);
    expect(plan.headline).toMatch(/3 different settings/i);
  });
});
