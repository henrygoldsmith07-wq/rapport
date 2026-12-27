import { describe, expect, it } from "vitest";
import { transferEvidence } from "@/domain/transfer-evidence";
import type {
  BehaviourKey,
  Challenge,
  ChallengeAttempt,
  Id,
  Reflection,
  Simulation,
  SimulationEvaluation,
  SimulationScenario,
} from "@/domain/types";

// ---------------------------------------------------------------------------
// The specificity question, at the boundary where it actually reaches a user.
//
// `trainedVersusUntrained` has been unit-tested for a while, but nothing called
// it, so nothing asserted that its verdict survived the trip through
// transferEvidence into the Progress card. That trip is the whole point: a gain
// where every behaviour moved together is the one number in this product that
// can flatter the app without being true, and it used to be reported as a plain
// success.
// ---------------------------------------------------------------------------

const NOW = "2026-08-20T10:00:00.000Z";

const SCENARIO_A: SimulationScenario = {
  id: "sc.a",
  title: "Office chat",
  context: "A colleague.",
  skillIds: ["conv.follow-up"],
  objective: "Keep it going.",
  difficulty: 3,
  characters: [],
  branches: [],
  evaluationCriteria: ["followUpQuality"],
};

const SCENARIO_B: SimulationScenario = { ...SCENARIO_A, id: "sc.b", title: "Coffee queue" };
// A third scenario the loop has never seen, so a later conversation on it tests
// persistence rather than memory of the earlier ones.
const SCENARIO_C: SimulationScenario = { ...SCENARIO_A, id: "sc.c", title: "Standup" };

function multiEvaluation(
  id: Id,
  simulationId: Id,
  createdAt: string,
  scores: Partial<Record<BehaviourKey, number>>,
): SimulationEvaluation {
  return {
    id,
    simulationId,
    userId: "u",
    scores: Object.entries(scores).map(([key, value]) => ({
      key: key as BehaviourKey,
      score: value ?? 0.5,
      evidence: `${key} evidence`,
      reliable: true,
    })),
    whatWorked: [],
    highestImpactImprovement: {
      behaviour: "followUpQuality",
      observation: "o",
      principle: "p",
      exampleAlternative: "e",
    },
    nextExercise: {
      id: `ex.${id}`,
      skillId: "conv.follow-up",
      kind: "rewrite",
      prompt: "Write a follow-up.",
      criteria: ["Use a detail"],
      difficulty: 3,
    },
    source: "deterministic",
    createdAt,
  };
}

function simulation(id: Id, scenarioId: Id): Simulation {
  return {
    id,
    userId: "u",
    scenarioId,
    scenario:
      scenarioId === "sc.a"
        ? SCENARIO_A
        : scenarioId === "sc.b"
          ? SCENARIO_B
          : SCENARIO_C,
    mode: "text",
    startedAt: NOW,
    deliveredDifficulty: 3,
    assistLevel: "none",
    turns: [],
  };
}

function attempt(): ChallengeAttempt {
  const challenge: Challenge = {
    id: "ch.one-follow-up",
    skillId: "conv.follow-up",
    behaviour: "followUpQuality",
    difficulty: 2,
    objective: "Ask one genuine follow-up question about a detail they mentioned.",
    context: "Any conversation.",
    completionCriteria: ["The question referred to something they actually said"],
    reflectionPrompt: "What detail did you pick?",
    contexts: ["social"],
  };
  return {
    id: "attempt-1",
    userId: "u",
    challengeId: challenge.id,
    challenge,
    assignedAt: "2026-08-10T09:00:00.000Z",
    completedAt: "2026-08-11T18:00:00.000Z",
    outcome: "yes",
  };
}

function reflection(attemptId: Id, createdAt = "2026-08-11T19:00:00.000Z"): Reflection {
  return {
    id: `refl-${attemptId}`,
    userId: "u",
    subject: { kind: "challenge", attemptId },
    attempted: "yes",
    difficulty: 3,
    wentWell: "Asked a follow-up and they kept talking.",
    wouldChange: "",
    skillIds: ["conv.follow-up"],
    createdAt,
  };
}

// A closed transfer loop: baseline evaluation before the attempt, unseen-scenario
// evaluation after it, and a reflection on the attempt itself.
function closedLoop(scores: {
  trainedBefore: number;
  trainedAfter: number;
  listeningBefore: number;
  listeningAfter: number;
}) {
  return {
    trainedSkillIds: ["conv.follow-up"] as Id[],
    simulations: [simulation("sim-a", "sc.a"), simulation("sim-b", "sc.b")],
    attempts: [attempt()],
    reflections: [reflection("attempt-1")],
    evaluations: [
      multiEvaluation("e1", "sim-a", "2026-08-01T10:00:00.000Z", {
        followUpQuality: scores.trainedBefore,
        listening: scores.listeningBefore,
      }),
      multiEvaluation("e2", "sim-b", "2026-08-15T10:00:00.000Z", {
        followUpQuality: scores.trainedAfter,
        listening: scores.listeningAfter,
      }),
    ],
  };
}

describe("transfer evidence reports specificity, not just movement", () => {
  it("credits a gain only when the trained behaviour moved more than the others", () => {
    const result = transferEvidence(
      closedLoop({
        trainedBefore: 0.4,
        trainedAfter: 0.7,
        listeningBefore: 0.5,
        listeningAfter: 0.5,
      }),
    );

    expect(result.closedLoops).toBe(1);
    expect(result.specific).toBe(true);
    // The positive clause is what tells the user the change tracks what they
    // practised rather than general ease with being observed.
    expect(result.note).toContain("moved more than ones the loop never aimed at");
  });

  it("flags a gain where everything moved together as possibly just simulator ease", () => {
    const result = transferEvidence(
      closedLoop({
        trainedBefore: 0.4,
        trainedAfter: 0.7,
        listeningBefore: 0.45,
        listeningAfter: 0.75,
      }),
    );

    expect(result.closedLoops).toBe(1);
    expect(result.meanGain).not.toBeNull();
    expect(result.specific).toBe(false);
    expect(result.note).toContain("never aimed at moved by a similar amount");
    expect(result.note).toContain("growing comfort with practice");
  });

  it("claims nothing about specificity when there is no paired data to judge", () => {
    const result = transferEvidence({
      trainedSkillIds: ["conv.follow-up"],
      simulations: [],
      attempts: [],
      reflections: [],
      evaluations: [],
    });

    expect(result.specific).toBeNull();
    expect(result.closedLoops).toBe(0);
    // A null verdict must not smuggle in either clause.
    expect(result.note).not.toContain("never aimed at");
    expect(result.note).not.toContain("growing comfort");
  });

  it("keeps the specificity caveat off a gain that was never meaningful to begin with", () => {
    // Movement below the noise floor is already described as "little movement";
    // piling the specificity caveat on top would bury the clearer message.
    const result = transferEvidence(
      closedLoop({
        trainedBefore: 0.4,
        trainedAfter: 0.42,
        listeningBefore: 0.41,
        listeningAfter: 0.43,
      }),
    );

    expect(result.note).toContain("little movement");
    expect(result.note).not.toContain("growing comfort");
  });
});

// ---------------------------------------------------------------------------
// Persistence: the second question the loop asks, after "did it move?".
//
// A gain measured once, in one later conversation, is session warmth as likely
// as learning. `delayedTransferCheck` answers this by looking for a still later
// conversation on a scenario that is unseen a third time, at least
// DELAYED_CHECK_DAYS after the first. It was unit-tested and never called.
// ---------------------------------------------------------------------------

describe("transfer evidence reports whether a gain persisted", () => {
  it("says nothing about persistence when no later conversation exists yet", () => {
    // The question must be left open, not answered optimistically. Most users
    // will be here, which is why null has to be honest rather than a "yes".
    const result = transferEvidence(
      closedLoop({
        trainedBefore: 0.4,
        trainedAfter: 0.7,
        listeningBefore: 0.5,
        listeningAfter: 0.5,
      }),
    );

    expect(result.persisted).toBeNull();
    expect(result.note).not.toContain("did not hold");
  });

  it("reports a gain that regressed to baseline as not having held", () => {
    // The same loop, plus a third conversation well past the 14-day delay on a
    // scenario neither earlier one used, where the behaviour is back at its
    // baseline. The note must say the gain did not survive time passing, and it
    // must say so even though a loop did close.
    const input = closedLoop({
      trainedBefore: 0.4,
      trainedAfter: 0.7,
      listeningBefore: 0.5,
      listeningAfter: 0.5,
    });
    input.simulations.push(simulation("sim-c", "sc.c"));
    input.evaluations.push(
      multiEvaluation("e3", "sim-c", "2026-09-20T10:00:00.000Z", {
        followUpQuality: 0.41,
        listening: 0.5,
      }),
    );

    const result = transferEvidence(input);
    expect(result.closedLoops).toBe(1);
    expect(result.persisted).toBe(false);
    expect(result.note).toContain("did not hold once time passed");
  });

  it("does not let a declined check-in produce a persistence verdict or a specificity gain", () => {
    const input = closedLoop({
      trainedBefore: 0.4,
      trainedAfter: 0.7,
      listeningBefore: 0.5,
      listeningAfter: 0.5,
    });
    // The user answered "No" — the moment never came; the store leaves completedAt unset.
    input.attempts = [{ ...attempt(), completedAt: undefined, skippedAt: "2026-08-11T18:00:00.000Z", outcome: "no" }];
    input.reflections = [{ ...reflection("attempt-1"), attempted: "no" }];
    input.simulations.push(simulation("sim-c", "sc.c"));
    input.evaluations.push(
      multiEvaluation("e3", "sim-c", "2026-09-20T10:00:00.000Z", {
        followUpQuality: 0.41,
        listening: 0.5,
      }),
    );

    const result = transferEvidence(input);
    expect(result.closedLoops).toBe(0);
    expect(result.persisted).toBeNull();
    expect(result.specific).toBeNull();
    expect(result.note).not.toContain("did not hold");
  });
});
