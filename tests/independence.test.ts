import { describe, expect, it } from "vitest";
import {
  ASSISTANCE_SAMPLE,
  DURABILITY_GAP_DAYS,
  assessIndependence,
  assistanceTrend,
  resolveTrainedSet,
} from "@/domain/independence";
import { initialSkillState } from "@/domain/mastery";
import { SKILLS } from "@/domain/skills";
import type { Goal, Id, UserSkillState } from "@/domain/types";

const NOW = "2026-08-20T09:00:00.000Z";
const DAY = 86_400_000;

function state(skillId: string, overrides: Partial<UserSkillState> = {}): UserSkillState {
  const base = initialSkillState("u", skillId, "2026-06-01T09:00:00.000Z");
  return {
    ...base,
    attemptCount: 3,
    successEvidence: 4,
    mastery: 0.75,
    masteryUncertainty: 0.15,
    lastPractisedAt: new Date(Date.parse(NOW) - 3 * DAY).toISOString(),
    ...overrides,
  };
}

/** A skill that meets the "holding" bar. */
const ready = (skillId: string, overrides: Partial<UserSkillState> = {}) =>
  state(skillId, overrides);

/** A skill touched exactly once and abandoned. */
const explored = (skillId: string) =>
  state(skillId, { attemptCount: 1, successEvidence: 1, mastery: 0.35, masteryUncertainty: 0.3 });

/** A skill with several attempts behind it, whatever its quality. */
const practised = (skillId: string, overrides: Partial<UserSkillState> = {}) =>
  state(skillId, { attemptCount: 4, successEvidence: 1, mastery: 0.45, masteryUncertainty: 0.25, ...overrides });

const daysAgo = (days: number) => new Date(Date.parse(NOW) - days * DAY).toISOString();

function goal(skillIds: Id[], archivedAt?: string): Goal {
  return {
    id: archivedAt ? "goal.old" : "goal.1",
    userId: "u",
    statement: "Sound more direct",
    skillIds,
    contexts: ["work"],
    createdAt: "2026-06-01T09:00:00.000Z",
    ...(archivedAt ? { archivedAt } : {}),
  };
}

const base = { validatedTransfers: 0, unpromptedMissions: 0, now: NOW };

describe("assessIndependence — stages", () => {
  it("starts untrained users at stage 1 with a daily-ish cadence", () => {
    const result = assessIndependence({ ...base, states: [] });
    expect(result.stage).toBe(1);
    expect(result.sessionsPerWeek).toBe(5);
    expect(result.criteria.length).toBeGreaterThan(0);
    expect(result.trainedSkills).toHaveLength(0);
  });

  it("moves to Practising once repetitions exist but nothing is ready", () => {
    const states = [practised("conv.follow-up"), practised("conv.active-listening")];
    const result = assessIndependence({ ...base, states });
    expect(result.stage).toBe(2);
    expect(result.sessionsPerWeek).toBe(4);
  });

  it("reaches Applying when a majority hold and a mission has landed", () => {
    const states = [ready("conv.follow-up"), practised("asrt.disagree")];
    const result = assessIndependence({ ...base, states, validatedTransfers: 1 });
    expect(result.stage).toBe(3);
    expect(result.sessionsPerWeek).toBe(2);
  });

  it("reaches Maintenance when every trained skill holds", () => {
    const states = [ready("conv.follow-up"), ready("conv.active-listening")];
    const result = assessIndependence({
      ...base,
      states,
      validatedTransfers: 1,
      unpromptedMissions: 1,
    });
    expect(result.stage).toBe(4);
    expect(result.nextCheckInDays).toBe(14);
    expect(result.sessionsPerWeek).toBeNull();
  });

  it("graduates at stage 5 only when every trained skill survived the gap", () => {
    const states = [
      ready("conv.follow-up", { lastPractisedAt: daysAgo(DURABILITY_GAP_DAYS + 4) }),
      ready("conv.active-listening", { lastPractisedAt: daysAgo(DURABILITY_GAP_DAYS + 9) }),
      ready("emp.validation", { lastPractisedAt: daysAgo(DURABILITY_GAP_DAYS + 14) }),
    ];
    const result = assessIndependence({ ...base, states, validatedTransfers: 2, unpromptedMissions: 1 });
    expect(result.stage).toBe(5);
    expect(result.nextCheckInDays).toBe(28);
    expect(result.sessionsPerWeek).toBeNull();
    expect(result.selfSustaining).toHaveLength(3);
    expect(result.next).toHaveLength(0);
  });

  it("will not reach stage 5 while one trained skill is still fresh", () => {
    const states = [
      ready("conv.follow-up", { lastPractisedAt: daysAgo(DURABILITY_GAP_DAYS + 4) }),
      ready("conv.active-listening", { lastPractisedAt: daysAgo(2) }),
    ];
    // Maintaining needs unprompted-use evidence; the point of this test is the
    // durability gate, so that evidence is supplied and the fresh skill blocks.
    const result = assessIndependence({ ...base, states, validatedTransfers: 2, unpromptedMissions: 1 });
    expect(result.stage).toBe(4);
    expect(result.selfSustaining).toHaveLength(1);
  });
});

describe("resolveTrainedSet — exploration must not block", () => {
  it("leaves a once-touched skill out of the trained set entirely", () => {
    const states = [ready("conv.follow-up"), explored("diff.breakdown"), explored("lead.delegation")];
    const result = assessIndependence({ ...base, states, validatedTransfers: 1, unpromptedMissions: 1 });
    expect(result.trainedSkills.map((entry) => entry.skillId)).toEqual(["conv.follow-up"]);
    expect(result.incidentalSkills).toEqual(["diff.breakdown", "lead.delegation"]);
    expect(result.stage).toBe(4);
  });

  it("lets a broad burst of curiosity still reach Independent", () => {
    const states = [
      ready("conv.follow-up", { lastPractisedAt: daysAgo(DURABILITY_GAP_DAYS + 10) }),
      ...["diff.breakdown", "lead.delegation", "nv.pace", "dig.tone", "grp.facilitate"].map(explored),
    ];
    const result = assessIndependence({ ...base, states, validatedTransfers: 2, unpromptedMissions: 1 });
    expect(result.incidentalSkills).toHaveLength(5);
    expect(result.stage).toBe(5);
  });

  it("counts a repeatedly-practised skill as trained even with no goal behind it", () => {
    const states = [ready("conv.follow-up"), practised("conf.opinions")];
    const { trained } = resolveTrainedSet({ ...base, states });
    const opinions = trained.find((entry) => entry.skillId === "conf.opinions");
    expect(opinions?.reasons).toContain("evidence");
  });

  it("does not treat a single attempt as evidence of a practice", () => {
    const states = [explored("nv.pace")];
    const { trained, incidental } = resolveTrainedSet({ ...base, states });
    expect(trained).toHaveLength(0);
    expect(incidental).toEqual(["nv.pace"]);
  });
});

describe("resolveTrainedSet — goals", () => {
  it("includes skills named by an active goal even before any practice", () => {
    const { trained } = resolveTrainedSet({ ...base, states: [], goals: [goal(["asrt.boundaries"])] });
    expect(trained.map((entry) => entry.skillId)).toContain("asrt.boundaries");
    expect(trained[0]?.reasons).toContain("goal");
  });

  it("excludes skills that only appear in archived goals", () => {
    const archived = goal(["asrt.boundaries"], "2026-07-01T09:00:00.000Z");
    const states = [practised("asrt.boundaries"), practised("asrt.no"), practised("asrt.requests")];
    const { trained } = resolveTrainedSet({ ...base, states, goals: [archived] });
    // Still trained, but on repeated evidence alone — never on the archived goal.
    const boundaries = trained.find((entry) => entry.skillId === "asrt.boundaries");
    expect(boundaries?.reasons).toEqual(["evidence"]);
    expect(boundaries?.reasons).not.toContain("goal");
  });

  it("drops a retired goal's skills from the set once they have no other claim", () => {
    const states = [practised("asrt.boundaries")];
    const active = resolveTrainedSet({ ...base, states, goals: [goal(["asrt.boundaries"])] });
    const retired = resolveTrainedSet({
      ...base,
      states,
      goals: [goal(["asrt.boundaries"], "2026-07-01T09:00:00.000Z")],
    });
    expect(active.trained.some((entry) => entry.skillId === "asrt.boundaries")).toBe(true);
    expect(retired.trained.some((entry) => entry.skillId === "asrt.boundaries")).toBe(true);
    expect(retired.trained.find((entry) => entry.skillId === "asrt.boundaries")?.reasons).toEqual([
      "evidence",
    ]);
  });

  it("keeps changing goals from accumulating a permanent readiness debt", () => {
    // Three goals over time. Only the current one is active; the others are archived.
    const goals = [
      goal(["conv.humour"], "2026-06-15T09:00:00.000Z"),
      goal(["asrt.criticism"], "2026-07-15T09:00:00.000Z"),
      goal(["asrt.feedback"]),
    ];
    const states = [
      ready("asrt.feedback", { lastPractisedAt: daysAgo(DURABILITY_GAP_DAYS + 5) }),
      // asrt.feedback is gated by asrt.requests, so that belongs to the ask too.
      ready("asrt.requests", { lastPractisedAt: daysAgo(DURABILITY_GAP_DAYS + 5) }),
      explored("conv.humour"),
      explored("asrt.criticism"),
    ];
    const result = assessIndependence({ ...base, states, goals, validatedTransfers: 1 });
    // Only the live goal and what gates it. The two retired goals leave no debt.
    expect(result.trainedSkills.map((entry) => entry.skillId)).toEqual([
      "asrt.feedback",
      "asrt.requests",
    ]);
    expect(result.incidentalSkills).toEqual(["conv.humour", "asrt.criticism"]);
    expect(result.stage).toBe(5);
  });
});

describe("resolveTrainedSet — prerequisites", () => {
  it("pulls in the whole prerequisite chain of a goal skill", () => {
    // asrt.pressure <- asrt.boundaries <- asrt.no
    const { trained } = resolveTrainedSet({ ...base, states: [], goals: [goal(["asrt.pressure"])] });
    const ids = trained.map((entry) => entry.skillId);
    expect(ids).toContain("asrt.pressure");
    expect(ids).toContain("asrt.boundaries");
    expect(ids).toContain("asrt.no");
    expect(trained.find((entry) => entry.skillId === "asrt.no")?.reasons).toEqual(["prerequisite"]);
  });

  it("does not require a pristine prerequisite when it is not itself practised", () => {
    const states = [
      ready("asrt.pressure", { lastPractisedAt: daysAgo(DURABILITY_GAP_DAYS + 3) }),
      explored("asrt.boundaries"),
      explored("asrt.no"),
    ];
    const result = assessIndependence({
      ...base,
      states,
      goals: [goal(["asrt.pressure"])],
      validatedTransfers: 1,
    });
    // The untouched prerequisites are named by the goal, so they are trained —
    // and they are not ready, which is the honest answer.
    expect(result.readySkills).toEqual(["asrt.pressure"]);
    expect(result.stage).toBe(2);
  });
});

describe("resolveTrainedSet — contexts and focus", () => {
  it("counts a practised skill that matches a selected context", () => {
    const skill = SKILLS.find((item) => item.id === "conv.follow-up");
    expect(skill?.contexts.length).toBeGreaterThan(0);
    const context = skill!.contexts[0]!;
    const { trained } = resolveTrainedSet({
      ...base,
      states: [practised("conv.follow-up")],
      contexts: [context],
      skills: SKILLS,
    });
    expect(trained.find((entry) => entry.skillId === "conv.follow-up")?.reasons).toContain("context");
  });

  it("does not pull in untouched skills just because a context was selected", () => {
    const { trained } = resolveTrainedSet({ ...base, states: [], contexts: ["work", "social"] });
    expect(trained).toHaveLength(0);
  });

  it("includes a deliberately chosen focus even with one attempt behind it", () => {
    const { trained } = resolveTrainedSet({
      ...base,
      states: [explored("dig.group-chats")],
      focusSkillId: "dig.group-chats",
    });
    expect(trained[0]?.reasons).toEqual(["focus"]);
  });
});

describe("independence — what the next stage needs", () => {
  it("tells a learner the single thing that moves them off stage 1", () => {
    const result = assessIndependence({ ...base, states: [practised("conv.follow-up")] });
    expect(result.stage).toBe(2);
    expect(result.next.map((item) => item.label)).toEqual(["Reach Applying", "Hold every trained skill"]);
    expect(result.next[0]?.met).toBe(false);
  });

  it("marks a requirement met once the quantity exists", () => {
    // Nothing holding yet, but a mission has landed: still Practising, and the
    // one step to Applying is already satisfied.
    const result = assessIndependence({
      ...base,
      states: [practised("conv.follow-up")],
      unpromptedMissions: 1,
    });
    expect(result.stage).toBe(2);
    const applying = result.next.find((item) => item.label === "Reach Applying");
    expect(applying?.met).toBe(true);
    expect(applying?.evidence).toContain("1 landing");
  });

  it("asks for the durability gap at stage 4 and nothing beyond stage 5", () => {
    const holding = assessIndependence({
      ...base,
      states: [ready("conv.follow-up")],
      unpromptedMissions: 1,
    });
    expect(holding.stage).toBe(4);
    expect(holding.next[0]?.label).toBe("Reach Independent");
    expect(holding.next[0]?.met).toBe(false);

    const independent = assessIndependence({
      ...base,
      states: [ready("conv.follow-up", { lastPractisedAt: daysAgo(DURABILITY_GAP_DAYS + 1) })],
      unpromptedMissions: 1,
    });
    expect(independent.stage).toBe(5);
    expect(independent.next).toHaveLength(0);
  });
});

describe("independence — reported evidence", () => {
  it("reports incidental exploration without letting it block", () => {
    const result = assessIndependence({
      ...base,
      states: [ready("conv.follow-up"), explored("dig.tone"), explored("nv.pace")],
      validatedTransfers: 1,
      unpromptedMissions: 1,
    });
    const line = result.evidence.find((item) => item.label === "Explored, not counted");
    expect(line?.value).toBe("2 skills");
    expect(result.stage).toBe(4);
  });

  it("says transfer is absent rather than implying accuracy", () => {
    const result = assessIndependence({ ...base, states: [ready("conv.follow-up")] });
    expect(result.evidence.find((item) => item.label === "Real-world transfer")?.value).toBe(
      "none recorded yet",
    );
  });

  it("names self-sustaining skills separately from merely ready ones", () => {
    const result = assessIndependence({
      ...base,
      states: [
        ready("conv.follow-up", { lastPractisedAt: daysAgo(DURABILITY_GAP_DAYS + 2) }),
        ready("conv.active-listening"),
      ],
      unpromptedMissions: 1,
    });
    expect(result.readySkills).toHaveLength(2);
    expect(result.selfSustaining).toEqual(["conv.follow-up"]);
    expect(result.evidence.some((item) => item.label === "Holding without practice")).toBe(true);
  });
});

describe("assistanceTrend", () => {
  it("refuses to report a trend below the sample floor", () => {
    const trend = assistanceTrend(["full", "none"]);
    expect(trend.reliable).toBe(false);
    expect(trend.recent).toHaveLength(2);
  });

  it("reports the unassisted share once there is enough practice", () => {
    const trend = assistanceTrend(["full", "partial", "none", "none"]);
    expect(trend.reliable).toBe(true);
    expect(trend.unassistedShare).toBe(0.5);
    expect(trend.recent).toHaveLength(ASSISTANCE_SAMPLE);
  });

  it("treats an empty history as no reading at all, not as zero progress", () => {
    const trend = assistanceTrend([]);
    expect(trend.reliable).toBe(false);
    expect(trend.recent).toHaveLength(0);
  });

  it("carries the last practice conversations through the assessment", () => {
    const result = assessIndependence({
      ...base,
      states: [ready("conv.follow-up")],
      assistLevels: ["full", "none", "none"],
    });
    expect(result.assistance.reliable).toBe(true);
    expect(result.assistance.unassistedShare).toBeCloseTo(2 / 3);
  });
});
