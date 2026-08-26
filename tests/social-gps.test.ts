import { describe, expect, it } from "vitest";
import {
  buildSocialGpsChallenge,
  getSocialGpsSituation,
  SOCIAL_GPS_SITUATIONS,
  socialGpsMetrics,
} from "@/domain/social-gps";
import type { ChallengeAttempt, Reflection, SocialGpsCheckin } from "@/domain/types";

const NOW = "2026-08-26T12:00:00.000Z";

function attempt(id: string, situationId: string): ChallengeAttempt {
  const situation = getSocialGpsSituation(situationId);
  if (!situation) throw new Error(`Missing situation ${situationId}`);
  return {
    id,
    userId: "local",
    challengeId: `gps.${situation.id}`,
    challenge: buildSocialGpsChallenge(situation),
    assignedAt: NOW,
    source: "social-gps",
    situationId,
  };
}

function reflection(attemptId: string, checkin: SocialGpsCheckin): Reflection {
  return {
    id: `reflection.${attemptId}`,
    userId: "local",
    subject: { kind: "challenge", attemptId },
    attempted: checkin.remembered === "yes" ? "yes" : checkin.remembered === "partly" ? "partly" : "no",
    difficulty: 6 - checkin.ease,
    skillIds: [],
    socialGps: checkin,
    createdAt: NOW,
  };
}

describe("Social GPS", () => {
  it("offers the five real situations and keeps one concrete mission per choice", () => {
    expect(SOCIAL_GPS_SITUATIONS.map((item) => item.label)).toEqual([
      "Group project",
      "Party",
      "Meeting someone new",
      "Disagreement with a friend",
      "Presentation",
    ]);
    const mission = buildSocialGpsChallenge(getSocialGpsSituation("meeting-new")!);
    expect(mission.objective).toContain("follow-up question");
    expect(mission.objective).toContain("own experience");
    expect(mission.completionCriteria).toHaveLength(3);
  });

  it("starts guided, then fades prompts as transfer is observed", () => {
    const first = attempt("a1", "meeting-new");
    const initial = socialGpsMetrics([first], []);
    expect(initial.mode).toBe("guided");
    expect(initial.transferRate).toBeNull();

    const checkins: SocialGpsCheckin[] = [
      { remembered: "yes", conversation: "continued", ease: 3 },
      { remembered: "yes", conversation: "continued", ease: 4 },
      { remembered: "yes", conversation: "continued", ease: 5 },
    ];
    const attempts = checkins.map((_, index) => attempt(`a${index + 1}`, "party"));
    const reflections = attempts.map((item, index) => reflection(item.id, checkins[index]!));
    const metrics = socialGpsMetrics(attempts, reflections);
    expect(metrics.transferRate).toBe(1);
    expect(metrics.mode).toBe("self-directed");
    expect(metrics.modeDetail).toMatch(/step back/i);
  });

  it("does not count a missed opportunity as a transfer failure", () => {
    const item = attempt("a1", "presentation");
    const metrics = socialGpsMetrics(
      [item],
      [reflection(item.id, { remembered: "no-opportunity", conversation: "unclear", ease: 2 })],
    );
    expect(metrics.checkedInCount).toBe(1);
    expect(metrics.transferRate).toBeNull();
  });
});

