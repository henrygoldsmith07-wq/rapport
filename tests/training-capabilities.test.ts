import { describe, expect, it } from "vitest";
import {
  activeChallengeAttempt,
  assistancePlan,
  buildTrainingGuidance,
  challengeReminder,
  delayedRetestFor,
  overpracticeStatus,
  prerequisiteRoute,
  recurringErrorFor,
  selectTrainingScenario,
  trainingStageFor,
} from "@/domain/training";
import { buildSession } from "@/domain/session";
import { initialSkillState } from "@/domain/mastery";
import { DEFAULT_PREFERENCE } from "@/data/repository";
import { recentCompletedChallengeIds, selectChallenge } from "@/domain/challenges";
import { extractSignals, performanceFromReflection, REFLECTION_PROMPTS } from "@/domain/reflection";
import { SCENARIOS } from "@/domain/scenarios";
import type { ChallengeAttempt, Reflection, SimulationEvaluation } from "@/domain/types";

const NOW = "2026-03-10T09:00:00.000Z";

function evaluation(id: string, score: number, skillId = "conv.follow-up"): SimulationEvaluation {
  return {
    id,
    simulationId: `sim.${id}`,
    userId: "u",
    scores: [{ key: "followUpQuality", score, evidence: "test evidence", reliable: true }],
    whatWorked: [],
    highestImpactImprovement: {
      behaviour: "followUpQuality",
      observation: "test",
      principle: "test",
      exampleAlternative: "test",
    },
    nextExercise: {
      id: `exercise.${id}`,
      skillId,
      kind: "rewrite",
      prompt: "Write one follow-up.",
      criteria: ["It refers to a detail"],
      difficulty: 3,
      generatedFrom: { evaluationId: id, behaviour: "followUpQuality" },
    },
    source: "deterministic",
    createdAt: id === "e1" ? "2026-03-01T09:00:00.000Z" : "2026-03-05T09:00:00.000Z",
  };
}

describe("adaptive training policy", () => {
  it("fades assistance in evidence-sized stages", () => {
    const fresh = initialSkillState("u", "conv.follow-up", NOW);
    expect(assistancePlan(fresh).level).toBe("full");
    expect(assistancePlan({ ...fresh, attemptCount: 3, mastery: 0.6 }).level).toBe("minimal");
    expect(assistancePlan({ ...fresh, attemptCount: 8, mastery: 0.8 }).level).toBe("none");
  });

  it("names the next stage instead of treating practice and transfer as one step", () => {
    const state = { ...initialSkillState("u", "conv.follow-up", NOW), attemptCount: 4, mastery: 0.8, retentionEstimate: 0.8 };
    const stage = trainingStageFor(state, assistancePlan({ ...state, mastery: 0.8 }), null, [0.8, 0.85]);
    expect(stage.stage).toBe("real-world-mission");
    expect(stage.next).toMatch(/real-world mission|outside the simulator/i);
  });

  it("derives recent mission history from completion time rather than array order", () => {
    const challenge = {
      id: "ch.test",
      skillId: "conv.follow-up",
      difficulty: 2 as const,
      objective: "Ask a follow-up.",
      context: "Any conversation.",
      completionCriteria: ["Ask one"],
      reflectionPrompt: "How did it go?",
      contexts: ["social" as const],
    };
    const attempts: ChallengeAttempt[] = [
      {
        id: "zzz-old",
        userId: "u",
        challengeId: "old",
        challenge: { ...challenge, id: "old" },
        assignedAt: "2026-03-01T09:00:00.000Z",
        completedAt: "2026-03-01T10:00:00.000Z",
      },
      {
        id: "aaa-new",
        userId: "u",
        challengeId: "new",
        challenge: { ...challenge, id: "new" },
        assignedAt: "2026-03-09T09:00:00.000Z",
        completedAt: "2026-03-09T10:00:00.000Z",
      },
      {
        id: "draft",
        userId: "u",
        challengeId: "unfinished",
        challenge: { ...challenge, id: "unfinished" },
        assignedAt: "2026-03-10T09:00:00.000Z",
      },
    ];

    expect(recentCompletedChallengeIds(attempts, 2)).toEqual(["new", "old"]);
  });

  it("keeps the recent-history window bounded and normalises invalid limits", () => {
    const challenge = {
      id: "ch.test",
      skillId: "conv.follow-up",
      difficulty: 2 as const,
      objective: "Ask a follow-up.",
      context: "Any conversation.",
      completionCriteria: ["Ask one"],
      reflectionPrompt: "How did it go?",
      contexts: ["social" as const],
    };
    const attempts: ChallengeAttempt[] = Array.from({ length: 20 }, (_, index) => ({
      id: `a-${index}`,
      userId: "u",
      challengeId: `challenge-${index}`,
      challenge: { ...challenge, id: `challenge-${index}` },
      assignedAt: `2026-03-${String(index + 1).padStart(2, "0")}T09:00:00.000Z`,
      completedAt: `2026-03-${String(index + 1).padStart(2, "0")}T10:00:00.000Z`,
    }));

    expect(recentCompletedChallengeIds(attempts, 2.9)).toEqual(["challenge-19", "challenge-18"]);
    expect(recentCompletedChallengeIds(attempts, Number.NaN)).toEqual([]);
    expect(recentCompletedChallengeIds(attempts, Number.POSITIVE_INFINITY)).toEqual([]);
  });

  it("marks a mission with the behaviour it is meant to transfer", () => {
    const state = initialSkillState("u", "conv.follow-up", NOW);
    const selection = selectChallenge("conv.follow-up", state, [], ["social"], "followUpQuality");
    expect(selection.challenge.behaviour).toBe("followUpQuality");
    expect(selection.reason).toMatch(/follow-up/i);
  });

  it("names one weak score as a watch signal and recycles only a repeat", () => {
    // A single occurrence is surfaced honestly but is not a diagnosis.
    const watched = recurringErrorFor([evaluation("e1", 0.4)]);
    expect(watched?.strength).toBe("watch");
    expect(watched?.count).toBe(1);
    expect(watched?.message).toMatch(/watch/i);
    // Two occurrences confirm it and recycle the exercise.
    const recycled = recurringErrorFor([evaluation("e1", 0.4), evaluation("e2", 0.45)]);
    expect(recycled?.behaviour).toBe("followUpQuality");
    expect(recycled?.count).toBe(2);
    expect(recycled?.strength).toBe("confirmed");
    expect(recycled?.exercise.prompt).toBe("Write one follow-up.");
  });

  it("names a single weak score as a watch signal, not a drill", () => {
    const watched = recurringErrorFor([evaluation("e1", 0.4)]);
    expect(watched).not.toBeNull();
    expect(watched?.strength).toBe("watch");
    expect(watched?.count).toBe(1);
    // The message says why it is not a diagnosis yet.
    expect(watched?.message).toMatch(/watch/i);
  });

  it("marks a twice-seen weakness as confirmed", () => {
    const confirmed = recurringErrorFor([evaluation("e1", 0.4), evaluation("e2", 0.45)]);
    expect(confirmed?.strength).toBe("confirmed");
  });

  it("prefers the confirmed weakness over a single occurrence of another", () => {
    // e2/e3 repeat followUpQuality twice; e4 is one unrelated weak skill.
    const mixed = recurringErrorFor([
      evaluation("e2", 0.45),
      evaluation("e3", 0.4),
      evaluation("e4", 0.4, "conf.groups"),
    ]);
    expect(mixed?.behaviour).toBe("followUpQuality");
    expect(mixed?.strength).toBe("confirmed");
  });

  it("does not schedule session work for a watch-strength weakness", () => {
    const state = initialSkillState("u", "conv.follow-up", NOW);
    const plan = buildSession({
      userId: "u",
      states: [state],
      goals: [],
      preference: { ...DEFAULT_PREFERENCE, userId: "u", updatedAt: NOW },
      focusHistory: [],
      recentEvidence: [],
      recentScenarioIds: [],
      now: NOW,
      challengeHistory: [],
      evaluations: [evaluation("e1", 0.4)],
      missionHistory: { attempts: [], missions: [], reflections: [] },
    });
    expect(plan?.session.steps.some((step) => step.kind === "exercise")).toBe(false);
  });

  it("chooses a fresh scenario and scales it to recent performance", () => {
    const state = { ...initialSkillState("u", "conf.groups", NOW), difficultyTolerance: 3 };
    const candidates = SCENARIOS.filter((item) => item.skillIds.includes("conf.groups"));
    expect(candidates.length).toBeGreaterThan(1);
    const chosen = selectTrainingScenario({
      skillId: "conf.groups",
      state,
      recentScenarioIds: [candidates[0]!.id],
      recentPerformances: [0.9, 0.9],
      evaluations: [],
      now: NOW,
    });
    expect(chosen).not.toBeNull();
    expect(chosen?.scenario.id).not.toBe(candidates[0]!.id);
    expect(chosen?.difficulty).toBe(4);
  });

  it("routes a blocked skill to its prerequisite", () => {
    const route = prerequisiteRoute("conv.follow-up", (skillId) => skillId === "conv.open-questions" ? 0.1 : 0.8);
    expect(route?.requiredSkillId).toBe("conv.open-questions");
    expect(route?.rationale.length).toBeGreaterThan(20);
  });

  it("schedules a delayed retest after strong evidence", () => {
    const retest = delayedRetestFor("conv.follow-up", [evaluation("e1", 0.85)], NOW);
    expect(retest?.due).toBe(true);
    expect(retest?.message).toMatch(/delayed retest/i);
  });

  it("flags repeated weekly focus as overpractice", () => {
    const status = overpracticeStatus(
      "conv.follow-up",
      [
        { skillId: "conv.follow-up", date: "2026-03-04" },
        { skillId: "conv.follow-up", date: "2026-03-07" },
        { skillId: "conv.follow-up", date: "2026-03-10" },
      ],
      NOW,
    );
    expect(status.isOverpractised).toBe(true);
  });

  it("does not turn context outcomes into competence evidence", () => {
    const base: Reflection = {
      id: "r1",
      userId: "u",
      subject: { kind: "freeform" },
      attempted: "no-opportunity",
      difficulty: 3,
      skillIds: ["conv.follow-up"],
      createdAt: NOW,
    };
    expect(performanceFromReflection(base, extractSignals(base))).toBeNull();
    expect(
      performanceFromReflection({ ...base, attempted: "wrong-situation" }, extractSignals({ ...base, attempted: "wrong-situation" })),
    ).toBeNull();
    const options = REFLECTION_PROMPTS[0]?.options?.map((item) => item.value);
    expect(options).toContain("no-opportunity");
    expect(options).toContain("wrong-situation");
  });

  it("keeps one active mission and surfaces the oldest unfinished one", () => {
    const challenge: ChallengeAttempt["challenge"] = {
      id: "ch1",
      skillId: "conv.follow-up",
      difficulty: 2,
      objective: "Ask one follow-up.",
      context: "Any conversation.",
      completionCriteria: ["Ask one", "Use a detail"],
      reflectionPrompt: "How did it go?",
      contexts: ["social"],
    };
    const attempts: ChallengeAttempt[] = [
      { id: "newer", userId: "u", challengeId: "ch1", challenge, assignedAt: "2026-03-10T10:00:00.000Z" },
      { id: "done", userId: "u", challengeId: "ch1", challenge, assignedAt: "2026-03-08T10:00:00.000Z", completedAt: NOW },
      { id: "older", userId: "u", challengeId: "ch1", challenge, assignedAt: "2026-03-09T10:00:00.000Z" },
    ];
    expect(activeChallengeAttempt(attempts)?.id).toBe("older");
    expect(activeChallengeAttempt(attempts.filter((item) => item.id === "done"))).toBeNull();
  });

  it("makes postponement visible without calling it a failure", () => {
    const attempt: ChallengeAttempt = {
      id: "a1",
      userId: "u",
      challengeId: "ch1",
      challenge: {
        id: "ch1",
        skillId: "conv.follow-up",
        difficulty: 2,
        objective: "Ask one follow-up.",
        context: "Any conversation.",
        completionCriteria: ["Ask one", "Use a detail"],
        reflectionPrompt: "How did it go?",
        contexts: ["social"],
      },
      assignedAt: NOW,
      postponedUntil: "2026-03-11",
      reminderAt: "2026-03-11T09:00:00.000Z",
    };
    const reminder = challengeReminder(attempt, NOW);
    expect(reminder.due).toBe(false);
    expect(reminder.detail).toMatch(/not failed/i);
  });

  it("exposes all controls through one guidance object", () => {
    const state = { ...initialSkillState("u", "conv.follow-up", NOW), attemptCount: 4, mastery: 0.6, retentionEstimate: 0.4 };
    const guidance = buildTrainingGuidance({
      skillId: "conv.follow-up",
      states: [state, initialSkillState("u", "conv.open-questions", NOW)],
      recentScenarioIds: [],
      recentPerformances: [],
      evaluations: [evaluation("e1", 0.4), evaluation("e2", 0.45)],
      focusHistory: [],
      now: NOW,
    });
    expect(guidance?.assistance.level).toBe("minimal");
    expect(guidance?.recurringError).not.toBeNull();
    expect(guidance?.maintenance.due).toBe(true);
    expect(guidance?.scenario?.selection).toBe("error-recycle");
  });
});

