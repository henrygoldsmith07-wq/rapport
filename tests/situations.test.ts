import { describe, expect, it } from "vitest";
import {
  buildSituationChallenge,
  getSituation,
  nextBridge,
  SITUATIONS,
  situationalMetrics,
  transferMap,
} from "@/domain/situations";
import { initialSkillState } from "@/domain/mastery";
import { behaviourForSkill } from "@/domain/behaviours";
import { getSkill, SKILLS } from "@/domain/skills";
import type { ChallengeAttempt, Reflection, SocialGpsCheckin } from "@/domain/types";

// ---------------------------------------------------------------------------
// Situational transfer.
//
// The recurring risk in this module is that a self-report hardens into a fact.
// These tests hold the line: absence is silence rather than failure, one
// occasion is never "holding", and the coaching mode only steps down on evidence
// it can name.
// ---------------------------------------------------------------------------

const NOW = "2026-06-01T12:00:00.000Z";

function checkin(overrides: Partial<SocialGpsCheckin> = {}): SocialGpsCheckin {
  return { remembered: "yes", conversation: "continued", ease: 3, ...overrides };
}

let seq = 0;
function attempt(situationId: string, source: "daily" | "social-gps" = "social-gps"): ChallengeAttempt {
  seq += 1;
  const situation = getSituation(situationId);
  if (!situation) throw new Error("unknown situation " + situationId);
  return {
    id: "attempt." + String(seq),
    userId: "local",
    challengeId: source === "social-gps" ? "gps." + situationId : "chal.daily",
    challenge: buildSituationChallenge(situation),
    assignedAt: NOW,
    source,
    situationId: source === "social-gps" ? situationId : undefined,
  };
}

function reflectionFor(a: ChallengeAttempt, data: SocialGpsCheckin): Reflection {
  return {
    id: "refl." + a.id,
    userId: "local",
    subject: { kind: "challenge", attemptId: a.id },
    attempted: data.remembered === "yes" ? "yes" : "no",
    difficulty: data.ease,
    skillIds: [],
    createdAt: NOW,
    socialGps: data,
  };
}

/** n filed check-ins in one situation, each an occasion that held. */
function held(situationId: string, n: number): { attempts: ChallengeAttempt[]; reflections: Reflection[] } {
  const attempts: ChallengeAttempt[] = [];
  const reflections: Reflection[] = [];
  for (let i = 0; i < n; i += 1) {
    const a = attempt(situationId);
    attempts.push(a);
    reflections.push(reflectionFor(a, checkin()));
  }
  return { attempts, reflections };
}

describe("situations", () => {
  it("every situation names a real skill, behaviour and context", () => {
    expect(SITUATIONS.length).toBeGreaterThanOrEqual(4);
    for (const situation of SITUATIONS) {
      expect(situation.skillId).toBeTruthy();
      expect(situation.behaviour).toBeTruthy();
      expect(situation.contexts.length).toBeGreaterThan(0);
      expect(situation.completionCriteria.length).toBeGreaterThan(0);
      // Completion criteria must describe what the person did, never how the
      // other person reacted, which is not something they can control.
      for (const criterion of situation.completionCriteria) {
        expect(/they (seemed|appeared|liked|responded)/i.test(criterion), situation.id + ": " + criterion).toBe(false);
      }
    }
  });

  it("builds an ordinary challenge so the normal pipeline carries it", () => {
    const situation = getSituation("group-project");
    if (!situation) throw new Error("group-project must exist");
    const challenge = buildSituationChallenge(situation, initialSkillState("local", "conf.groups", NOW));
    expect(challenge.id).toBe("gps.group-project");
    expect(challenge.skillId).toBe("conf.groups");
    expect(challenge.generated).toBe(true);
    expect(challenge.difficulty).toBeGreaterThanOrEqual(1);
    expect(challenge.difficulty).toBeLessThanOrEqual(5);
  });

  it("keeps difficulty inside the scale for an extreme state", () => {
    const situation = getSituation("presentation");
    if (!situation) throw new Error("presentation must exist");
    const state = { ...initialSkillState("local", "lead.clarity", NOW), difficultyTolerance: 99 };
    expect(buildSituationChallenge(situation, state).difficulty).toBe(5);
  });
});

describe("the transfer map", () => {
  it("is untested before anything is filed", () => {
    const map = transferMap([], []);
    expect(map).toHaveLength(SITUATIONS.length);
    expect(map.every((item) => item.status === "not-tested")).toBe(true);
    expect(map.every((item) => item.detail === "No real-world check-in yet.")).toBe(true);
  });

  it("records a week with no opportunity as untested, not as failure", () => {
    const a = attempt("party");
    const map = transferMap([a], [reflectionFor(a, checkin({ remembered: "no-opportunity" }))]);
    const party = map.find((item) => item.situation.id === "party");
    expect(party?.opportunityCount).toBe(0);
    expect(party?.status).toBe("not-tested");
    expect(party?.holdRate).toBeNull();
    expect(party?.detail).toMatch(/not about you/);
  });

  it("does not call a single occasion holding", () => {
    const { attempts, reflections } = held("presentation", 1);
    const item = transferMap(attempts, reflections).find((row) => row.situation.id === "presentation");
    expect(item?.heldCount).toBe(1);
    expect(item?.status).toBe("first-signal");
    expect(item?.detail).toMatch(/one more check-in/i);
  });

  it("calls it holding only after two occasions at half or better", () => {
    const { attempts, reflections } = held("group-project", 2);
    const item = transferMap(attempts, reflections).find((row) => row.situation.id === "group-project");
    expect(item?.status).toBe("holding");
    expect(item?.holdRate).toBe(1);
  });

  it("counts a partly-tried moment as an opportunity, and as held only if it continued", () => {
    // "partly" is a real answer. Folding it into "yes" outright would overstate
    // a full attempt; folding it into "no" would throw away a real occasion.
    // So it counts as an opportunity, and counts as held only when the
    // conversation actually carried on.
    const a1 = attempt("group-project");
    const a2 = attempt("group-project");
    const a3 = attempt("group-project");
    const map = transferMap(
      [a1, a2, a3],
      [
        reflectionFor(a1, checkin({ remembered: "partly" })),
        reflectionFor(a2, checkin({ remembered: "partly" })),
        reflectionFor(a3, checkin({ remembered: "partly", conversation: "ended" })),
      ],
    );
    const item = map.find((row) => row.situation.id === "group-project");
    expect(item?.opportunityCount).toBe(3);
    expect(item?.heldCount).toBe(2);
    expect(item?.status).toBe("holding");
  });

  it("calls it mixed when attempts happen but conversations do not continue", () => {
    const a1 = attempt("group-project");
    const a2 = attempt("group-project");
    const map = transferMap(
      [a1, a2],
      [
        reflectionFor(a1, checkin({ conversation: "ended" })),
        reflectionFor(a2, checkin({ conversation: "unclear" })),
      ],
    );
    const item = map.find((row) => row.situation.id === "group-project");
    expect(item?.opportunityCount).toBe(2);
    expect(item?.heldCount).toBe(0);
    expect(item?.status).toBe("mixed");
  });

  it("ignores missions from the ordinary daily loop", () => {
    const a = attempt("party", "daily");
    const map = transferMap([a], [reflectionFor(a, checkin())]);
    expect(map.find((row) => row.situation.id === "party")?.checkinCount).toBe(0);
  });

  it("recovers the situation from the challenge id when not stamped", () => {
    const a = { ...attempt("friend-disagreement"), situationId: undefined };
    const map = transferMap([a], [reflectionFor(a, checkin())]);
    expect(map.find((row) => row.situation.id === "friend-disagreement")?.checkinCount).toBe(1);
  });

  it("averages ease over every filed check-in", () => {
    const a1 = attempt("party");
    const a2 = attempt("party");
    const map = transferMap(
      [a1, a2],
      [reflectionFor(a1, checkin({ ease: 2 })), reflectionFor(a2, checkin({ ease: 4 }))],
    );
    expect(map.find((row) => row.situation.id === "party")?.averageEase).toBe(3);
  });
});

describe("choosing the next situation", () => {
  it("offers the first untested situation when there is no evidence", () => {
    // With nothing filed, every situation is untested, so the useful answer is
    // a starting point rather than silence.
    const bridge = nextBridge([], []);
    expect(bridge?.basis).toBe("untested");
    expect(getSituation(bridge?.situation.id)?.id).toBe(SITUATIONS[0].id);
  });

  it("prefers the same behaviour in a different room once it holds", () => {
    // followUpQuality holds at "party"; "meeting-new" is the same behaviour,
    // still untested, so it is the cleanest test of whether it travels.
    const { attempts, reflections } = held("party", 2);
    const bridge = nextBridge(attempts, reflections);
    expect(bridge?.situation.id).toBe("meeting-new");
    expect(bridge?.basis).toBe("same-behaviour");
    expect(bridge?.reason).toMatch(/different room/i);
  });

  it("offers an untested situation when nothing holds yet", () => {
    const a = attempt("presentation");
    const bridge = nextBridge([a], [reflectionFor(a, checkin())]);
    expect(bridge?.basis).toBe("untested");
  });

  it("does not bridge on a behaviour that has only been seen once", () => {
    // A single ordinary check-in is a first signal, not proof the behaviour
    // holds. "Clean test of whether it travels" is a claim about something
    // already working in one room, so it must not be offered here — otherwise a
    // new room is presented as progress when the behaviour has not yet worked
    // anywhere. Regression: this returned "same-behaviour" for clarity.
    const a = attempt("presentation");
    const bridge = nextBridge([a], [reflectionFor(a, checkin())]);
    expect(bridge?.basis).not.toBe("same-behaviour");
  });

  it("repeats the weakest situation once everything has a signal", () => {
    // One holding, one first-signal, everything else gets a single no-opportunity
    // so the map is no longer untested anywhere.
    const all: ChallengeAttempt[] = [];
    const reflections: Reflection[] = [];
    const holding = held("group-project", 2);
    all.push(...holding.attempts);
    reflections.push(...holding.reflections);
    const early = held("presentation", 1);
    all.push(...early.attempts);
    reflections.push(...early.reflections);
    for (const situation of SITUATIONS) {
      if (situation.id === "group-project" || situation.id === "presentation") continue;
      const a = attempt(situation.id);
      all.push(a);
      reflections.push(reflectionFor(a, checkin({ remembered: "no-opportunity" })));
    }
    const bridge = nextBridge(all, reflections);
    expect(bridge).not.toBeNull();
    // A situation whose only check-in was "the moment never came up" is still
    // untested, so it is a legitimate next bridge rather than a repeat.
    expect(["repeat", "same-behaviour", "untested"]).toContain(bridge?.basis);
  });
});

describe("how much help is still warranted", () => {
  it("starts guided and says why", () => {
    const metrics = situationalMetrics([], []);
    expect(metrics.mode).toBe("guided");
    expect(metrics.holdRate).toBeNull();
    expect(metrics.modeDetail).toMatch(/still learning/i);
  });

  it("steps to light touch after any check-in", () => {
    const a = attempt("party");
    expect(situationalMetrics([a], [reflectionFor(a, checkin())]).mode).toBe("light-touch");
  });

  it("steps to self-directed only after three held moments", () => {
    const { attempts, reflections } = held("group-project", 2);
    expect(situationalMetrics(attempts, reflections).mode).toBe("light-touch");
    const third = attempt("group-project");
    const all = [...attempts, third];
    const allReflections = [...reflections, reflectionFor(third, checkin())];
    const metrics = situationalMetrics(all, allReflections);
    expect(metrics.heldCount).toBe(3);
    expect(metrics.mode).toBe("self-directed");
  });

  it("does not count a conversation that ended as held", () => {
    const attempts: ChallengeAttempt[] = [];
    const reflections: Reflection[] = [];
    for (let i = 0; i < 3; i += 1) {
      const a = attempt("group-project");
      attempts.push(a);
      reflections.push(reflectionFor(a, checkin({ conversation: "ended" })));
    }
    expect(situationalMetrics(attempts, reflections).mode).toBe("light-touch");
  });

  it("does not count weeks with no opportunity as held", () => {
    const attempts: ChallengeAttempt[] = [];
    const reflections: Reflection[] = [];
    for (let i = 0; i < 5; i += 1) {
      const a = attempt("group-project");
      attempts.push(a);
      reflections.push(reflectionFor(a, checkin({ remembered: "no-opportunity" })));
    }
    const metrics = situationalMetrics(attempts, reflections);
    expect(metrics.heldCount).toBe(0);
    expect(metrics.opportunityCount).toBe(0);
    expect(metrics.mode).toBe("light-touch");
  });

  it("keeps the hold rate null until an opportunity exists", () => {
    const a = attempt("party");
    const metrics = situationalMetrics([a], [reflectionFor(a, checkin({ remembered: "no-opportunity" }))]);
    expect(metrics.holdRate).toBeNull();
  });

  it("never calls the self-report more than it is", () => {
    const { attempts, reflections } = held("group-project", 3);
    const metrics = situationalMetrics(attempts, reflections);
    // The number is real; the claim attached to it must stay modest.
    expect(metrics.heldCount).toBe(3);
    expect(metrics.modeDetail).toMatch(/by your own report/i);
  });
});

describe("mission coverage", () => {
  it("gives every skill at least one real-world situation", () => {
    // Independence is judged on landings, and landings only happen where a
    // mission exists for the skill being trained. A skill with no situation is
    // therefore a user who can practise forever and still never reach
    // Maintaining, with no visible reason why. This guards the whole catalogue
    // rather than the handful that happened to be covered.
    const situationSkills = new Set<string>(SITUATIONS.map((situation) => situation.skillId));
    const covered = new Set<string>(SITUATIONS.map((situation) => situation.behaviour));
    const missing = SKILLS.filter((skill) => {
      if (situationSkills.has(skill.id)) return false;
      const behaviour = behaviourForSkill(skill.id);
      return !behaviour || !covered.has(behaviour);
    }).map((skill) => skill.id);
    expect(missing).toEqual([]);
  });

  it("keeps situations unique and pointed at real skills", () => {
    const ids = SITUATIONS.map((situation) => situation.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const situation of SITUATIONS) {
      expect(getSkill(situation.skillId), situation.id).toBeDefined();
      expect(situation.completionCriteria.length, situation.id).toBeGreaterThanOrEqual(2);
      expect(situation.contexts.length, situation.id).toBeGreaterThan(0);
    }
  });
});
