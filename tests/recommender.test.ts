import { describe, expect, it } from "vitest";
import { nextDifficulty, recommend, selectDailyFocus, suggestedAssistLevel } from "@/domain/recommender";
import type { RecommendationInput } from "@/domain/recommender";
import { initialSkillState } from "@/domain/mastery";
import { SKILLS } from "@/domain/skills";
import { DEFAULT_PREFERENCE } from "@/data/repository";
import type { Goal, Preference, UserSkillState } from "@/domain/types";
import type { UpcomingSituation } from "@/domain/preparation";

const NOW = "2026-03-01T09:00:00.000Z";
const daysAgo = (n: number) => new Date(Date.parse(NOW) - n * 86_400_000).toISOString();

const preference: Preference = { ...DEFAULT_PREFERENCE, userId: "u", updatedAt: NOW };

function states(overrides: Partial<UserSkillState> & { skillId: string }[] | Record<string, Partial<UserSkillState>> = {}): UserSkillState[] {
  const patches = overrides as Record<string, Partial<UserSkillState>>;
  return SKILLS.map((skill) => ({ ...initialSkillState("u", skill.id, NOW), ...(patches[skill.id] ?? {}) }));
}

function input(overrides: Partial<RecommendationInput> = {}): RecommendationInput {
  return {
    states: states(),
    goals: [],
    preference,
    focusHistory: [],
    recentEvidence: [],
    now: NOW,
    ...overrides,
  };
}

const goal = (skillIds: string[]): Goal => ({
  id: "g1",
  userId: "u",
  statement: "Speak up more",
  skillIds,
  contexts: ["work"],
  createdAt: NOW,
});

describe("recommendation engine", () => {
  it("ranks goal-aligned skills above unrelated ones", () => {
    const result = recommend(input({ goals: [goal(["conf.groups"])] }), 8);
    const goalRank = result.findIndex((item) => item.skillId === "conf.groups");
    expect(goalRank).toBeGreaterThanOrEqual(0);
    expect(goalRank).toBeLessThan(4);
  });

  it("explains every recommendation in a sentence", () => {
    for (const item of recommend(input(), 5)) {
      expect(item.reason.length).toBeGreaterThan(15);
      expect(item.factors.length).toBeGreaterThan(5);
    }
  });

  it("exposes the factor breakdown so the choice can be audited", () => {
    const [top] = recommend(input({ goals: [goal(["asrt.no"])] }), 1);
    const keys = top?.factors.map((factor) => factor.key) ?? [];
    expect(keys).toContain("goalAlignment");
    expect(keys).toContain("prerequisite");
    expect(keys).toContain("fatigue");
    for (const factor of top?.factors ?? []) expect(factor.note.length).toBeGreaterThan(5);
  });

  it("routes to an unmet prerequisite rather than the blocked goal skill", () => {
    // Someone who wants conflict resolution but cannot yet disagree at all.
    const blocked = states({
      "asrt.disagree": { mastery: 0.1, confidence: 0.1 },
      "conf.opinions": { mastery: 0.1, confidence: 0.1 },
    });
    const result = recommend(input({ states: blocked, goals: [goal(["diff.conflict"])] }), 10);
    const ranked = result.map((item) => item.skillId);
    expect(ranked).toContain("asrt.disagree");
    expect(ranked.indexOf("asrt.disagree")).toBeLessThan(ranked.indexOf("diff.conflict"));
  });

  it("applies only mild prerequisite pressure when a prerequisite is nearly met", () => {
    // A shortfall of a few points is not a reason to redirect someone's week.
    const nearlyReady = states({ "asrt.disagree": { mastery: 0.43, confidence: 0.5 } });
    const [item] = recommend(input({ states: nearlyReady, goals: [goal(["diff.conflict"])] }), 60)
      .filter((entry) => entry.skillId === "asrt.disagree");
    const pressure = item?.factors.find((factor) => factor.key === "prerequisite")?.value ?? 1;
    expect(pressure).toBeLessThan(0.2);
  });

  it("de-prioritises a skill that has been the focus repeatedly this week", () => {
    const withoutFatigue = recommend(input({ goals: [goal(["conf.groups"])] }), 10);
    const withFatigue = recommend(
      input({
        goals: [goal(["conf.groups"])],
        focusHistory: [
          { skillId: "conf.groups", date: "2026-02-24" },
          { skillId: "conf.groups", date: "2026-02-26" },
          { skillId: "conf.groups", date: "2026-02-27" },
          { skillId: "conf.groups", date: "2026-02-28" },
        ],
      }),
      10,
    );
    const before = withoutFatigue.find((item) => item.skillId === "conf.groups")?.score ?? 0;
    const after = withFatigue.find((item) => item.skillId === "conf.groups")?.score ?? 0;
    expect(after).toBeLessThan(before);
  });

  it("surfaces skills that have gone stale", () => {
    const stale = states({
      "conv.follow-up": { attemptCount: 5, mastery: 0.6, lastPractisedAt: daysAgo(60), successEvidence: 3 },
    });
    const result = recommend(input({ states: stale }), 10);
    const item = result.find((entry) => entry.skillId === "conv.follow-up");
    const spacing = item?.factors.find((factor) => factor.key === "spacing");
    expect(spacing?.value ?? 0).toBeGreaterThan(0.4);
  });

  it("rewards a confidence gap — competent but uncomfortable is the trainable case", () => {
    const gapped = states({
      "asrt.no": { attemptCount: 6, mastery: 0.7, confidence: 0.35, lastPractisedAt: daysAgo(3) },
    });
    const [item] = recommend(input({ states: gapped }), 40).filter((entry) => entry.skillId === "asrt.no");
    const factor = item?.factors.find((entry) => entry.key === "confidenceGap");
    expect(factor?.value ?? 0).toBeGreaterThan(0.3);
  });

  it("defers to a fresh user correction that says a skill is fine", () => {
    const corrected = states({
      "conv.start": { mastery: 0.8, confidence: 0.8, userAssertedAt: daysAgo(2), attemptCount: 2 },
    });
    const withCorrection = recommend(input({ states: corrected, goals: [goal(["conv.start"])] }), 40)
      .find((item) => item.skillId === "conv.start")?.score ?? 0;
    const withoutCorrection = recommend(
      input({ states: states({ "conv.start": { mastery: 0.8, confidence: 0.8, attemptCount: 2 } }), goals: [goal(["conv.start"])] }),
      40,
    ).find((item) => item.skillId === "conv.start")?.score ?? 0;
    expect(withCorrection).toBeLessThan(withoutCorrection);
  });

  it("always returns a focus, even with a blank profile", () => {
    expect(selectDailyFocus(input())).not.toBeNull();
  });

  it("is deterministic for identical inputs", () => {
    expect(recommend(input(), 5)).toEqual(recommend(input(), 5));
  });

  it("explains a skill using the weights it was actually scored with, not the defaults", () => {
    // The ablation benchmark scores with overridden weights. The sentence must
    // describe that run: with every weight zeroed, no factor contributed, so the
    // reason must not name a factor as though it had driven the choice.
    const goals = [goal(["conf.groups"])];
    const defaultReason = recommend(input({ goals }), 1)[0]?.reason ?? "";
    const ablatedReason = recommend(input({ goals }), 1, {
      goalAlignment: 0,
      weakness: 0,
      prerequisite: 0,
      spacing: 0,
      confidenceGap: 0,
      variety: 0,
      challengeFit: 0,
      recentProgress: 0,
      contextRelevance: 0,
      fatigue: 0,
      upcomingSituation: 0,
    })[0]?.reason ?? "";

    expect(defaultReason).not.toBe(ablatedReason);
    // With every weight at zero nothing positive contributed, so the only honest
    // sentence is the variety fallback.
    expect(ablatedReason).toContain("keeps your training varied");
  });

  it("says when a skill is being held back by a fresh correction", () => {
    const corrected = states({
      "conv.start": { mastery: 0.8, confidence: 0.8, userAssertedAt: daysAgo(2), attemptCount: 2 },
    });
    const item = recommend(input({ states: corrected, goals: [goal(["conv.start"])] }), 100).find(
      (entry) => entry.skillId === "conv.start",
    );
    expect(item?.reason).toContain("held back because");
    expect(item?.reason).toContain("you marked this as one you are fine at");
  });

  it("does not claim a brake when none is active", () => {
    // A blank profile has no correction and no focus history, so no brake is
    // active and no recommendation may claim one.
    for (const item of recommend(input(), 8)) {
      expect(item.reason).not.toContain("held back because");
    }
  });
});

describe("upcoming situation runway", () => {
  // A skill the user has a near-term situation for is given a bounded nudge, not
  // an automatic top slot — the other factors still gate it.
  it("ranks a soon situation's skill above an equally weak unrelated skill", () => {
    const soonSituation: UpcomingSituation = {
      id: "sit-1",
      userId: "u",
      description: "group conversation",
      happensOn: "2026-03-03",
      context: "social",
      skillIds: ["conf.groups"],
      createdAt: NOW,
    };
    const withSituation = input({ upcomingSituations: [soonSituation] });
    const base = input();
    const ranked = recommend(withSituation, 10);
    const baseRanked = recommend(base, 10);

    // With a situation two days out, the skill the user said they need is
    // brought into the top slot; without it, it does not appear in the top 10.
    expect(ranked.findIndex((r) => r.skillId === "conf.groups")).toBe(0);
    expect(baseRanked.findIndex((r) => r.skillId === "conf.groups")).toBe(-1);
  });

  it("does not move a skill when it has no upcoming situation (default input)", () => {
    const withFactor = recommend(input(), 10);
    // without upcomingSituations the upcomingSituation factor is 0 for every skill
    const withExplicit = recommend({ ...input(), upcomingSituations: [] }, 10);
    expect(withFactor).toEqual(withExplicit);
  });

  it("reports the situation nudge as a factor on matching skills only", () => {
    const ranked = recommend(
      input({
        upcomingSituations: [
          {
            id: "sit-1",
            userId: "u",
            description: "group conversation",
            happensOn: "2026-03-02",
            context: "social",
            skillIds: ["conf.groups"],
            createdAt: NOW,
          },
        ],
      }),
      10,
    );
    const targeted = ranked.find((r) => r.skillId === "conf.groups")?.factors;
    const other = ranked.find((r) => r.skillId !== "conf.groups")?.factors;
    expect(targeted?.some((f) => f.key === "upcomingSituation" && f.value > 0)).toBe(true);
    expect(other?.every((f) => f.key !== "upcomingSituation" || f.value === 0)).toBe(true);
  });

  it("propagates a situation's urgency one level to unmet prerequisites", () => {
    // conf.groups builds on conf.opinions (minMastery 0.35). An imminent
    // situation that needs groups should raise pressure on a weak opinions
    // base — you cannot speak up in Thursday's meeting from nothing to say.
    const lowOpinions = { "conf.opinions": { mastery: 0.1, masteryUncertainty: 0.2 } };
    const withSituation = input({
      states: states(lowOpinions),
      upcomingSituations: [
        {
          id: "sit-1",
          userId: "u",
          description: "team meeting on Thursday",
          happensOn: "2026-03-02",
          context: "work",
          skillIds: ["conf.groups"],
          createdAt: NOW,
        },
      ],
    });
    const without = input({ states: states(lowOpinions) });

    const pressured = recommend(withSituation, 100)
      .find((r) => r.skillId === "conf.opinions")
      ?.factors.find((f) => f.key === "prerequisite");
    const baseline = recommend(without, 100)
      .find((r) => r.skillId === "conf.opinions")
      ?.factors.find((f) => f.key === "prerequisite");

    expect(baseline?.value ?? 0).toBe(0);
    expect(pressured?.value ?? 0).toBeGreaterThan(0);
    expect(pressured?.note).toMatch(/groups/i);
  });

  it("cannot lift an already-mastered skill above a weak overdue one", () => {
    // The invariant three comments in recommender.ts assert: urgency is a
    // tie-breaker, never an override of competence. `upcomingSituation` carries
    // the largest positive weight in the table (1.35 against weakness 0.90 and
    // spacing 0.85), so without a gate an imminent event outranks a genuinely
    // weak, long-overdue skill — measured, not assumed. The gate scales the
    // nudge by the skill's remaining room, so a mastered skill gets none.
    const mastered = {
      "conv.start": { mastery: 1, masteryUncertainty: 0.06, lastPractisedAt: daysAgo(1) },
      "conf.groups": { mastery: 0, masteryUncertainty: 0.3, lastPractisedAt: daysAgo(120) },
    };
    const ranked = recommend(
      input({
        states: states(mastered),
        upcomingSituations: [
          {
            id: "sit-1",
            userId: "u",
            description: "a presentation tomorrow",
            happensOn: "2026-03-02",
            context: "work",
            skillIds: ["conv.start"],
            createdAt: NOW,
          },
        ],
      }),
      100,
    );

    const weakIndex = ranked.findIndex((r) => r.skillId === "conf.groups");
    const masteredIndex = ranked.findIndex((r) => r.skillId === "conv.start");
    expect(weakIndex).toBeGreaterThanOrEqual(0);
    expect(masteredIndex).toBeGreaterThanOrEqual(0);
    expect(weakIndex).toBeLessThan(masteredIndex);
  });

  it("still gives an imminent event the full nudge on a skill with room to improve", () => {
    // The gate must not neuter the factor for the case it exists for: a weak
    // skill the user needs soon still gets the strongest available nudge.
    const ranked = recommend(
      input({
        states: states({ "conf.groups": { mastery: 0.05, masteryUncertainty: 0.3 } }),
        upcomingSituations: [
          {
            id: "sit-1",
            userId: "u",
            description: "team meeting tomorrow",
            happensOn: "2026-03-02",
            context: "work",
            skillIds: ["conf.groups"],
            createdAt: NOW,
          },
        ],
      }),
      100,
    );
    const factor = ranked
      .find((r) => r.skillId === "conf.groups")
      ?.factors.find((f) => f.key === "upcomingSituation");
    expect(factor?.value ?? 0).toBeGreaterThan(0.9);
  });
});

describe("today's declared context", () => {
  // dig.invitations fits social/online; lead.initiative fits work/study.
  it("narrows context relevance to the declared room", () => {
    const social = recommend(input({ context: "social" }), 100);
    const work = recommend(input({ context: "work" }), 100);
    const relevance = (ranked: typeof social, skillId: string) =>
      ranked.find((r) => r.skillId === skillId)?.factors.find((f) => f.key === "contextRelevance");

    expect(relevance(social, "dig.invitations")?.value).toBe(1);
    expect(relevance(work, "dig.invitations")?.value).toBe(0.2);
    expect(relevance(work, "lead.initiative")?.value).toBe(1);
    expect(relevance(social, "lead.initiative")?.value).toBe(0.2);
  });

  it("falls back to every chosen context when none is declared", () => {
    // The default preference contexts are ["social", "work"], so both match.
    const ranked = recommend(input(), 100);
    for (const skillId of ["dig.invitations", "lead.initiative"]) {
      expect(relevanceOf(ranked, skillId)).toBe(1);
    }
  });
});

function relevanceOf(ranked: ReturnType<typeof recommend>, skillId: string): number | undefined {
  return ranked.find((r) => r.skillId === skillId)?.factors.find((f) => f.key === "contextRelevance")?.value;
}

describe("difficulty and assistance", () => {
  it("steps difficulty up after a good run and down after a bad one", () => {
    const base = { ...initialSkillState("u", "conv.start", NOW), difficultyTolerance: 3 };
    expect(nextDifficulty(base, [0.9, 0.85])).toBe(4);
    expect(nextDifficulty(base, [0.2, 0.3])).toBe(2);
    expect(nextDifficulty(base, [])).toBe(3);
  });

  it("never jumps more than one level", () => {
    const base = { ...initialSkillState("u", "conv.start", NOW), difficultyTolerance: 2 };
    expect(nextDifficulty(base, [1, 1, 1])).toBeLessThanOrEqual(3);
  });

  it("withdraws assistance as competence rises", () => {
    const state = initialSkillState("u", "conv.start", NOW);
    expect(suggestedAssistLevel({ ...state, attemptCount: 0 })).toBe("full");
    expect(suggestedAssistLevel({ ...state, attemptCount: 4, mastery: 0.45 })).toBe("partial");
    expect(suggestedAssistLevel({ ...state, attemptCount: 8, mastery: 0.65 })).toBe("minimal");
    expect(suggestedAssistLevel({ ...state, attemptCount: 12, mastery: 0.85 })).toBe("none");
  });
});
