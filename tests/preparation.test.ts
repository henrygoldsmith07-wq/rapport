import { describe, expect, it } from "vitest";
import {
  activeUpcoming,
  analyseDescription,
  buildPreparationPlan,
  daysUntil,
  nextUpcoming,
  parseWhen,
  prepUrgency,
} from "@/domain/preparation";
import type { UpcomingSituation, SituationOutcome } from "@/domain/preparation";
import { realWorldLandingCount, situationLanded } from "@/domain/real-world-mission";
import { SKILLS, getSkill } from "@/domain/skills";
import { initialSkillState } from "@/domain/mastery";
import type { UserSkillState } from "@/domain/types";

// ---------------------------------------------------------------------------
// A deterministic classifier is only trustworthy if the determinism is pinned.
// These tests fix both halves: that the words a user actually types resolve to
// skills that exist, and that words which mean nothing are refused rather than
// matched to the nearest thing available.
// ---------------------------------------------------------------------------

const NOW = "2026-10-07T09:00:00.000Z";

function states(overrides: Partial<Record<string, { mastery: number; practised?: boolean }>> = {}): UserSkillState[] {
  const base = SKILLS.map((skill) => initialSkillState("u", skill.id, NOW));
  for (const [skillId, patch] of Object.entries(overrides)) {
    const state = base.find((item) => item.skillId === skillId);
    if (!state || !patch) continue;
    state.mastery = patch.mastery;
    if (patch.practised) state.lastPractisedAt = NOW;
  }
  return base;
}

function situation(patch: Partial<UpcomingSituation> = {}): UpcomingSituation {
  return {
    id: "upcoming:1",
    userId: "u",
    description: "I have a presentation next Thursday",
    happensOn: "2026-10-15",
    context: "work",
    skillIds: ["nv.vocal-clarity", "conf.groups"],
    createdAt: NOW,
    ...patch,
  };
}

describe("classifying what the user typed", () => {
  it("resolves a presentation onto real skills", () => {
    const analysis = analyseDescription("I have a presentation next Thursday");
    expect(analysis.matches.length).toBeGreaterThan(0);
    expect(analysis.context).toBe("work");
    expect(analysis.skillIds.length).toBeGreaterThan(0);
    for (const id of analysis.skillIds) expect(getSkill(id)).toBeDefined();
  });

  it("reads the room from the words, not from a default", () => {
    expect(analyseDescription("dinner party with friends").context).toBe("social");
    expect(analyseDescription("ask my teacher for an extension").context).toBe("study");
    expect(analyseDescription("send a message to my landlord").context).toBe("online");
  });

  it("refuses to invent skills from words that mean nothing", () => {
    // The tempting failure is to match *something* so the screen is never empty.
    // A confident wrong answer is worse than an honest question, because it
    // trains the user to distrust every plan the app produces.
    const analysis = analyseDescription("zzzz qqqq wwww");
    expect(analysis.matches).toHaveLength(0);
    expect(analysis.skillIds).toHaveLength(0);
    expect(analysis.context).toBeNull();
  });

  it("is deterministic — same words, same plan, every time", () => {
    const first = analyseDescription("difficult conversation with my manager");
    const second = analyseDescription("difficult conversation with my manager");
    expect(second.skillIds).toEqual(first.skillIds);
    expect(second.context).toBe(first.context);
  });

  it("is case- and punctuation-insensitive", () => {
    const loud = analyseDescription("PRESENTATION! At WORK.");
    const quiet = analyseDescription("presentation at work");
    expect(loud.skillIds).toEqual(quiet.skillIds);
  });

  it("never emits a skill id that is not in the catalogue", () => {
    const phrases = [
      "I have a presentation next Thursday",
      "job interview",
      "say no to my brother",
      "give feedback to my team",
      "meet new people at a party",
      "apologise to my mum",
      "lead the meeting",
      "message her back",
    ];
    for (const phrase of phrases) {
      for (const id of analyseDescription(phrase).skillIds) {
        expect(getSkill(id)).toBeDefined();
      }
    }
  });
});

describe("parsing when it happens", () => {
  const now = new Date(2026, 9, 7); // Wednesday 7 October 2026

  it("parses explicit dates verbatim", () => {
    expect(parseWhen("2026-12-25", now)).toBe("2026-12-25");
  });

  it("parses tomorrow and today", () => {
    expect(parseWhen("tomorrow", now)).toBe("2026-10-08");
    expect(parseWhen("today", now)).toBe("2026-10-07");
  });

  it("parses day and week offsets", () => {
    expect(parseWhen("in 3 days", now)).toBe("2026-10-10");
    expect(parseWhen("in two weeks", now)).toBe("2026-10-21");
  });

  it("reads a weekday as the coming one", () => {
    expect(parseWhen("on friday", now)).toBe("2026-10-09");
  });

  it("honours 'next' when the same weekday is still ahead", () => {
    // Said on a Wednesday, "next Thursday" is not tomorrow. If it were, the word
    // "next" would do nothing, and the user would prepare a day late.
    expect(parseWhen("next Thursday", now)).toBe("2026-10-15");
  });

  it("returns null rather than guessing a date", () => {
    expect(parseWhen("soon", now)).toBeNull();
    expect(parseWhen("", now)).toBeNull();
  });

  it("counts whole days between local dates", () => {
    expect(daysUntil("2026-10-08", "2026-10-07")).toBe(1);
    expect(daysUntil("2026-10-07", "2026-10-08")).toBe(-1);
    expect(daysUntil("not-a-date", "2026-10-07")).toBe(0);
  });
});

describe("sizing the plan to the time available", () => {
  it("buckets runway into three levels", () => {
    expect(prepUrgency(0)).toBe("imminent");
    expect(prepUrgency(1)).toBe("imminent");
    expect(prepUrgency(4)).toBe("soon");
    expect(prepUrgency(5)).toBe("comfortable");
  });

  it("gives an event tomorrow fewer things to do than one a fortnight away", () => {
    const base = { skillIds: ["nv.vocal-clarity", "nv.pace", "nv.eye-contact", "conf.groups"] };
    const long = buildPreparationPlan({
      situation: situation({ ...base, happensOn: "2026-10-21" }),
      states: states(),
      today: "2026-10-07",
    });
    // The night before: the same skills, but not four lessons.
    const short = buildPreparationPlan({
      situation: situation({ ...base, happensOn: "2026-10-08" }),
      states: states(),
      today: "2026-10-07",
    });

    const actionable = (plan: typeof long) => plan.steps.filter((step) => step.minutes > 0).length;
    expect(actionable(short)).toBeLessThan(actionable(long));
  });

  it("says what it dropped instead of pretending the plan is complete", () => {
    const plan = buildPreparationPlan({
      situation: situation({ skillIds: ["nv.vocal-clarity", "nv.pace", "nv.eye-contact", "conf.groups"], happensOn: "2026-10-08" }),
      states: states(),
      today: "2026-10-07",
    });
    const admission = plan.steps.find((step) => step.id === "out-of-time");
    expect(admission).toBeDefined();
    expect(admission?.rationale).toMatch(/time/i);
  });

  it("treats a practised skill as an asset rather than a project", () => {
    const plan = buildPreparationPlan({
      situation: situation({ skillIds: ["conf.groups"], happensOn: "2026-10-21" }),
      states: states({ "conf.groups": { mastery: 0.8, practised: true } }),
      today: "2026-10-07",
    });
    const focus = plan.focusSkills.find((item) => item.skill.id === "conf.groups");
    expect(focus?.mastery).toBe(0.8);
    expect(plan.steps.some((step) => step.id === "asset-conf.groups")).toBe(true);
    expect(plan.steps.some((step) => step.id === "lesson-conf.groups")).toBe(false);
  });

  it("gives an unmeasured skill a lesson, not a rehearsal", () => {
    const plan = buildPreparationPlan({
      situation: situation({ skillIds: ["nv.pace"], happensOn: "2026-10-21" }),
      states: states(),
      today: "2026-10-07",
    });
    const focus = plan.focusSkills.find((item) => item.skill.id === "nv.pace");
    expect(focus?.mastery).toBeNull();
    expect(plan.steps.some((step) => step.id === "lesson-nv.pace")).toBe(true);
  });

  it("always ends on the real thing", () => {
    const plan = buildPreparationPlan({ situation: situation(), states: states(), today: "2026-10-07" });
    expect(plan.steps.at(-1)?.id).toBe("the-real-thing");
  });

  it("still produces a plan when nothing matched", () => {
    const plan = buildPreparationPlan({
      situation: situation({ skillIds: [], description: "something" }),
      states: states(),
      today: "2026-10-07",
    });
    expect(plan.focusSkills.length).toBeGreaterThan(0);
    expect(plan.steps.length).toBeGreaterThan(0);
  });

  it("defines success as doing the behaviour, not as their reaction", () => {
    const plan = buildPreparationPlan({ situation: situation(), states: states(), today: "2026-10-07" });
    expect(plan.successDefinition).toMatch(/in the moment/i);
    expect(plan.successDefinition).toMatch(/not the pass mark/i);
  });
});

describe("tracking situations over time", () => {
  it("lists unresolved situations soonest first", () => {
    const list = [
      situation({ id: "b", happensOn: "2026-10-20" }),
      situation({ id: "a", happensOn: "2026-10-10" }),
      situation({ id: "c", happensOn: "2026-10-15", resolvedAt: NOW }),
    ];
    expect(activeUpcoming(list).map((item) => item.id)).toEqual(["a", "b"]);
  });

  it("surfaces the nearest one on Today", () => {
    const list = [situation({ id: "b", happensOn: "2026-10-20" }), situation({ id: "a", happensOn: "2026-10-10" })];
    expect(nextUpcoming(list)?.id).toBe("a");
    expect(nextUpcoming([])).toBeNull();
  });

  it("stops surfacing a situation once it has been recorded", () => {
    const done = situation({ resolvedAt: NOW, outcome: { usedTheSkills: "yes", notes: "", recordedAt: NOW } });
    expect(nextUpcoming([done])).toBeNull();
  });
});

describe("recording the outcome", () => {
  it("accepts 'it did not come up' as a complete answer", () => {
    const outcome = { usedTheSkills: "no" as const, notes: "", recordedAt: NOW };
    const closed = { ...situation(), resolvedAt: NOW, outcome };
    expect(closed.outcome?.usedTheSkills).toBe("no");
    expect(nextUpcoming([closed])).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// A prepared situation is a real conversation, so it earns real-world credit —
// but only by clearing the same bar a mission clears. These tests exist to stop
// the count drifting upward on optimism, which is the failure mode that would
// make every downstream "you are becoming independent" claim worthless.
// ---------------------------------------------------------------------------

describe("whether a situation landed", () => {
  const resolved = (outcome: Partial<SituationOutcome>) =>
    situation({
      resolvedAt: NOW,
      outcome: { usedTheSkills: "yes", notes: "", recordedAt: NOW, ...outcome } as SituationOutcome,
    });

  it("counts a situation handled without much difficulty", () => {
    expect(situationLanded(resolved({ difficulty: 2 }))).toBe(true);
  });

  it("counts partial use — the bar is that it happened, not that it was perfect", () => {
    expect(situationLanded(resolved({ usedTheSkills: "partly", difficulty: 3 }))).toBe(true);
  });

  it("does not count a moment the user got through but rated as hard", () => {
    expect(situationLanded(resolved({ difficulty: 4 }))).toBe(false);
    expect(situationLanded(resolved({ difficulty: 5 }))).toBe(false);
  });

  it("does not count 'I did it' when no difficulty was given", () => {
    // The one-tap answer cannot tell a landing from a survival. Assuming the
    // kind reading is exactly how this number stops meaning anything.
    expect(situationLanded(resolved({}))).toBe(false);
  });

  it("does not count a situation where the behaviours were never used", () => {
    expect(situationLanded(resolved({ usedTheSkills: "no", difficulty: 2 }))).toBe(false);
    expect(situationLanded(resolved({ usedTheSkills: "not-needed", difficulty: 2 }))).toBe(false);
  });

  it("does not count an unresolved situation", () => {
    expect(situationLanded(situation())).toBe(false);
  });

  it("adds situations to the real-world landing count", () => {
    const landed = resolved({ difficulty: 2 });
    const hard = resolved({ difficulty: 5 });
    expect(realWorldLandingCount([], [], [landed])).toBe(1);
    expect(realWorldLandingCount([], [], [landed, hard])).toBe(1);
    expect(realWorldLandingCount([], [], [])).toBe(0);
  });

  it("leaves the mission count untouched when no situations are passed", () => {
    // Backwards compatibility: existing callers pass two arguments and must keep
    // getting exactly the number they got before.
    expect(realWorldLandingCount([], [])).toBe(0);
  });
});
