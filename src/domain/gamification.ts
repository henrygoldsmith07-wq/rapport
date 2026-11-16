import { stateFor } from "./mastery";
import { localDateFrom } from "./scheduling";
import { DOMAIN_LABELS, getSkill } from "./skills";
import type { DomainEvent } from "./events";
import type { Achievement, Experiment, ExperimentObservation, Id, IsoInstant, UserSkillState } from "./types";

// ---------------------------------------------------------------------------
// Restrained gamification.
//
// Rules this module is built to enforce:
//
//  * Nothing is ever lost. There is no streak that breaks, no decay of points,
//    no "you've lost your progress". A missed day is a missed day.
//  * Milestones are tied to behaviour that indicates real transfer — real-world
//    attempts, skills used in more than one context — rather than to time spent
//    in the app. Nothing here rewards opening it.
//  * There is no leaderboard and no social comparison, because the product's
//    entire premise is that other people's reactions are not the measure.
//
// The streak below counts, but is described as a rhythm and is never used as a
// loss-framed prompt. `streakMessage` deliberately has no downside branch.
// ---------------------------------------------------------------------------

export interface MilestoneDefinition {
  key: string;
  label: string;
  description: string;
  /** Evaluated against the user's whole history. */
  test: (context: MilestoneContext) => boolean;
}

export interface MilestoneContext {
  states: UserSkillState[];
  events: DomainEvent[];
  realWorldAttempts: number;
  completedChallenges: number;
  simulations: number;
  distinctSkills: number;
  distinctDomains: number;
  activeDays: number;
  /** Experiments the user has started. Not events: they live in their own table. */
  experiments: Experiment[];
  /** The occasions recorded against those experiments. */
  observations: ExperimentObservation[];
}

export const MILESTONES: MilestoneDefinition[] = [
  {
    key: "first-real-world",
    label: "First real attempt",
    description: "You took something out of the app and into a real conversation.",
    test: (c) => c.completedChallenges >= 1,
  },
  {
    key: "five-real-world",
    label: "Five real attempts",
    description: "Five challenges completed outside the app.",
    test: (c) => c.completedChallenges >= 5,
  },
  {
    key: "twenty-real-world",
    label: "Twenty real attempts",
    // The original wording here claimed this is "where transfer usually starts
    // showing up". Rapport has no corpus showing twenty is a threshold, and the
    // milestone fires on a count alone. So it says what the count is and stops.
    description: "Twenty real-world attempts. Whether these have transferred is a separate question, answered on Progress.",
    test: (c) => c.completedChallenges >= 20,
  },
  {
    key: "first-simulation",
    label: "First practice conversation",
    description: "You rehearsed a conversation before having it.",
    test: (c) => c.simulations >= 1,
  },
  {
    key: "three-domains",
    label: "Three domains",
    description: "You have practised across three different areas of communication.",
    test: (c) => c.distinctDomains >= 3,
  },
  {
    key: "first-strong",
    label: "First skill at strong",
    description: "One skill has enough evidence behind it to be called strong.",
    test: (c) => c.states.some((state) => state.attemptCount >= 4 && stateFor(state.mastery) === "strong"),
  },
  {
    key: "unassisted",
    label: "Practised without prompts",
    description: "You completed a practice conversation with assistance turned off.",
    // The event has to say the assistance was off. A conversation that was
    // scored well while the simulator was still offering prompts is not the
    // thing this milestone names, and a log written before the assistance
    // level was recorded says nothing either way — so it stays locked rather
    // than being awarded on a guess.
    test: (c) =>
      c.events.some(
        (event) =>
          event.kind === "simulation-evaluated" &&
          event.assistLevel === "none" &&
          event.performance >= 0.6 &&
          event.difficulty >= 4,
      ),
  },
  {
    key: "hard-challenge",
    label: "A difficult one, done",
    description: "You completed a level 5 challenge.",
    test: (c) =>
      c.events.some((event) => event.kind === "challenge-attempted" && event.difficulty >= 5 && event.outcome !== "no"),
  },
  {
    key: "month-of-practice",
    label: "A month of practice",
    description: "Training on twenty separate days.",
    test: (c) => c.activeDays >= 20,
  },
  {
    key: "own-experiment",
    label: "Ran an experiment",
    description: "You tested a change to your own communication and reviewed the result.",
    // An experiment only counts once something has been recorded against it:
    // the milestone claims the result was reviewed, and an experiment with no
    // observations has no result to review.
    test: (c) => {
      // A context assembled without the experiment tables simply has no
      // experiment to point at — that is a milestone not earned, not an error.
      const observed = new Set((c.observations ?? []).map((observation) => observation.experimentId));
      const ranOne = (c.experiments ?? []).some((experiment) => observed.has(experiment.id));
      return ranOne && c.events.some((event) => event.kind === "session-completed") && c.realWorldAttempts >= 3;
    },
  },
];

export function buildContext(
  states: UserSkillState[],
  events: DomainEvent[],
  /** The user's UTC offset, so "active days" means their days and not Greenwich's. */
  timezoneOffsetMinutes = 0,
  /**
   * Experiments and the occasions recorded against them. They are not events,
   * so they cannot be read off the log — they have to be handed in.
   */
  { experiments = [], observations = [] }: { experiments?: Experiment[]; observations?: ExperimentObservation[] } = {},
): MilestoneContext {
  const challengeEvents = events.filter(
    (event): event is Extract<DomainEvent, { kind: "challenge-attempted" }> => event.kind === "challenge-attempted",
  );
  const skills = new Set<Id>();
  for (const event of events) {
    if (event.kind === "simulation-evaluated") event.skillIds.forEach((id) => skills.add(id));
    if (event.kind === "challenge-attempted" || event.kind === "exercise-completed") skills.add(event.skillId);
  }
  const domains = new Set(
    [...skills].map((id) => getSkill(id)?.domain).filter((domain): domain is NonNullable<typeof domain> => Boolean(domain)),
  );

  return {
    states,
    events,
    // Use the same definitions as countActivity: "no" is a logged non-attempt,
    // and "partly" happened but is not completed. The old thresholds awarded
    // "Five challenges completed" on five "partly" answers and let three "no"
    // check-ins satisfy the experiment gate.
    realWorldAttempts: challengeEvents.filter((event) => event.outcome !== "no").length,
    completedChallenges: challengeEvents.filter((event) => event.outcome === "yes").length,
    simulations: events.filter((event) => event.kind === "simulation-evaluated").length,
    distinctSkills: skills.size,
    distinctDomains: domains.size,
    activeDays: new Set(events.map((event) => localDateFrom(event.at, timezoneOffsetMinutes))).size,
    experiments,
    observations,
  };
}

/** Milestones newly reached since the last check. Nothing is ever removed. */
export function newlyUnlocked(
  userId: Id,
  context: MilestoneContext,
  existing: Achievement[],
  now: IsoInstant,
): Achievement[] {
  const held = new Set(existing.map((item) => item.key));
  return MILESTONES.filter((milestone) => !held.has(milestone.key) && milestone.test(context)).map((milestone) => ({
    id: `ach.${userId}.${milestone.key}`,
    userId,
    key: milestone.key,
    label: milestone.label,
    description: milestone.description,
    unlockedAt: now,
  }));
}

/**
 * Skill-tree completion per domain. Presented as coverage — how much of the
 * area has been touched — rather than as a percentage of "social ability".
 */
export function domainCoverage(states: UserSkillState[]): { domain: string; label: string; practised: number; total: number }[] {
  const counts = new Map<string, { practised: number; total: number }>();
  for (const state of states) {
    const skill = getSkill(state.skillId);
    if (!skill) continue;
    const entry = counts.get(skill.domain) ?? { practised: 0, total: 0 };
    entry.total += 1;
    if (state.attemptCount > 0) entry.practised += 1;
    counts.set(skill.domain, entry);
  }
  return [...counts.entries()].map(([domain, entry]) => ({
    domain,
    label: DOMAIN_LABELS[domain as keyof typeof DOMAIN_LABELS] ?? domain,
    ...entry,
  }));
}

/**
 * Streak copy. Every branch is neutral or positive: there is deliberately no
 * "you broke your streak" path, because loss framing is the mechanic this
 * product refuses to use.
 */
export function streakMessage(currentStreak: number, activeDaysInWindow: number): string {
  if (currentStreak >= 7) return `${currentStreak} days in a row. Worth easing off if it starts feeling like an obligation.`;
  if (currentStreak >= 3) return `${currentStreak} days running.`;
  if (currentStreak >= 1) return "Trained today.";
  if (activeDaysInWindow >= 8) return `${activeDaysInWindow} days of practice this month.`;
  if (activeDaysInWindow > 0) return `${activeDaysInWindow} day${activeDaysInWindow === 1 ? "" : "s"} of practice this month.`;
  return "Nothing logged yet — a five-minute session is a fine start.";
}

/** Skill level for display: the band plus the evidence count behind it. */
export function skillLevelLabel(state: UserSkillState): string {
  if (state.attemptCount === 0) return "Not started";
  const band = stateFor(state.mastery);
  return `${band.charAt(0).toUpperCase()}${band.slice(1)} · ${state.attemptCount} session${state.attemptCount === 1 ? "" : "s"}`;
}
