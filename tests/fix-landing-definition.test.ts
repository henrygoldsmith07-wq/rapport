import { describe, expect, it } from "vitest";
import { assessIndependence, DURABILITY_GAP_DAYS } from "@/domain/independence";
import { initialSkillState } from "@/domain/mastery";
import {
  logLadder,
  missionEvidenceTier,
  newMission,
  realWorldLandingCount,
  type MissionLadder,
  type MissionRecord,
} from "@/domain/real-world-mission";
import { transferEvidence } from "@/domain/transfer-evidence";
import type { UpcomingSituation } from "@/domain/preparation";
import type { ChallengeAttempt, UserSkillState } from "@/domain/types";

// ---------------------------------------------------------------------------
// One definition of "landed", and one honest line about it.
//
// The Progress screen shows two numbers that are supposed to describe the same
// thing: the "Missions landed" stat, and the independence stage that those
// landings unlock. They were computed by two different rules:
//
//   * the stat read the attempt record only (outcome + difficulty);
//   * the stage gate read the attempt record AND the mission ladder the user
//     filled in AND the prepared situations they later handled.
//
// So a mission the user reported as "they responded" — but rated 4/5 — counted
// for the stage gate and not for the stat, and the Progress screen said
// "Missions landed: 0" while the same screen said the user had reached
// "Applying". The file that owned the rule even claimed, in a comment, that
// every source agreed on what "landed" means. They did not.
//
// The second half of this file is the same disease in prose: with seven real
// landings on file, the "Real-world transfer" line still read "none recorded
// yet", because the count of landings was never consulted.
// ---------------------------------------------------------------------------

const NOW = "2026-08-20T10:00:00.000Z";
const DAY = 86_400_000;
const daysAgo = (days: number) => new Date(Date.parse(NOW) - days * DAY).toISOString();

function attempt(overrides: Partial<ChallengeAttempt> = {}): ChallengeAttempt {
  return {
    id: "att-1",
    userId: "u",
    challengeId: "ch-x",
    assignedAt: "2026-08-18T09:00:00.000Z",
    completedAt: "2026-08-18T19:00:00.000Z",
    outcome: "yes",
    perceivedDifficulty: 2,
    challenge: {
      id: "ch-x",
      skillId: "conv.follow-up",
      behaviour: "followUpQuality",
      difficulty: 2,
      objective: "Ask one follow-up question about something they said.",
      context: "Any conversation.",
      completionCriteria: ["Used a detail they shared"],
      reflectionPrompt: "",
      contexts: ["social"],
    },
    ...overrides,
  };
}

/** The mission the user filled in: did it happen, and did it land? */
function missionWith(a: ChallengeAttempt, ladder: MissionLadder): MissionRecord {
  return logLadder(newMission(a, a.assignedAt), ladder, NOW);
}

/** A situation the user prepared for, then handled well. */
function landedSituation(overrides: Partial<UpcomingSituation> = {}): UpcomingSituation {
  return {
    id: "sit-1",
    userId: "u",
    description: "A team meeting where I have to speak up.",
    happensOn: "2026-08-19",
    context: "work",
    skillIds: ["conv.follow-up"],
    createdAt: "2026-08-17T09:00:00.000Z",
    outcome: {
      usedTheSkills: "yes",
      difficulty: 2,
      notes: "",
      recordedAt: "2026-08-19T20:00:00.000Z",
    },
    ...overrides,
  };
}

function ready(skillId: string, overrides: Partial<UserSkillState> = {}): UserSkillState {
  return {
    ...initialSkillState("u", skillId, "2026-06-01T09:00:00.000Z"),
    attemptCount: 3,
    successEvidence: 4,
    mastery: 0.75,
    masteryUncertainty: 0.15,
    lastPractisedAt: daysAgo(3),
    ...overrides,
  };
}

function practised(skillId: string): UserSkillState {
  return {
    ...initialSkillState("u", skillId, "2026-06-01T09:00:00.000Z"),
    attemptCount: 4,
    successEvidence: 1,
    mastery: 0.45,
    masteryUncertainty: 0.25,
    lastPractisedAt: daysAgo(3),
  };
}

/**
 * The store's own wiring, reproduced: one landing count feeds the Progress
 * stat (through the transfer evidence) and the stage gate (through
 * `realWorldLandings`). If these two disagree, the Progress screen contradicts
 * itself.
 */
function progressAndStage(input: {
  attempts: ChallengeAttempt[];
  missions: MissionRecord[];
  situations: UpcomingSituation[];
  states: UserSkillState[];
}) {
  const landings = realWorldLandingCount(input.attempts, input.missions, input.situations);
  const transfer = transferEvidence({
    trainedSkillIds: [],
    evaluations: [],
    simulations: [],
    attempts: input.attempts,
    reflections: [],
    missions: input.missions,
    situations: input.situations,
  });
  const assessment = assessIndependence({
    states: input.states,
    validatedTransfers: transfer.validatedLoops,
    realWorldLandings: landings,
    unpromptedMissions: 0,
    now: NOW,
  });
  return { landings, transfer, assessment };
}

describe("one definition of 'landed'", () => {
  it("counts a mission the user reported as landing, even when the difficulty rating says otherwise", () => {
    // "They responded" and a 4/5 for how hard it felt. The attempt record
    // alone says that is not a landing; the mission ladder says it landed.
    // The stage gate already believed the ladder. The Progress stat did not.
    const a = attempt({ perceivedDifficulty: 4 });
    const mission = missionWith(a, {
      done: true,
      theyResponded: "yes",
      naturalness: 4,
      unpromptedNextTime: null,
    });
    expect(missionEvidenceTier(mission)).toBe("landing");

    const landings = realWorldLandingCount([a], [mission], []);
    expect(landings).toBe(1);

    const transfer = transferEvidence({
      trainedSkillIds: [],
      evaluations: [],
      simulations: [],
      attempts: [a],
      reflections: [],
      missions: [mission],
      situations: [],
    });

    // The stat and the gate must be the same number.
    expect(transfer.landings).toBe(1);
    expect(transfer.landings).toBe(landings);
  });

  it("counts a prepared situation that landed alongside the missions", () => {
    const a = attempt({ perceivedDifficulty: 2 });
    const situation = landedSituation();

    const landings = realWorldLandingCount([a], [], [situation]);
    expect(landings).toBe(2);

    const transfer = transferEvidence({
      trainedSkillIds: [],
      evaluations: [],
      simulations: [],
      attempts: [a],
      reflections: [],
      missions: [],
      situations: [situation],
    });

    expect(transfer.landings).toBe(2);
    expect(transfer.landings).toBe(landings);
  });

  it("keeps the Progress stat and the stage gate on one number", () => {
    const a = attempt({ perceivedDifficulty: 4 });
    const mission = missionWith(a, {
      done: true,
      theyResponded: "yes",
      naturalness: 4,
      unpromptedNextTime: null,
    });

    const { landings, transfer, assessment } = progressAndStage({
      attempts: [a],
      missions: [mission],
      situations: [],
      states: [ready("conv.follow-up"), practised("asrt.disagree")],
    });

    expect(transfer.landings).toBe(1);
    expect(transfer.landings).toBe(landings);
    // The gate reached Applying on that same landing, so the stat that sits
    // above it on the same screen cannot read 0.
    expect(assessment.stage).toBe(3);
  });

  it("still counts attempt-level landings when no mission history is supplied", () => {
    // Callers that cannot supply missions or situations keep the attempt-level
    // bar rather than silently claiming zero.
    const easy = attempt({ perceivedDifficulty: 2 });
    const hard = attempt({ id: "att-2", perceivedDifficulty: 4 });

    const easyResult = transferEvidence({
      trainedSkillIds: [],
      evaluations: [],
      simulations: [],
      attempts: [easy],
      reflections: [],
    });
    const hardResult = transferEvidence({
      trainedSkillIds: [],
      evaluations: [],
      simulations: [],
      attempts: [hard],
      reflections: [],
    });

    expect(easyResult.landings).toBe(1);
    expect(hardResult.landings).toBe(0);
  });
});

describe("the 'Real-world transfer' line reports the landings that exist", () => {
  it("does not read 'none recorded yet' when there are seven real-world landings", () => {
    const result = assessIndependence({
      states: [ready("conv.follow-up", { lastPractisedAt: daysAgo(DURABILITY_GAP_DAYS + 5) })],
      validatedTransfers: 0,
      realWorldLandings: 7,
      unpromptedMissions: 0,
      now: NOW,
    });

    // Those seven landings are what carried the user to the last stage.
    expect(result.stage).toBe(5);

    const line = result.evidence.find((item) => item.label === "Real-world transfer");
    expect(line?.value).toBe("7 missions landed in real life");
  });

  it("still says nothing is recorded when there is genuinely nothing", () => {
    const result = assessIndependence({
      states: [ready("conv.follow-up")],
      validatedTransfers: 0,
      realWorldLandings: 0,
      unpromptedMissions: 0,
      now: NOW,
    });

    const line = result.evidence.find((item) => item.label === "Real-world transfer");
    expect(line?.value).toBe("none recorded yet");
  });
});
