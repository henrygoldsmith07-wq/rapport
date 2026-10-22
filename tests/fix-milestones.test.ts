import { describe, expect, it } from "vitest";
import { MILESTONES, buildContext } from "@/domain/gamification";
import { recomputeStates } from "@/domain/events";
import type { DomainEvent } from "@/domain/events";
import type { MilestoneContext } from "@/domain/gamification";
import type { AssistLevel, Experiment, ExperimentObservation, UserSkillState } from "@/domain/types";

// Two milestones name something the log cannot support:
//
//   "Practised without prompts" — a practice conversation with assistance off.
//   "Ran an experiment" — a self-experiment with a result to review.
//
// Both used to fire on records that carried no evidence of the thing they
// named: the practice event said nothing about assistance, and the experiment
// table was never consulted at all.

const NOW = "2026-03-09T09:00:00.000Z";

function milestone(key: string) {
  const found = MILESTONES.find((item) => item.key === key);
  if (!found) throw new Error(`No milestone with key ${key}`);
  return found;
}

/**
 * `buildContext` with the experiment inputs it grew.
 *
 * Typed out here so this file compiles against the milestone context as it
 * stands, whether or not the context carries experiments yet.
 */
const buildMilestoneContext: (
  states: UserSkillState[],
  events: DomainEvent[],
  timezoneOffsetMinutes?: number,
  inputs?: { experiments?: Experiment[]; observations?: ExperimentObservation[] },
) => MilestoneContext = buildContext;

/** A practice conversation that went well and was hard. */
function practiceConversation(assistLevel?: AssistLevel): DomainEvent {
  return {
    kind: "simulation-evaluated",
    at: NOW,
    simulationId: "sim.1",
    skillIds: ["conv.follow-up"],
    performance: 0.8,
    difficulty: 5,
    reliability: 0.9,
    behaviours: [],
    ...(assistLevel === undefined ? {} : { assistLevel }),
  } as DomainEvent;
}

/** A real-world attempt — the kind of thing the app counts as transfer. */
function realWorldAttempt(index: number): DomainEvent {
  return {
    kind: "challenge-attempted",
    at: NOW,
    attemptId: `a${index}`,
    skillId: "conv.follow-up",
    outcome: "yes",
    difficulty: 3,
    performance: 0.8,
    reliability: 0.9,
  };
}

const sessionCompleted: DomainEvent = {
  kind: "session-completed",
  at: NOW,
  sessionId: "sess.1",
  focusSkillId: "conv.follow-up",
};

function experiment(id = "exp.1"): Experiment {
  return {
    id,
    userId: "u",
    question: "Does asking one extra follow-up make conversations easier to keep going?",
    plan: "Ask one extra genuine follow-up where it fits naturally.",
    measure: "conversation-flow",
    skillIds: ["conv.follow-up"],
    targetObservations: 10,
    startedAt: NOW,
  };
}

function observation(experimentId: string, index = 1): ExperimentObservation {
  return { id: `o${index}`, experimentId, applied: true, value: 4, createdAt: NOW };
}

describe("milestone: practised without prompts", () => {
  it("does not award it for a practice conversation that had prompts on", () => {
    // The milestone says "assistance turned off". A conversation run with
    // full assistance is the opposite of that, and the score says nothing
    // about which one happened.
    const context = buildMilestoneContext([], [practiceConversation("full")], 0);

    expect(milestone("unassisted").test(context)).toBe(false);
  });

  it("does not award it for a practice conversation with partial assistance", () => {
    const context = buildMilestoneContext([], [practiceConversation("partial")], 0);

    expect(milestone("unassisted").test(context)).toBe(false);
  });

  it("awards it when the practice conversation had assistance turned off", () => {
    const context = buildMilestoneContext([], [practiceConversation("none")], 0);

    expect(milestone("unassisted").test(context)).toBe(true);
  });

  it("does not award it for a log that says nothing about assistance", () => {
    // A log written before the assistance level was recorded cannot support
    // the claim, so the milestone stays locked for that history rather than
    // being awarded on a guess.
    const context = buildMilestoneContext([], [practiceConversation()], 0);

    expect(milestone("unassisted").test(context)).toBe(false);
  });

  it("still replays a log that predates the assistance level", () => {
    const states = recomputeStates("u", [practiceConversation()], NOW);

    expect(states.length).toBeGreaterThan(0);
  });

  it("still requires the conversation to have gone well and been hard", () => {
    const easy = { ...practiceConversation("none"), difficulty: 2 } as DomainEvent;
    const weak = { ...practiceConversation("none"), performance: 0.4 } as DomainEvent;

    expect(milestone("unassisted").test(buildMilestoneContext([], [easy], 0))).toBe(false);
    expect(milestone("unassisted").test(buildMilestoneContext([], [weak], 0))).toBe(false);
  });
});

describe("milestone: ran an experiment", () => {
  const practised = [sessionCompleted, realWorldAttempt(1), realWorldAttempt(2), realWorldAttempt(3)];

  it("does not award it to someone who never opened the experiments tab", () => {
    // One session, three real-world attempts, and no experiment at all: the
    // milestone claims a self-experiment was run and reviewed, and nothing in
    // this history says so.
    const context = buildMilestoneContext([], practised, 0);

    expect(milestone("own-experiment").test(context)).toBe(false);
  });

  it("does not award it for an experiment with nothing recorded against it", () => {
    const started = experiment();

    const context = buildMilestoneContext([], practised, 0, {
      experiments: [started],
      observations: [],
    });

    expect(milestone("own-experiment").test(context)).toBe(false);
  });

  it("awards it once an experiment has recorded observations", () => {
    const started = experiment();

    const context = buildMilestoneContext([], practised, 0, {
      experiments: [started],
      observations: [observation(started.id)],
    });

    expect(milestone("own-experiment").test(context)).toBe(true);
  });

  it("does not award it for observations recorded against no experiment", () => {
    const started = experiment();

    const context = buildMilestoneContext([], practised, 0, {
      experiments: [],
      observations: [observation(started.id)],
    });

    expect(milestone("own-experiment").test(context)).toBe(false);
  });
});
