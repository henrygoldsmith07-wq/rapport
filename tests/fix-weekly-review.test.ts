import { describe, expect, it } from "vitest";
import { buildWeeklyReview } from "@/domain/weekly-review";
import type { DomainEvent } from "@/domain/events";
import type { ChallengeAttempt, ChallengeOutcome, Preference } from "@/domain/types";
import { DEFAULT_PREFERENCE } from "@/data/repository";

// The weekly review's strongest evidence is the one sentence in the app that
// claims the user got better outside it. It has to survive the same bar as
// every other landing count: attemptLanded in domain/real-world-mission.ts.

const NOW = "2026-03-09T09:00:00.000Z";
/** A Monday. */
const WEEK_START = "2026-03-02";
const preference: Preference = { ...DEFAULT_PREFERENCE, userId: "u", updatedAt: NOW };

function attempt(input: {
  id: string;
  outcome: ChallengeOutcome;
  difficulty: number;
  assignedAt: string;
  completedAt?: string;
}): ChallengeAttempt {
  return {
    id: input.id,
    userId: "u",
    challengeId: `ch.${input.id}`,
    challenge: {
      id: `ch.${input.id}`,
      skillId: "conv.follow-up",
      difficulty: 3,
      objective: "Ask one follow-up question about something they said.",
      context: "Any conversation.",
      completionCriteria: ["Asked one follow-up"],
      reflectionPrompt: "How did it go?",
      contexts: ["work"],
    },
    assignedAt: input.assignedAt,
    ...(input.completedAt ? { completedAt: input.completedAt } : {}),
    outcome: input.outcome,
    perceivedDifficulty: input.difficulty,
  };
}

function review(events: DomainEvent[], attempts: ChallengeAttempt[], weekStart = WEEK_START) {
  return buildWeeklyReview({
    userId: "u",
    events,
    attempts,
    weekStart,
    recommendation: { goals: [], preference, focusHistory: [], recentEvidence: [] },
    now: NOW,
  });
}

/** One in-app practice conversation: enough to move the mastery estimate. */
const practiceConversation: DomainEvent = {
  kind: "simulation-evaluated",
  at: "2026-03-03T10:00:00.000Z",
  simulationId: "s1",
  skillIds: ["conv.follow-up"],
  performance: 0.9,
  difficulty: 3,
  reliability: 0.9,
  behaviours: [],
};

describe("weekly review: real-world evidence", () => {
  it("does not claim a real conversation when the situation never came up", () => {
    // "No opportunity" is an answer about the world, not about the person: the
    // moment never arose, so nothing happened in a real conversation. The
    // store still stamps completedAt on it, which is exactly how it used to be
    // counted as a real-world success.
    const noOpportunity = attempt({
      id: "a1",
      outcome: "no-opportunity",
      difficulty: 3,
      assignedAt: "2026-03-02T09:00:00.000Z",
      completedAt: "2026-03-03T18:00:00.000Z",
    });

    const result = review([practiceConversation], [noOpportunity]);

    expect(result.strongestEvidence?.statement ?? "").not.toContain("real conversations");
    expect(result.strongestEvidence?.evidence.filter((item) => item.includes("real-world attempt")).length).toBe(0);
  });

  it("still says so when a real attempt landed but the mastery estimate did not move", () => {
    // A weak reflection gives the mastery model almost nothing to work with, so
    // the in-app estimate moves by less than the review's own 0.02 gate. The
    // real-world landing is still the strongest thing that happened.
    const weakReflection: DomainEvent = {
      kind: "challenge-attempted",
      at: "2026-03-04T18:00:00.000Z",
      attemptId: "a1",
      skillId: "conv.follow-up",
      outcome: "yes",
      difficulty: 3,
      performance: 0.55,
      reliability: 0.3,
    };
    const landing = attempt({
      id: "a1",
      outcome: "yes",
      difficulty: 2,
      assignedAt: "2026-03-02T09:00:00.000Z",
      completedAt: "2026-03-04T18:00:00.000Z",
    });

    const result = review([weakReflection], [landing]);

    expect(result.strongestEvidence).not.toBeNull();
    expect(result.strongestEvidence?.statement ?? "").toContain("real conversations");
  });

  it("says nothing happened when nothing happened", () => {
    const result = review([], []);
    expect(result.strongestEvidence).toBeNull();
  });
});

describe("weekly review: difficulty progression is scoped to the week", () => {
  const january = [
    attempt({ id: "j1", outcome: "yes", difficulty: 5, assignedAt: "2026-01-05T09:00:00.000Z", completedAt: "2026-01-05T18:00:00.000Z" }),
    attempt({ id: "j2", outcome: "yes", difficulty: 5, assignedAt: "2026-01-06T09:00:00.000Z", completedAt: "2026-01-06T18:00:00.000Z" }),
    attempt({ id: "j3", outcome: "yes", difficulty: 1, assignedAt: "2026-01-12T09:00:00.000Z", completedAt: "2026-01-12T18:00:00.000Z" }),
    attempt({ id: "j4", outcome: "yes", difficulty: 1, assignedAt: "2026-01-13T09:00:00.000Z", completedAt: "2026-01-13T18:00:00.000Z" }),
  ];

  it("does not report difficulty progression built from earlier weeks", () => {
    // A week with zero attempts in it cannot have a difficulty progression.
    const result = review([], january, "2026-02-02");
    expect(result.difficultyProgression).toEqual([]);
  });

  it("still reports the progression when the attempts are in the week", () => {
    const thisWeek = january.map((item, index) => ({
      ...item,
      id: `w${index + 1}`,
      assignedAt: `2026-03-0${index + 1}T09:00:00.000Z`,
      completedAt: `2026-03-0${index + 1}T18:00:00.000Z`,
    }));
    const result = review([], thisWeek);
    expect(result.difficultyProgression).toEqual([
      { skillId: "conv.follow-up", from: 5, to: 1 },
    ]);
  });
});
