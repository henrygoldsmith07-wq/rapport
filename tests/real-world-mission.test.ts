import { describe, expect, it } from "vitest";
import {
  FOLLOW_UP_DAYS,
  logFollowUp,
  logLadder,
  MAX_RETENTION_TEST_DAYS,
  MIN_RETENTION_TEST_DAYS,
  missionStage,
  missionText,
  missionVerdict,
  newMission,
  retentionOutcome,
  retentionWindowDays,
  RETENTION_TEST_DAYS,
} from "@/domain/real-world-mission";
import { initialSkillState, retentionHalfLifeDays } from "@/domain/mastery";
import type { ChallengeAttempt } from "@/domain/types";

const NOW = "2026-07-01T09:00:00.000Z";
const DAY = 86_400_000;

function attempt(): ChallengeAttempt {
  return {
    id: "att-1",
    userId: "u",
    challengeId: "ch-x",
    assignedAt: "2026-06-28T09:00:00.000Z",
    challenge: {
      id: "ch-x",
      skillId: "grp.include",
      behaviour: "inclusion",
      difficulty: 3,
      objective: "Bring a quieter person into the conversation.",
      context: "Any group chat.",
      completionCriteria: ["Named them", "Asked something specific"],
      reflectionPrompt: "",
      contexts: [],
    },
    reminderAt: NOW,
  };
}

const full = { done: true as const, theyResponded: "yes" as const, naturalness: 4 as const, unpromptedNextTime: "yes" as const };

describe("mission lifecycle", () => {
  it("starts at awaiting-outcome with no follow-up scheduled", () => {
    const mission = newMission(attempt(), NOW);
    expect(missionStage(mission, NOW)).toBe("awaiting-outcome");
    expect(mission.followUpDueAt).toBeNull();
    expect(missionText(mission.behaviour, "fallback")).toContain("invite someone who has spoken less");
  });

  it("schedules the follow-up when stage 1 is logged as done", () => {
    let m = newMission(attempt(), NOW);
    m = logLadder(m, { ...full }, NOW);
    expect(m.completedRealAt).toBe(NOW);
    expect(m.followUpDueAt).toBe(new Date(Date.parse(NOW) + FOLLOW_UP_DAYS * DAY).toISOString());
    // Pending until the window opens.
    expect(missionStage(m, NOW)).toBe("follow-up-pending");
    expect(missionStage(m, new Date(Date.parse(NOW) + 6 * DAY).toISOString())).toBe("follow-up-due");
    expect(missionVerdict(m).tier).toBe("full");
  });

  it("keeps an honest non-attempt alive with its own reschedule", () => {
    let m = newMission(attempt(), NOW);
    m = logLadder(m, { done: false, theyResponded: null, naturalness: null, unpromptedNextTime: null }, NOW);
    expect(m.completedRealAt).toBeNull();
    expect(m.followUpDueAt).not.toBeNull();
    expect(missionVerdict(m).tier).toBe("not-attempted");
  });

  it("walks follow-up then retention-test stages in order", () => {
    let m = newMission(attempt(), NOW);
    m = logLadder(m, { ...full }, NOW);
    const followUpDoneAt = new Date(Date.parse(NOW) + FOLLOW_UP_DAYS * DAY).toISOString();
    m = { ...m, followUpCompletedAt: followUpDoneAt };
    // Retention window opens (RETENTION_TEST_DAYS - FOLLOW_UP_DAYS) after follow-up.
    const stillPending = new Date(Date.parse(followUpDoneAt) + 2 * DAY).toISOString();
    expect(missionStage(m, stillPending)).toBe("follow-up-pending");
    const dueAt = new Date(Date.parse(followUpDoneAt) + (RETENTION_TEST_DAYS - FOLLOW_UP_DAYS) * DAY).toISOString();
    expect(missionStage(m, dueAt)).toBe("retention-test-due");
    m = { ...m, retentionCheckedAt: dueAt };
    expect(missionStage(m, dueAt)).toBe("complete");
  });

  it("ranks partial below full and attempted-only above not-attempted for retention", () => {
    let m = newMission(attempt(), NOW);
    m = logLadder(m, { ...full }, NOW);
    const original = missionVerdict(m);

    const fadedTier = missionVerdict({ ...m, ladder: { done: true, theyResponded: "no", naturalness: 2, unpromptedNextTime: "no" } });
    expect(retentionOutcome(fadedTier.tier, original.tier)).toBe("faded");

    const improved = logLadder(m, { ...full, naturalness: 5 }, NOW);
    void improved;
    expect(retentionOutcome("partial", "attempted-only")).toBe("improved");
    expect(retentionOutcome("full", "full")).toBe("held");
  });

  it("falls back to the challenge objective for behaviours without a template", () => {
    expect(missionText("clarity", "fallback")).toContain("land your point");
  });

  it("scores partial ladders honestly", () => {
    let m = newMission(attempt(), NOW);
    m = logLadder(m, { done: true, theyResponded: "yes", naturalness: 2, unpromptedNextTime: "not-yet" }, NOW);
    const verdict = missionVerdict(m);
    expect(verdict.tier).toBe("partial");
    expect(verdict.note).toContain("forced");
  });
});

describe("calibrating the retention window to the behaviour", () => {
  function followedUpOn(at: string, halfLifeDays?: number) {
    let m = newMission(attempt(), NOW);
    m = logLadder(m, { ...full }, NOW);
    return logFollowUp(m, "natural", at, halfLifeDays);
  }

  it("waits longer for a behaviour that lasts longer", () => {
    // Half a half-life each: a fragile behaviour is asked sooner, a durable one
    // later. Asking both on the same fixed day made one answer meaningless.
    expect(retentionWindowDays(8)).toBeLessThan(retentionWindowDays(90));
  });

  it("clamps the window so the question stays meaningful", () => {
    expect(retentionWindowDays(1)).toBe(MIN_RETENTION_TEST_DAYS);
    expect(retentionWindowDays(10_000)).toBe(MAX_RETENTION_TEST_DAYS);
  });

  it("falls back to the fixed window when the half-life is unknown or nonsensical", () => {
    expect(retentionWindowDays(Number.NaN)).toBe(RETENTION_TEST_DAYS);
    expect(retentionWindowDays(0)).toBe(RETENTION_TEST_DAYS);
    expect(retentionWindowDays(-5)).toBe(RETENTION_TEST_DAYS);
  });

  it("stamps the calibrated window onto the mission when logging the follow-up", () => {
    const fragile = followedUpOn(NOW, 14);
    const durable = followedUpOn(NOW, 120);
    expect(fragile.retentionDueAt).not.toBeNull();
    expect(Date.parse(durable.retentionDueAt!)).toBeGreaterThan(Date.parse(fragile.retentionDueAt!));
    // Each mission becomes due on its own schedule, not a shared fixed day.
    expect(missionStage(fragile, fragile.retentionDueAt!)).toBe("retention-test-due");
    expect(missionStage(durable, fragile.retentionDueAt!)).toBe("follow-up-pending");
    expect(missionStage(durable, durable.retentionDueAt!)).toBe("retention-test-due");
  });

  it("keeps the original schedule when no half-life is supplied", () => {
    // Older records were written before this existed, and the store may still be
    // asked about a mission whose skill state is unavailable. They must not be
    // silently rescheduled: the retention test falls RETENTION_TEST_DAYS -
    // FOLLOW_UP_DAYS after the follow-up, because the follow-up already consumed
    // the first stretch of the window.
    const m = followedUpOn(NOW);
    expect(m.retentionDueAt).not.toBeNull();
    const legacy = { ...m, retentionDueAt: undefined };
    const before = new Date(Date.parse(NOW) + (RETENTION_TEST_DAYS - FOLLOW_UP_DAYS - 1) * DAY).toISOString();
    const due = new Date(Date.parse(NOW) + (RETENTION_TEST_DAYS - FOLLOW_UP_DAYS) * DAY).toISOString();
    expect(missionStage(legacy, before)).toBe("follow-up-pending");
    expect(missionStage(legacy, due)).toBe("retention-test-due");
    // The stamped fallback agrees with the legacy computation.
    expect(missionStage(m, due)).toBe("retention-test-due");
  });

  it("agrees with the behaviour's own retention model", () => {
    // The point of calibrating is that the ask lands where retention has
    // actually decayed. At half a half-life it should be well below 1 — that is
    // the difference between a test that can fail and one that cannot.
    const state = { ...initialSkillState("u", "grp.include", NOW), mastery: 0.3, successEvidence: 1 };
    const halfLife = retentionHalfLifeDays(state);
    const window = retentionWindowDays(halfLife);
    expect(Math.pow(0.5, window / halfLife)).toBeLessThan(0.8);
  });
});
