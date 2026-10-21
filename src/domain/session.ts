import { sessionMinutesFor } from "./assessment";
import { objectiveText, selectChallenge } from "./challenges";
import type { ChallengeSelection } from "./challenges";
import { lessonFor } from "./lessons";
import { nextDifficulty, selectDailyFocus, suggestedAssistLevel } from "./recommender";
import type { RecommendationInput } from "./recommender";
import { atDifficulty, selectScenario } from "./scenarios";
import { planMission } from "./situations";
import type { MissionPlan } from "./situations";
import { buildTrainingGuidance, supportFadingPlan } from "./training";
import type { FadingPlan, TrainingStagePlan } from "./training";
import type { MissionRecord } from "./real-world-mission";
import { todayIso } from "./scheduling";
import { getSkill } from "./skills";
import type {
  Challenge,
  ChallengeAttempt,
  Id,
  IsoDate,
  Lesson,
  Reflection,
  SimulationEvaluation,
  SessionStep,
  SimulationScenario,
  TrainingSession,
  UserSkillState,
} from "./types";

// ---------------------------------------------------------------------------
// The daily session.
//
// One skill, up to five optional steps: learn, recycle, practise, apply, reflect. The
// constraint that shapes everything is the time budget — five to fifteen
// minutes — because a training system that cannot be done on a bad day gets
// done on no days.
//
// Steps are dropped rather than shortened when the budget is tight, and they
// are dropped in a fixed order: the lesson goes first (reading is the least
// valuable minute), then the exercise. The simulation and the real-world
// challenge are the last things to go, because they are the only two steps
// that generate evidence about behaviour.
// ---------------------------------------------------------------------------

export interface SessionPlan {
  session: TrainingSession;
  lesson: Lesson | null;
  scenario: SimulationScenario | null;
  challenge: { challenge: Challenge; objectiveText: string; reason: string } | null;
  /** The full mission brief — why this one, what counts as success, other rooms. */
  missionPlan: MissionPlan | null;
  /** How much the app should step back today. Null when mission history is absent. */
  fading: FadingPlan | null;
  /** Suggestion density for this session's simulation. */
  assistLevel: "full" | "partial" | "minimal" | "none";
  /** Where this skill currently sits in the guided-to-transfer loop. */
  trainingStage: TrainingStagePlan | null;
}

export interface BuildSessionInput extends RecommendationInput {
  userId: Id;
  date?: IsoDate;
  /**
   * The user's UTC offset, so day-bucketed checks use their calendar.
   *
   * It belongs here rather than on the recommender's input, which it used to
   * sit on by inheritance: the recommender never reads it. Only the session's
   * training guidance does, and it inherits this interface rather than
   * declaring its own.
   */
  timezoneOffsetMinutes?: number;
  /** Scenario ids seen recently, so practice is not the same conversation twice. */
  recentScenarioIds: Id[];
  challengeHistory: Parameters<typeof selectChallenge>[2];
  evaluations?: SimulationEvaluation[];
  /** Overrides the engine's choice when the user picks their own focus. */
  focusSkillId?: Id;
  /**
   * The real-world mission history. When present, the day's mission is planned
   * from it and support fading is applied; when absent, the plan behaves as it
   * always did.
   */
  missionHistory?: {
    attempts: ChallengeAttempt[];
    missions: MissionRecord[];
    reflections: Reflection[];
  };
}

export function buildSession(input: BuildSessionInput): SessionPlan | null {
  const date = input.date ?? todayIso(new Date(input.now));
  const byId = new Map(input.states.map((state) => [state.skillId, state]));

  const chosen = input.focusSkillId
    ? { skillId: input.focusSkillId, reason: "You chose this focus.", suggested: "simulation" as const }
    : selectDailyFocus(input);
  if (!chosen) return null;

  const state = byId.get(chosen.skillId);
  const skill = getSkill(chosen.skillId);
  if (!state || !skill) return null;

  const budget = sessionMinutesFor(input.preference.intensity);
  const performances = input.recentEvidence.filter((e) => e.skillId === skill.id).map((e) => e.performance);
  const training = buildTrainingGuidance({
    skillId: skill.id,
    states: input.states,
    recentScenarioIds: input.recentScenarioIds,
    recentPerformances: performances,
    evaluations: input.evaluations ?? [],
    focusHistory: input.focusHistory,
    now: input.now,
    preferenceAssistLevel: input.preference.assistLevel,
    timezoneOffsetMinutes: input.timezoneOffsetMinutes ?? 0,
  });
  const difficulty = training?.scenario?.difficulty ?? nextDifficulty(state, performances);

  const lesson = lessonFor(skill.id);
  const baseScenario = selectScenario(skill.id, state, input.recentScenarioIds);
  const scenario = training?.scenario?.scenario ?? (baseScenario ? atDifficulty(baseScenario, difficulty) : null);

  // The real-world mission is planned from the user's actual life: their
  // contexts, recent difficulty, what has already been attempted, and where
  // the behaviour has not yet been seen to travel.
  //
  // When the user has declared where they are today, that one room replaces
  // their whole list for today's planning. A mission is an action to take in a
  // specific place, so "you are at work today" is a more useful input than
  // "you sometimes go to work, study and social settings" — and it is what the
  // recommender above already used to pick the skill. Planning a social mission
  // on a work day would contradict the reason the skill was chosen.
  const planningContexts = input.context ? [input.context] : input.preference.contexts;
  const missionPlan = input.missionHistory
    ? planMission({
        focusSkillId: skill.id,
        states: input.states,
        contexts: planningContexts,
        attempts: input.missionHistory.attempts,
        reflections: input.missionHistory.reflections,
        now: input.now,
      })
    : null;
  const fading = input.missionHistory
    ? supportFadingPlan({
        skillId: skill.id,
        skillName: skill.name,
        state,
        missions: input.missionHistory.missions,
      })
    : null;

  const challengeSelection: ChallengeSelection =
    missionPlan
      ? { challenge: missionPlan.challenge, variant: "standard", reason: missionPlan.reason }
      : selectChallenge(
          skill.id,
          state,
          input.challengeHistory,
          planningContexts,
          training?.recurringError?.behaviour,
        );

  const steps: SessionStep[] = [];
  let spent = 0;

  // Learn — skipped once there is evidence the behaviour is already being
  // performed. Re-reading a lesson you are already acting on is the clearest
  // example of practice time being wasted.
  const needsLesson = state.attemptCount === 0 || state.mastery < 0.45 || chosen.suggested === "lesson";
  if (needsLesson && spent + lesson.estimatedMinutes <= budget) {
    steps.push({
      kind: "lesson",
      refId: lesson.id,
      estimatedMinutes: lesson.estimatedMinutes,
      reason: state.attemptCount === 0 ? "First time on this skill." : "A quick refresher on the principle.",
    });
    spent += lesson.estimatedMinutes;
  }

  // Recycle a recurring measured error before asking for another full
  // conversation. This is deliberately small: one focused retrieval is more
  // useful than adding a second lesson to an already tight session. Only a
  // *confirmed* weakness earns the drill; a single low score is surfaced as a
  // watch signal on the plan, not converted into session work off one sample.
  if (training?.recurringError?.strength === "confirmed" && spent + 2 <= budget) {
    steps.push({
      kind: "exercise",
      refId: training.recurringError.exercise.id,
      estimatedMinutes: 2,
      reason: training.recurringError.message,
    });
    spent += 2;
  }

  // Practise — the core of the session, until the evidence says rehearsing
  // again would add nothing. Support fading removes this step rather than
  // making the user skip it.
  if (scenario && fading?.simulate !== false) {
    const minutes = Math.min(8, Math.max(4, budget - spent - 2));
    if (minutes >= 3) {
      steps.push({
        kind: "simulation",
        refId: scenario.id,
        estimatedMinutes: minutes,
        reason: training?.scenario?.reason ?? `Rehearsal at difficulty ${difficulty} of 5 — just above what you handled last time.`,
      });
      spent += minutes;
    }
  }

  // Apply — always offered, even when over budget, because it happens outside
  // the app and costs no session time. Optional, like every step.
  steps.push({
    kind: "challenge",
    refId: challengeSelection.challenge.id,
    estimatedMinutes: 0,
    reason: challengeSelection.reason,
  });

  steps.push({
    kind: "reflection",
    refId: `reflect.${date}`,
    estimatedMinutes: 1,
    reason: "Two taps and two optional lines. This is what the next session is built from.",
  });

  const session: TrainingSession = {
    id: `session.${input.userId}.${date}`,
    userId: input.userId,
    date,
    focusSkillId: skill.id,
    focusReason: chosen.reason,
    steps,
  };

  return {
    session,
    lesson: steps.some((step) => step.kind === "lesson") ? lesson : null,
    scenario: fading?.simulate === false ? null : scenario,
    challenge: {
      challenge: challengeSelection.challenge,
      objectiveText: objectiveText(challengeSelection),
      reason: challengeSelection.reason,
    },
    missionPlan,
    fading,
    assistLevel:
      fading && fading.simulate === false
        ? fading.assistLevel
        : training?.assistance.level ?? (input.preference.assistLevel === "none" ? "none" : suggestedAssistLevel(state)),
    trainingStage: training?.stage ?? null,
  };
}

/** Total estimated minutes for a plan, shown up front so the ask is honest. */
export function estimatedMinutes(session: TrainingSession): number {
  return session.steps.reduce((sum, step) => sum + step.estimatedMinutes, 0);
}

export function markStepComplete(session: TrainingSession, kind: SessionStep["kind"], at: string): TrainingSession {
  let changed = false;
  const steps = session.steps.map((step) => {
    if (step.kind !== kind || step.completedAt) return step;
    changed = true;
    return { ...step, completedAt: at };
  });
  if (!changed) return session;
  const allDone = steps.filter((step) => step.kind !== "challenge").every((step) => step.completedAt);
  return {
    ...session,
    steps,
    startedAt: session.startedAt ?? at,
    completedAt: allDone ? at : session.completedAt,
  };
}

/**
 * Reapply persisted progress to a freshly derived plan for the same day.
 *
 * The recommendation inputs can change after each piece of evidence, but a
 * person should not watch today's checklist reset underneath them. Completion
 * is matched by step kind because the generated ref can legitimately change
 * after new evidence; once a stage is done, it stays done for that daily loop.
 */
export function restoreSessionProgress(plan: SessionPlan, existing: TrainingSession | undefined): SessionPlan {
  if (!existing || existing.id !== plan.session.id) return plan;

  const completedByKind = new Map(
    existing.steps
      .filter((step) => step.completedAt)
      .map((step) => [step.kind, step.completedAt] as const),
  );
  const steps = plan.session.steps.map((step) => {
    const completedAt = completedByKind.get(step.kind);
    return completedAt ? { ...step, completedAt } : step;
  });

  return {
    ...plan,
    session: {
      ...plan.session,
      focusSkillId: existing.focusSkillId,
      focusReason: existing.focusReason,
      steps,
      startedAt: existing.startedAt,
      completedAt: existing.completedAt,
    },
  };
}

/**
 * The three questions the home screen has to answer, in order. Kept here rather
 * than in the component so they are testable and so the copy stays consistent
 * wherever a session is shown.
 */
export function homeSummary(plan: SessionPlan, state: UserSkillState | undefined): {
  practising: string;
  why: string;
  next: string;
} {
  const skill = getSkill(plan.session.focusSkillId);
  const first = plan.session.steps.find((step) => !step.completedAt);
  const nextLabel: Record<SessionStep["kind"], string> = {
    lesson: "Read the two-minute principle",
    exercise: "Do the short exercise",
    simulation: "Start the practice conversation",
    challenge: "Take the challenge into today",
    reflection: "Log how it went",
  };
  return {
    practising: skill?.name ?? "Today's skill",
    why: plan.session.focusReason,
    next: first ? nextLabel[first.kind] : state && state.mastery > 0.7 ? "Done for today — the challenge is still open" : "Done for today",
  };
}

