import { describe, expect, it } from "vitest";
import {
  dueMissionCheckins,
  FOLLOW_UP_DAYS,
  logFollowUp,
  logLadder,
  logRetentionCheck,
  missionEvidenceCounts,
  missionEvidenceTier,
  missionStage,
  newMission,
  realWorldLandingCount,
  reconcileMissions,
  RETENTION_TEST_DAYS,
} from "@/domain/real-world-mission";
import { assessIndependence } from "@/domain/independence";
import { supportFadingPlan } from "@/domain/training";
import { buildSession } from "@/domain/session";
import {
  behaviourTransferMap,
  buildSituationChallenge,
  getSituation,
  nextBridge,
  planMission,
} from "@/domain/situations";
import { initialSkillState } from "@/domain/mastery";
import { DEFAULT_PREFERENCE } from "@/data/repository";
import type { MissionRecord } from "@/domain/real-world-mission";
import type {
  ChallengeAttempt,
  Preference,
  SocialGpsCheckin,
  UserSkillState,
} from "@/domain/types";

// ---------------------------------------------------------------------------
// The real-world mission lifecycle is the product's spine. These tests hold
// the line on the four things that would quietly destroy it:
//
//   * a completed easy mission counting as unprompted behaviour;
//   * "no opportunity" being scored as failure;
//   * follow-ups that appear at the wrong time, twice, or never;
//   * the app recommending more of itself once the evidence says less.
// ---------------------------------------------------------------------------

const NOW = "2026-07-01T09:00:00.000Z";
const DAY = 86_400_000;
const daysAgo = (days: number) => new Date(Date.parse(NOW) - days * DAY).toISOString();
const daysAhead = (days: number) => new Date(Date.parse(NOW) + days * DAY).toISOString();

function attempt(overrides: Partial<ChallengeAttempt> = {}): ChallengeAttempt {
  return {
    id: "att-1",
    userId: "u",
    challengeId: "ch-x",
    assignedAt: daysAgo(1),
    challenge: {
      id: "ch-x",
      skillId: "conv.follow-up",
      behaviour: "followUpQuality",
      difficulty: 2,
      objective: "Ask one follow-up question about something they said.",
      context: "Any conversation.",
      completionCriteria: ["Used a detail they shared", "Asked before changing topic"],
      reflectionPrompt: "",
      contexts: ["social"],
    },
    source: "social-gps",
    situationId: "party",
    ...overrides,
  };
}

function readyState(skillId: string): UserSkillState {
  return {
    ...initialSkillState("u", skillId, daysAgo(60)),
    attemptCount: 3,
    successEvidence: 4,
    mastery: 0.75,
    masteryUncertainty: 0.15,
    lastPractisedAt: daysAgo(3),
  };
}

const landedLadder = {
  done: true as const,
  theyResponded: "yes" as const,
  naturalness: 4 as const,
  unpromptedNextTime: "yes" as const,
};

describe("mission lifecycle: assignment → attempt → outcome → follow-up → retention", () => {
  it("walks the whole ladder in order and schedules each checkpoint once", () => {
    const a = attempt();
    let mission = newMission(a, a.assignedAt);
    expect(missionStage(mission, NOW)).toBe("awaiting-outcome");

    // Record outcome: done, it landed.
    mission = logLadder(mission, { ...landedLadder }, NOW);
    expect(missionStage(mission, NOW)).toBe("follow-up-pending");

    // The follow-up becomes due exactly on schedule.
    expect(dueMissionCheckins([mission], daysAhead(FOLLOW_UP_DAYS - 1))).toHaveLength(0);
    const due = dueMissionCheckins([mission], daysAhead(FOLLOW_UP_DAYS));
    expect(due).toHaveLength(1);
    expect(due[0]?.kind).toBe("follow-up");
    expect(due[0]?.question).toContain("Has a similar situation happened since?");

    // Answer it: the behaviour came back on its own.
    mission = logFollowUp(mission, "natural", daysAhead(FOLLOW_UP_DAYS));
    expect(missionEvidenceTier(mission)).toBe("spontaneous");
    expect(dueMissionCheckins([mission], daysAhead(FOLLOW_UP_DAYS + 1))).toHaveLength(0);

    // The retention check opens later — one checkpoint at a time.
    const retentionAt = daysAhead(RETENTION_TEST_DAYS);
    const retention = dueMissionCheckins([mission], retentionAt);
    expect(retention).toHaveLength(1);
    expect(retention[0]?.kind).toBe("retention");

    mission = logRetentionCheck(mission, "natural", retentionAt);
    expect(missionStage(mission, retentionAt)).toBe("complete");
    expect(missionEvidenceTier(mission)).toBe("retained");
    expect(dueMissionCheckins([mission], daysAhead(RETENTION_TEST_DAYS + 30))).toHaveLength(0);
  });

  it("keeps a mission alive with its own reschedule when it is not attempted", () => {
    const a = attempt();
    const mission = logLadder(newMission(a, a.assignedAt), {
      done: false,
      theyResponded: null,
      naturalness: null,
      unpromptedNextTime: null,
    }, NOW);
    expect(mission.completedRealAt).toBeNull();
    expect(mission.followUpDueAt).not.toBeNull();
    expect(missionStage(mission, NOW)).toBe("follow-up-pending");
    expect(dueMissionCheckins([mission], daysAhead(FOLLOW_UP_DAYS))).toHaveLength(1);
  });

  it("derives mission records for attempts written before the lifecycle existed", () => {
    const a = attempt({ completedAt: NOW, outcome: "yes", perceivedDifficulty: 3 });
    const reconciled = reconcileMissions([a], [], [], NOW);
    expect(reconciled).toHaveLength(1);
    expect(reconciled[0]?.id).toBe(`mission:${a.id}`);
    // Idempotent: a second pass adds nothing.
    expect(reconcileMissions([a], [], reconciled, NOW)).toHaveLength(1);
  });
});

describe("independence correctness — a completed mission is not unprompted behaviour", () => {
  it("does not let a basic completed mission satisfy the unprompted requirement", () => {
    // The regression this guards: a mission completed at difficulty ≤ 3 used to
    // feed the independence model as "unprompted" evidence, so one easy win
    // could claim a stage whose wording promises behaviour without a prompt.
    const a = attempt({ completedAt: NOW, outcome: "yes", perceivedDifficulty: 2 });
    const mission = logLadder(newMission(a, a.assignedAt), {
      done: true,
      theyResponded: "yes",
      naturalness: 3,
      unpromptedNextTime: "not-yet",
    }, NOW);

    const counts = missionEvidenceCounts([mission]);
    expect(realWorldLandingCount([a], [mission])).toBe(1);
    expect(counts.landings).toBe(1);
    expect(counts.unprompted).toBe(0);

    const result = assessIndependence({
      states: [readyState("conv.follow-up")],
      validatedTransfers: 0,
      realWorldLandings: counts.landings,
      unpromptedMissions: counts.unprompted,
      now: NOW,
    });
    const maintaining = result.next.find((item) => item.label === "Reach Maintaining");
    expect(maintaining?.met).toBe(false);
    expect(maintaining?.evidence).toContain("does not count here");
    expect(result.stage).not.toBe(4);
    expect(result.stage).not.toBe(5);
  });

  it("treats stated intent as intent, not as later unprompted use", () => {
    const a = attempt();
    const mission = logLadder(newMission(a, a.assignedAt), { ...landedLadder }, NOW);
    // "Would you do it again unprompted? Yes" — in the moment.
    expect(missionEvidenceCounts([mission]).unprompted).toBe(0);

    // Only a later check-in confirming it actually happened unprompted counts.
    const confirmed = logFollowUp(mission, "natural", daysAhead(FOLLOW_UP_DAYS));
    expect(missionEvidenceCounts([confirmed]).unprompted).toBe(1);
  });

  it("reaches Maintaining only with follow-up-confirmed unprompted use", () => {
    const a = attempt();
    const mission = logFollowUp(
      logLadder(newMission(a, a.assignedAt), { ...landedLadder }, NOW),
      "natural",
      daysAhead(FOLLOW_UP_DAYS),
    );
    const counts = missionEvidenceCounts([mission]);
    const result = assessIndependence({
      states: [readyState("conv.follow-up")],
      validatedTransfers: 0,
      realWorldLandings: counts.landings,
      unpromptedMissions: counts.unprompted,
      now: NOW,
    });
    expect(result.stage).toBe(4);
    expect(result.evidence.some((line) => line.label === "Used without prompting")).toBe(true);
    // The stage-3 gate that promised this is now satisfied — visible in the
    // next-stage list when the user is one step below.
    const partial = assessIndependence({
      states: [
        readyState("conv.follow-up"),
        {
          ...initialSkillState("u", "asrt.no", daysAgo(60)),
          attemptCount: 4,
          successEvidence: 1,
          mastery: 0.45,
          masteryUncertainty: 0.25,
        },
      ],
      validatedTransfers: 0,
      realWorldLandings: counts.landings,
      unpromptedMissions: counts.unprompted,
      now: NOW,
    });
    expect(partial.stage).toBe(3);
    expect(partial.next.find((item) => item.label === "Reach Maintaining")?.met).toBe(true);
  });

  it("never double-counts one mission as both a landing and unprompted use", () => {
    const a = attempt();
    const mission = logFollowUp(
      logLadder(newMission(a, a.assignedAt), { ...landedLadder }, NOW),
      "natural",
      daysAhead(FOLLOW_UP_DAYS),
    );
    const counts = missionEvidenceCounts([mission]);
    expect(counts.landings).toBe(1);
    expect(counts.unprompted).toBe(1);
    const result = assessIndependence({
      states: [readyState("conv.follow-up")],
      validatedTransfers: 0,
      realWorldLandings: counts.landings,
      unpromptedMissions: counts.unprompted,
      now: NOW,
    });
    expect(result.evidence.find((line) => line.label === "Used without prompting")?.value).toContain(
      "1 time",
    );
    // One mission produced one landing, never two.
    expect(realWorldLandingCount([a], [mission])).toBe(1);
  });
});

describe("no opportunity is silence, not failure", () => {
  it("never counts a 'no opportunity' report as a real-world landing", () => {
    // The regression this guards: realWorldLandingCount excluded only the
    // literal outcome "no", so "no-opportunity" and "wrong-situation" counted
    // as landings whenever a difficulty was recorded. A user reporting the
    // moment never came up was told their skills were landing outside the app
    // and advanced to the "Applying" stage. The mastery path already excluded
    // both (store.tsx); the landing count did not.
    const noOpportunity = attempt({
      id: "att-none",
      completedAt: NOW,
      outcome: "no-opportunity",
      perceivedDifficulty: 2,
    });
    const wrongSituation = attempt({
      id: "att-wrong",
      completedAt: NOW,
      outcome: "wrong-situation",
      perceivedDifficulty: 2,
    });
    const declined = attempt({
      id: "att-no",
      completedAt: NOW,
      outcome: "no",
      perceivedDifficulty: 2,
    });

    expect(realWorldLandingCount([noOpportunity], [])).toBe(0);
    expect(realWorldLandingCount([wrongSituation], [])).toBe(0);
    expect(realWorldLandingCount([declined], [])).toBe(0);
    // The genuine outcomes still count, so the fix does not overcorrect.
    expect(realWorldLandingCount([attempt({ completedAt: NOW, outcome: "yes", perceivedDifficulty: 2 })], [])).toBe(1);
    expect(realWorldLandingCount([attempt({ completedAt: NOW, outcome: "partly", perceivedDifficulty: 3 })], [])).toBe(1);
    // ...and a genuine outcome rated as hard still does not.
    expect(realWorldLandingCount([attempt({ completedAt: NOW, outcome: "yes", perceivedDifficulty: 4 })], [])).toBe(0);
  });

  it("does not advance a user to Applying on a 'no opportunity' report alone", () => {
    const silent = attempt({
      completedAt: NOW,
      outcome: "no-opportunity",
      perceivedDifficulty: 2,
    });
    const result = assessIndependence({
      states: [readyState("conv.follow-up")],
      validatedTransfers: 0,
      realWorldLandings: realWorldLandingCount([silent], []),
      unpromptedMissions: 0,
      now: NOW,
    });
    expect(result.stage).not.toBe(3);
    expect(result.summary).not.toContain("landing outside the app");
  });

  it("records the situation not arising without moving any evidence", () => {
    const a = attempt();
    const landed = logLadder(newMission(a, a.assignedAt), { ...landedLadder }, NOW);
    const before = missionEvidenceCounts([landed]);
    const after = missionEvidenceCounts([logFollowUp(landed, "no-opportunity", daysAhead(FOLLOW_UP_DAYS))]);

    expect(after.noOpportunity).toBe(1);
    expect(after.landings).toBe(before.landings);
    expect(after.unprompted).toBe(before.unprompted);
    expect(after.retained).toBe(before.retained);
  });

  it("does not lower independence when a week has no opportunity", () => {
    const a = attempt();
    const landed = logLadder(newMission(a, a.assignedAt), { ...landedLadder }, NOW);
    const silent = logFollowUp(landed, "no-opportunity", daysAhead(FOLLOW_UP_DAYS));

    const assess = (missions: MissionRecord[]) => {
      const counts = missionEvidenceCounts(missions);
      return assessIndependence({
        states: [readyState("conv.follow-up")],
        validatedTransfers: 0,
        realWorldLandings: counts.landings,
        unpromptedMissions: counts.unprompted,
        now: NOW,
      });
    };
    expect(assess([silent]).stage).toBe(assess([landed]).stage);
  });

  it("treats an honest miss as recorded, not as a demand for penance", () => {
    const a = attempt();
    const mission = logFollowUp(
      logLadder(newMission(a, a.assignedAt), { ...landedLadder }, NOW),
      "missed",
      daysAhead(FOLLOW_UP_DAYS),
    );
    const counts = missionEvidenceCounts([mission]);
    // The original landing stands; the miss adds nothing either way.
    expect(counts.landings).toBe(1);
    expect(counts.unprompted).toBe(0);
  });
});

describe("delayed follow-ups appear on time and never twice", () => {
  it("surfaces each due mission exactly once and retires it when answered", () => {
    const a1 = attempt({ id: "att-1" });
    const a2 = attempt({ id: "att-2" });
    const m1 = logLadder(newMission(a1, a1.assignedAt), { ...landedLadder }, daysAgo(FOLLOW_UP_DAYS + 1));
    // m2's follow-up is still days away.
    const m2 = logLadder(newMission(a2, a2.assignedAt), { ...landedLadder }, NOW);

    const due = dueMissionCheckins([m1, m2], NOW);
    expect(due).toHaveLength(1);
    expect(due[0]?.mission.id).toBe(m1.id);
    // Re-deriving gives the same single answer — no duplicates.
    expect(dueMissionCheckins([m1, m2], NOW)).toHaveLength(1);

    const answered = logFollowUp(m1, "effortful", NOW);
    expect(dueMissionCheckins([answered, m2], NOW)).toHaveLength(0);
    expect(dueMissionCheckins([answered, m2], daysAhead(FOLLOW_UP_DAYS))).toHaveLength(1);
    expect(dueMissionCheckins([answered, m2], daysAhead(FOLLOW_UP_DAYS))[0]?.mission.id).toBe(m2.id);
  });

  it("does not offer a follow-up for a mission whose outcome was never recorded", () => {
    const mission = newMission(attempt(), NOW);
    expect(dueMissionCheckins([mission], daysAhead(30))).toHaveLength(0);
  });
});

describe("the transfer map selects the next test", () => {
  function checkin(situationId: string, id: string, data: Partial<SocialGpsCheckin> = {}): {
    attempt: ChallengeAttempt;
    checkin: SocialGpsCheckin;
  } {
    const situation = getSituation(situationId);
    if (!situation) throw new Error("missing situation " + situationId);
    const a = attempt({
      id,
      challengeId: `gps.${situationId}`,
      challenge: buildSituationChallenge(situation),
      situationId,
    });
    return {
      attempt: a,
      checkin: { remembered: "yes", conversation: "continued", ease: 3, ...data },
    };
  }

  function reflectionsFor(entries: { attempt: ChallengeAttempt; checkin: SocialGpsCheckin }[]) {
    return entries.map(({ attempt: a, checkin }) => ({
      id: `refl.${a.id}`,
      userId: "u",
      subject: { kind: "challenge" as const, attemptId: a.id },
      attempted: checkin.remembered === "yes" ? ("yes" as const) : ("no" as const),
      difficulty: checkin.ease,
      skillIds: [],
      createdAt: NOW,
      socialGps: checkin,
    }));
  }

  it("shows a behaviour holding in one room and untested in another", () => {
    const entries = [checkin("party", "a1"), checkin("party", "a2")];
    const rows = behaviourTransferMap(entries.map((e) => e.attempt), reflectionsFor(entries));
    const row = rows.find((item) => item.behaviour === "followUpQuality");
    expect(row?.contexts.find((c) => c.situationId === "party")?.status).toBe("holding");
    expect(row?.contexts.find((c) => c.situationId === "close-friends")?.status).toBe("not-tested");
    // Provenance is explicit: this is a self-report and says so.
    expect(row?.contexts[0]?.provenanceLabel).toBe("Based on your own report");
  });

  it("recommends the same behaviour in a nearby room once it holds", () => {
    const entries = [checkin("party", "a1"), checkin("party", "a2")];
    const bridge = nextBridge(entries.map((e) => e.attempt), reflectionsFor(entries));
    expect(bridge?.basis).toBe("same-behaviour");
    expect(bridge?.situation.behaviour).toBe("followUpQuality");
    expect(bridge?.situation.id).not.toBe("party");
    expect(bridge?.reason).toMatch(/different room/i);
  });

  it("plans the next mission to test the behaviour where it has not travelled", () => {
    const entries = [checkin("party", "a1"), checkin("party", "a2")];
    const plan = planMission({
      focusSkillId: "conv.follow-up",
      states: [readyState("conv.follow-up")],
      contexts: ["social"],
      attempts: entries.map((e) => e.attempt),
      reflections: reflectionsFor(entries),
      now: NOW,
    });
    expect(plan).not.toBeNull();
    expect(plan!.situation.id).not.toBe("party");
    expect(plan!.behaviour).toBe("followUpQuality");
    expect(plan!.reason).toMatch(/travels|not been tested/i);
    expect(plan!.successDefinition).toContain("successful first attempt");
    expect(plan!.alternatives.length).toBeGreaterThan(0);
  });

  it("sizes the mission difficulty from recent real outcomes", () => {
    const base = readyState("conv.follow-up");
    const failing = attempt({ id: "f1", completedAt: NOW, outcome: "no" as const, perceivedDifficulty: 5 });
    const plan = planMission({
      focusSkillId: "conv.follow-up",
      states: [{ ...base, difficultyTolerance: 4 }],
      contexts: ["social"],
      attempts: [failing],
      reflections: [],
      now: NOW,
    });
    expect(plan!.difficulty).toBeLessThan(4);
  });
});

describe("support fading — the app works itself out of the picture", () => {
  function landedMission(id: string, behaviourRooms: string[]): MissionRecord {
    const a = attempt({
      id,
      situationId: behaviourRooms[0],
      outcome: "yes",
      completedAt: NOW,
      perceivedDifficulty: 2,
    });
    return logLadder(newMission(a, a.assignedAt), { ...landedLadder }, NOW);
  }

  it("stops recommending simulations and drops hints once the behaviour is stable", () => {
    const plan = supportFadingPlan({
      skillId: "conv.follow-up",
      skillName: "Follow-up questions",
      state: readyState("conv.follow-up"),
      missions: [landedMission("m1", ["party"])],
    });
    expect(plan.simulate).toBe(false);
    expect(plan.assistLevel).toBe("none");
    expect(plan.headline).toMatch(/add little|stable/i);
    expect(plan.nextTest).toBeTruthy();
  });

  it("says plainly when there is nothing to train", () => {
    const plan = supportFadingPlan({
      skillId: "conv.follow-up",
      skillName: "Follow-up questions",
      state: readyState("conv.follow-up"),
      missions: [landedMission("m1", ["party"])],
    });
    expect(plan.skipTraining).toBe(false);

    const spontaneous = logFollowUp(landedMission("m2", ["party"]), "natural", NOW);
    const later = supportFadingPlan({
      skillId: "conv.follow-up",
      skillName: "Follow-up questions",
      state: readyState("conv.follow-up"),
      missions: [spontaneous],
    });
    expect(later.skipTraining).toBe(true);
    expect(later.headline).toBe("This behaviour appears stable. Do not practise it again this week.");
    expect(later.detail).toMatch(/still holds without practice/i);
  });

  it("names the number of settings once it travels", () => {
    const missions = ["party", "close-friends", "meeting-new"].map((room, index) =>
      landedMission(`m${index}`, [room]),
    );
    const plan = supportFadingPlan({
      skillId: "conv.follow-up",
      skillName: "Follow-up questions",
      state: readyState("conv.follow-up"),
      missions,
    });
    expect(plan.skipTraining).toBe(true);
    expect(plan.headline).toContain("3 different settings");
  });

  it("keeps training when the evidence is not there", () => {
    const plan = supportFadingPlan({
      skillId: "conv.follow-up",
      skillName: "Follow-up questions",
      state: initialSkillState("u", "conv.follow-up", NOW),
      missions: [],
    });
    expect(plan.simulate).toBe(true);
    expect(plan.skipTraining).toBe(false);
  });

  it("drops the simulation step from today's plan rather than making the user skip it", () => {
    const preference: Preference = { ...DEFAULT_PREFERENCE, userId: "u", contexts: ["social"], updatedAt: NOW };
    const state = readyState("conv.follow-up");
    const mission = landedMission("m1", ["party"]);
    const built = buildSession({
      userId: "u",
      states: [state],
      goals: [],
      preference,
      focusHistory: [],
      recentEvidence: [],
      now: NOW,
      timezoneOffsetMinutes: 0,
      recentScenarioIds: [],
      challengeHistory: [],
      evaluations: [],
      focusSkillId: "conv.follow-up",
      missionHistory: { attempts: [attempt()], missions: [mission], reflections: [] },
    });
    expect(built).not.toBeNull();
    expect(built!.fading?.simulate).toBe(false);
    expect(built!.session.steps.some((step) => step.kind === "simulation")).toBe(false);
    // The real-world mission stays — that is the part that still counts.
    expect(built!.session.steps.some((step) => step.kind === "challenge")).toBe(true);
    expect(built!.missionPlan).not.toBeNull();
  });
});

describe("independence — training frequency falls as behaviour stabilises", () => {
  it("drops to occasional check-ins once behaviour survived the no-app gap", () => {
    const base = readyState("conv.follow-up");
    const early = assessIndependence({
      states: [base],
      validatedTransfers: 0,
      realWorldLandings: 1,
      unpromptedMissions: 0,
      now: NOW,
    });
    expect(early.sessionsPerWeek).not.toBeNull();

    const durable = assessIndependence({
      states: [{ ...base, lastPractisedAt: daysAgo(56 + 7) }],
      validatedTransfers: 1,
      realWorldLandings: 1,
      unpromptedMissions: 1,
      now: NOW,
    });
    expect(durable.stage).toBe(5);
    expect(durable.sessionsPerWeek).toBeNull();
    expect(durable.nextCheckInDays).toBeGreaterThan(0);
  });
});
