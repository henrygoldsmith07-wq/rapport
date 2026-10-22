import { localDateFrom } from "./scheduling";
import { nextDifficulty, suggestedAssistLevel } from "./recommender";
import { atDifficulty, scenariosForSkill } from "./scenarios";
import { getSkill, unmetPrerequisites } from "./skills";
import { exerciseFor } from "./evaluation";
import { missionEvidenceTier, tierAtLeast, type MissionRecord } from "./real-world-mission";
import type {
  AssistLevel,
  BehaviourKey,
  ChallengeAttempt,
  Exercise,
  Id,
  IsoDate,
  IsoInstant,
  SimulationEvaluation,
  SimulationScenario,
  UserSkillState,
} from "./types";

// ---------------------------------------------------------------------------
// The training policy.
//
// The individual engines already know how to score a conversation, estimate a
// skill and schedule a challenge. This module is the connective tissue: it
// decides what the next training exposure should be and explains the decision
// in terms the user can act on. It is intentionally deterministic and local.
// ---------------------------------------------------------------------------

export interface AssistancePlan {
  level: AssistLevel;
  label: string;
  summary: string;
  next: string;
}

const ASSISTANCE_COPY: Record<AssistLevel, Omit<AssistancePlan, "level">> = {
  full: {
    label: "Full prompts",
    summary: "Prompts are visible while you build the first reliable attempts.",
    next: "After two attempts, prompts reduce automatically if the evidence supports it.",
  },
  partial: {
    label: "One prompt",
    summary: "You get one useful cue, then the rest of the conversation is yours.",
    next: "The cue disappears as this skill becomes more consistent.",
  },
  minimal: {
    label: "Light prompt",
    summary: "Only a small nudge remains, so you have to retrieve the behaviour yourself.",
    next: "A few more reliable attempts will remove the prompt entirely.",
  },
  none: {
    label: "No prompts",
    summary: "You are practising retrieval without scaffolding.",
    next: "Prompts return only if later evidence shows the difficulty is no longer well matched.",
  },
};

export function assistancePlan(state: UserSkillState, preference: AssistLevel = "full"): AssistancePlan {
  const level = preference === "none" ? "none" : suggestedAssistLevel(state);
  return { level, ...ASSISTANCE_COPY[level] };
}

export type TrainingStage = "guided" | "fading-assistance" | "unassisted" | "delayed-retest" | "real-world-mission";

export interface TrainingStagePlan {
  stage: TrainingStage;
  label: string;
  reason: string;
  next: string;
}

/**
 * The loop is a progression, not a bag of independent features. This stage is
 * a user-facing projection of the current evidence and keeps the next step
 * explicit without treating a low sample as mastery.
 */
export function trainingStageFor(
  state: UserSkillState,
  assistance: AssistancePlan,
  retest: RetestPlan | null,
  recentPerformances: number[],
): TrainingStagePlan {
  const recent = recentPerformances.slice(0, 3);
  const recentMean = recent.length ? recent.reduce((sum, value) => sum + value, 0) / recent.length : 0;
  if (retest?.due) {
    return {
      stage: "delayed-retest",
      label: "Delayed retest",
      reason: "A gap has been left deliberately so retrieval is tested without immediate feedback.",
      next: "If the behaviour holds, the next exposure is a real-world mission.",
    };
  }
  if (assistance.level === "full" || state.attemptCount < 2) {
    return {
      stage: "guided",
      label: "Full guidance",
      reason: "There is not yet enough reliable evidence to remove the first cues.",
      next: "Build two reliable attempts, then the prompt can fade.",
    };
  }
  if (assistance.level !== "none") {
    return {
      stage: "fading-assistance",
      label: "Fading assistance",
      reason: "The behaviour has appeared, so the next situation keeps only a smaller cue.",
      next: "The scenario will become less familiar as the cue reduces.",
    };
  }
  if (recentMean >= 0.65 && state.retentionEstimate >= 0.5) {
    return {
      stage: "real-world-mission",
      label: "Real-world mission",
      reason: "Recent unassisted practice is strong enough to test outside the simulator.",
      next: "Take a real-world mission now and record what you actually did; the report keeps that evidence separate from simulation.",
    };
  }
  return {
    stage: "unassisted",
    label: "Unassisted practice",
    reason: "Prompts are off, so the next scenario checks whether you can retrieve the behaviour yourself.",
    next: "A harder or unfamiliar situation is the next useful test.",
  };
}

export interface RecurringError {
  behaviour: BehaviourKey;
  count: number;
  evaluationIds: Id[];
  exercise: Exercise;
  message: string;
  /**
   * "confirmed" = seen in two or more reliable evaluations and strong enough to
   * recycle into the session as a drill. "watch" = seen once, reliably — worth
   * naming to the user, but one low score is a prompt to look again, not a
   * diagnosis, so it never pushes a drill into the session plan.
   */
  strength: "confirmed" | "watch";
}

/**
 * Surface a measured weakness. Two tiers:
 *
 * - Two or more reliable evaluations scoring the same behaviour below 0.55
 *   recycle it into the session as a focused exercise ("confirmed") — the
 *   original behaviour, unchanged.
 * - One reliable weak evaluation is returned with strength "watch" so the
 *   plan and the skill page can name it honestly ("one score asked us to look
 *   again") without treating a single bad conversation as a diagnosis.
 *
 * Callers decide what each tier earns; `session.ts` only pushes the exercise
 * for "confirmed".
 */
export function recurringErrorFor(
  evaluations: SimulationEvaluation[],
  skillId?: Id,
): RecurringError | null {
  const relevant = evaluations
    .filter((evaluation) => !skillId || evaluation.nextExercise.skillId === skillId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const byBehaviour = new Map<BehaviourKey, { ids: Id[]; exercise: Exercise }>();

  for (const evaluation of relevant) {
    for (const weak of evaluation.scores.filter((score) => score.reliable && score.score < 0.55)) {
      const exercise = evaluation.nextExercise.generatedFrom?.behaviour === weak.key
        ? evaluation.nextExercise
        : exerciseFor(weak.key, evaluation.nextExercise.skillId, evaluation.id, evaluation.nextExercise.difficulty);
      const current = byBehaviour.get(weak.key) ?? { ids: [], exercise };
      if (!current.ids.includes(evaluation.id)) current.ids.push(evaluation.id);
      byBehaviour.set(weak.key, current);
    }
  }

  const ranked = [...byBehaviour.entries()]
    .sort(([, a], [, b]) => b.ids.length - a.ids.length)
    .map(([behaviour, value]) => ({
      behaviour,
      value,
      confirmed: value.ids.length >= 2,
    }));

  // Prefer the most-repeated confirmed weakness; fall back to a single
  // occurrence only when nothing is confirmed.
  const confirmed = ranked.filter((item) => item.confirmed)[0];
  const watched = ranked.filter((item) => !item.confirmed)[0];
  const picked = confirmed ?? watched;
  if (!picked) return null;

  const { behaviour, value } = picked;
  return {
    behaviour,
    count: value.ids.length,
    evaluationIds: value.ids,
    exercise: value.exercise,
    strength: confirmed ? "confirmed" : "watch",
    message: confirmed
      ? `${labelForBehaviour(behaviour)} has been the clearest repeat signal. The next exercise recycles it in a new situation.`
      : `${labelForBehaviour(behaviour)} scored low once — worth watching rather than drilling. It becomes a targeted exercise if the next evaluation repeats it.`,
  };
}

export interface ScenarioTrainingPlan {
  scenario: SimulationScenario;
  difficulty: 1 | 2 | 3 | 4 | 5;
  selection: "personalised" | "error-recycle" | "maintenance" | "retest";
  reason: string;
}

export interface SelectTrainingScenarioInput {
  skillId: Id;
  state: UserSkillState;
  recentScenarioIds: Id[];
  recentPerformances: number[];
  evaluations: SimulationEvaluation[];
  now: IsoInstant;
}

/** Difficulty sits just above recent handling, then falls back after a run of failure. */
export function adaptiveScenarioDifficulty(state: UserSkillState, recentPerformances: number[]): 1 | 2 | 3 | 4 | 5 {
  return nextDifficulty(state, recentPerformances);
}

/**
 * Choose a new situation where possible. A repeated scenario is allowed only
 * when the library has no fresh option for the skill, so variety is a control
 * rather than a promise that can strand someone without practice.
 */
export function selectTrainingScenario(input: SelectTrainingScenarioInput): ScenarioTrainingPlan | null {
  const candidates = scenariosForSkill(input.skillId);
  if (candidates.length === 0) return null;

  const recent = new Set(input.recentScenarioIds);
  const fresh = candidates.filter((scenario) => !recent.has(scenario.id));
  const pool = fresh.length > 0 ? fresh : candidates;
  const recurring = recurringErrorFor(input.evaluations, input.skillId);
  const maintenance = input.state.attemptCount >= 2 && input.state.retentionEstimate < 0.65;
  const difficulty = maintenance
    ? (Math.min(5, Math.max(1, Math.round(input.state.difficultyTolerance))) as 1 | 2 | 3 | 4 | 5)
    : adaptiveScenarioDifficulty(input.state, input.recentPerformances);
  const retest = delayedRetestFor(input.skillId, input.evaluations, input.now)?.due ?? false;

  const selected = [...pool].sort((a, b) => {
    const aError = recurring && a.evaluationCriteria.includes(recurring.behaviour) ? 1 : 0;
    const bError = recurring && b.evaluationCriteria.includes(recurring.behaviour) ? 1 : 0;
    if (aError !== bError) return bError - aError;
    return Math.abs(a.difficulty - difficulty) - Math.abs(b.difficulty - difficulty);
  })[0];
  if (!selected) return null;

  const selection = recurring ? "error-recycle" : retest ? "retest" : maintenance ? "maintenance" : "personalised";
  const reason = recurring
    ? `New situation for the recurring ${labelForBehaviour(recurring.behaviour).toLowerCase()} error.`
    : retest
      ? "Delayed retest: retrieve the skill after a gap rather than repeating it immediately."
      : maintenance
        ? `Maintenance practice: retention is around ${Math.round(input.state.retentionEstimate * 100)}%.`
        : fresh.length > 0
          ? "Chosen for your skill, current level and a situation you have not just seen."
          : "The best-matched situation is being revisited because this skill has no fresh scenario left.";

  return {
    scenario: atDifficulty(selected, difficulty),
    difficulty,
    selection,
    reason,
  };
}

export interface PrerequisiteRoute {
  targetSkillId: Id;
  requiredSkillId: Id;
  requiredSkillName: string;
  rationale: string;
}

export function prerequisiteRoute(skillId: Id, masteryOf: (skillId: Id) => number): PrerequisiteRoute | null {
  const [first] = unmetPrerequisites(skillId, masteryOf);
  if (!first) return null;
  return {
    targetSkillId: skillId,
    requiredSkillId: first.requires,
    requiredSkillName: getSkill(first.requires)?.name ?? first.requires,
    rationale: first.rationale,
  };
}

export interface MaintenancePlan {
  due: boolean;
  retention: number;
  message: string;
}

export function maintenancePlan(state: UserSkillState): MaintenancePlan {
  const retention = Math.round(state.retentionEstimate * 100);
  const due = state.attemptCount >= 2 && state.retentionEstimate < 0.65;
  return {
    due,
    retention,
    message: due
      ? `This skill is worth maintaining now; current retention is estimated at ${retention}%.`
      : "Maintenance is not due yet — spacing is protecting the skill.",
  };
}

export interface RetestPlan {
  skillId: Id;
  dueAt: IsoInstant;
  due: boolean;
  message: string;
}

/** A good result earns a later retrieval check, not another immediate drill. */
export function delayedRetestFor(
  skillId: Id,
  evaluations: SimulationEvaluation[],
  now: IsoInstant,
): RetestPlan | null {
  const latest = evaluations
    .filter((evaluation) => evaluation.nextExercise.skillId === skillId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  if (!latest) return null;
  const reliable = latest.scores.filter((score) => score.reliable);
  if (reliable.length === 0) return null;
  const mean = reliable.reduce((sum, score) => sum + score.score, 0) / reliable.length;
  if (mean < 0.7) return null;

  const dueAt = addDays(latest.createdAt, mean >= 0.82 ? 7 : 3);
  return {
    skillId,
    dueAt,
    due: now >= dueAt,
    message: now >= dueAt
      ? "A delayed retest is due — check whether the skill survives without immediate feedback."
      : `Retest scheduled for ${formatDate(dueAt)} so the gap itself is part of the training.`,
  };
}

export interface OverpracticeStatus {
  isOverpractised: boolean;
  count: number;
  message: string;
}

export function overpracticeStatus(
  skillId: Id,
  focusHistory: { skillId: Id; date: IsoDate }[],
  now: IsoInstant,
  /** The user's UTC offset, so "this week" means their week. */
  timezoneOffsetMinutes = 0,
): OverpracticeStatus {
  const today = localDateFrom(now, timezoneOffsetMinutes);
  const start = shiftDate(today, -6);
  const count = focusHistory.filter((item) => item.skillId === skillId && item.date >= start && item.date <= today).length;
  const isOverpractised = count >= 3;
  return {
    isOverpractised,
    count,
    message: isOverpractised
      ? `${count} focus sessions in the last 7 days — the plan will favour maintenance or another skill.`
      : "Practice volume is still varied enough to be useful.",
  };
}

export interface TrainingGuidance {
  skillId: Id;
  assistance: AssistancePlan;
  stage: TrainingStagePlan;
  scenario: ScenarioTrainingPlan | null;
  recurringError: RecurringError | null;
  prerequisite: PrerequisiteRoute | null;
  maintenance: MaintenancePlan;
  retest: RetestPlan | null;
  overpractice: OverpracticeStatus;
}

export interface TrainingGuidanceInput {
  skillId: Id;
  states: UserSkillState[];
  recentScenarioIds: Id[];
  recentPerformances: number[];
  evaluations: SimulationEvaluation[];
  focusHistory: { skillId: Id; date: IsoDate }[];
  now: IsoInstant;
  preferenceAssistLevel?: AssistLevel;
  /** The user's UTC offset, threaded into the day-bucketed checks below. */
  timezoneOffsetMinutes?: number;
}

export function buildTrainingGuidance(input: TrainingGuidanceInput): TrainingGuidance | null {
  const state = input.states.find((item) => item.skillId === input.skillId);
  if (!state) return null;
  const masteryOf = (skillId: Id) => input.states.find((item) => item.skillId === skillId)?.mastery ?? 0;
  const assistance = assistancePlan(state, input.preferenceAssistLevel);
  const retest = delayedRetestFor(input.skillId, input.evaluations, input.now);
  return {
    skillId: input.skillId,
    assistance,
    stage: trainingStageFor(state, assistance, retest, input.recentPerformances),
    scenario: selectTrainingScenario({
      skillId: input.skillId,
      state,
      recentScenarioIds: input.recentScenarioIds,
      recentPerformances: input.recentPerformances,
      evaluations: input.evaluations,
      now: input.now,
    }),
    recurringError: recurringErrorFor(input.evaluations, input.skillId),
    prerequisite: prerequisiteRoute(input.skillId, masteryOf),
    maintenance: maintenancePlan(state),
    retest,
    overpractice: overpracticeStatus(
      input.skillId,
      input.focusHistory,
      input.now,
      input.timezoneOffsetMinutes ?? 0,
    ),
  };
}

export interface ChallengeReminder {
  due: boolean;
  label: string;
  detail: string;
}

/**
 * Rapport deliberately has one real-world mission in flight at a time.
 * When older data contains more than one open attempt, surface the oldest one
 * first rather than quietly abandoning it in favour of a newer assignment.
 */
export function activeChallengeAttempt(attempts: readonly ChallengeAttempt[]): ChallengeAttempt | null {
  return [...attempts]
    .filter((attempt) => !attempt.completedAt && !attempt.skippedAt && !attempt.replacedByAttemptId)
    .sort((a, b) => a.assignedAt.localeCompare(b.assignedAt))[0] ?? null;
}

export function challengeReminder(
  attempt: ChallengeAttempt,
  now: IsoInstant,
  /** The user's UTC offset, so a postponement lands on the day they meant. */
  timezoneOffsetMinutes = 0,
): ChallengeReminder {
  if (attempt.postponedUntil && attempt.postponedUntil > localDateFrom(now, timezoneOffsetMinutes)) {
    return {
      due: false,
      label: `Reminder set for ${formatDate(`${attempt.postponedUntil}T09:00:00.000Z`)}`,
      detail: "This is postponed, not failed. Bring it back when the situation is available.",
    };
  }
  return {
    due: true,
    label: "Real-world challenge ready",
    detail: attempt.reminderAt && attempt.reminderAt > now ? `Reminder set for ${formatDate(attempt.reminderAt)}.` : "Try it when a natural opportunity appears.",
  };
}

// ---------------------------------------------------------------------------
// Support fading — the app deliberately working itself out of the picture.
//
// When the evidence says a behaviour is stable, another simulation is the
// wrong prescription: it adds comfort with the app rather than evidence about
// the world. So the plan steps down in a fixed order — stop recommending
// repeated simulations, drop hints, reduce training frequency, replace
// training with occasional real-world tests — and eventually says plainly
// that there is nothing to practise this week.
// ---------------------------------------------------------------------------

export interface FadingPlan {
  /** True when the honest recommendation is to not train this today. */
  skipTraining: boolean;
  /** Whether another simulation is worth the time. */
  simulate: boolean;
  /** Hint density once practice does happen. */
  assistLevel: AssistLevel;
  headline: string;
  detail: string;
  /** The real-world test that replaces training, when one is worth running. */
  nextTest: string | null;
  /** The counted evidence behind the recommendation. */
  evidence: string[];
}

const STABLE_MASTERY = 0.7;
const STABLE_UNCERTAINTY = 0.18;
const STABLE_SUCCESS_EVIDENCE = 3;
/** Landings in this many different known rooms mean "travels" rather than "worked once". */
const TRAVELS_IN_CONTEXTS = 3;

export function supportFadingPlan(input: {
  skillId: Id;
  skillName: string;
  state: UserSkillState | undefined;
  missions: MissionRecord[];
}): FadingPlan {
  const { state, skillName } = input;
  const missions = input.missions.filter((mission) => mission.skillId === input.skillId);
  const landed = missions.filter((mission) => tierAtLeast(missionEvidenceTier(mission), "landing"));
  const unprompted = missions.filter((mission) => {
    const tier = missionEvidenceTier(mission);
    return tier === "spontaneous" || tier === "retained";
  });
  /**
   * The rooms these landings are known to have happened in.
   *
   * A mission records the situation it came from, and a situation IS a room in
   * this app's language — the situation catalogue calls them "the rooms the
   * product can suggest testing a behaviour in". Two missions from the same
   * situation happened in the same room; two from different situations
   * happened in different ones.
   *
   * A mission with no situation records no room at all, and nothing else on
   * the record says where the conversation was. Its room is unknown, not a
   * room of its own: falling back to the attempt id made every landing look
   * like a new setting, which is how a count of attempts turned into a claim
   * about settings.
   */
  const rooms = new Set(
    landed.map((mission) => mission.situationId).filter((id): id is string => Boolean(id)),
  );

  const solid =
    state !== undefined &&
    state.mastery >= STABLE_MASTERY &&
    state.masteryUncertainty <= STABLE_UNCERTAINTY &&
    state.successEvidence >= STABLE_SUCCESS_EVIDENCE;
  const stable = solid && landed.length >= 1;
  /**
   * Travel needs a room per landing. Three landings that cannot be told apart
   * by room are three landings, not three settings — so the claim only holds
   * when every landing is in a room the app can name, and each one is in its
   * own.
   */
  const travels = stable && rooms.size >= TRAVELS_IN_CONTEXTS && rooms.size >= landed.length;
  const spontaneous = stable && unprompted.length >= 1;

  const evidence: string[] = [
    `${skillName}: ${solid ? "holding reliably in rehearsal" : "still building reliable repetitions"}.`,
  ];
  evidence.push(
    landed.length > 0
      ? `Landed in real life ${landed.length} time${landed.length === 1 ? "" : "s"} (your own report).`
      : "No real-world landing recorded yet.",
  );
  if (unprompted.length > 0) {
    evidence.push(
      `Used without a prompt ${unprompted.length} time${unprompted.length === 1 ? "" : "s"}, confirmed at a later check-in.`,
    );
  }
  if (landed.length > 0) {
    evidence.push(
      rooms.size === landed.length
        ? `Each of those ${landed.length} landings was in a different known setting.`
        : `Known settings: ${rooms.size} of ${landed.length} landings.`,
    );
  }

  if (spontaneous) {
    return {
      skipTraining: true,
      simulate: false,
      assistLevel: "none",
      headline: "This behaviour appears stable. Do not practise it again this week.",
      detail:
        "You have used it without prompting, on your own report. The next useful test is whether it still holds without practice — not another round of training.",
      nextTest: `The next useful test for ${skillName.toLowerCase()} is whether it still holds without practice. Watch for the situation; do not drill it.`,
      evidence,
    };
  }
  if (travels) {
    return {
      skipTraining: true,
      simulate: false,
      assistLevel: "none",
      headline: `You have used this successfully in ${rooms.size} different settings. The next useful test is whether it still holds without practice.`,
      detail:
        "Repeated simulation would add comfort with the app rather than evidence about the behaviour. Keep it in your week, outside Rapport.",
      nextTest: `Use ${skillName.toLowerCase()} somewhere new when it comes up naturally this week.`,
      evidence,
    };
  }
  if (stable && landed.length > 1) {
    // Landed more than once, but the landings cannot be told apart by room.
    // The difference between "again" and "elsewhere" is the whole claim, so
    // this says what the record supports and stops there.
    const where =
      rooms.size === 0
        ? "We do not know which settings those were."
        : `Those landings were in ${rooms.size} setting${rooms.size === 1 ? "" : "s"} we can name, so this is repetition rather than travel.`;
    return {
      skipTraining: false,
      simulate: false,
      assistLevel: "none",
      headline: `This has landed in real life more than once (${landed.length} times). ${where}`,
      detail:
        "The behaviour holds in rehearsal and has landed in real life more than once. It has not been shown to work in different settings, so the next useful step is a real-world test somewhere new.",
      nextTest: `Try ${skillName.toLowerCase()} in one more situation it has not been seen in yet.`,
      evidence,
    };
  }
  if (stable) {
    return {
      skipTraining: false,
      simulate: false,
      assistLevel: "none",
      headline: "This looks solid — repeated simulation would add little now.",
      detail:
        "The behaviour holds in rehearsal and has landed in real life at least once. Training from here is occasional real-world tests, not more practice conversations.",
      nextTest: `Try ${skillName.toLowerCase()} in one more situation it has not been seen in yet.`,
      evidence,
    };
  }
  return {
    skipTraining: false,
    simulate: true,
    assistLevel: "full",
    headline: "",
    detail: "",
    nextTest: null,
    evidence,
  };
}

function addDays(instant: IsoInstant, days: number): IsoInstant {
  const date = new Date(instant);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString();
}

function shiftDate(date: IsoDate, days: number): IsoDate {
  return addDays(`${date}T00:00:00.000Z`, days).slice(0, 10);
}

function formatDate(instant: IsoInstant): string {
  return new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short" }).format(new Date(instant));
}

function labelForBehaviour(behaviour: BehaviourKey): string {
  const labels: Record<BehaviourKey, string> = {
    relevance: "staying with what they said",
    listening: "showing you listened",
    followUpQuality: "follow-up questions",
    reciprocity: "give and take",
    clarity: "clarity",
    assertiveness: "stating your position",
    empathy: "acknowledging how they felt",
    topicTransitions: "signposted topic changes",
    questionQuality: "question quality",
    contribution: "contribution",
    interruptionHandling: "handling interruptions",
    conversationalRepair: "repairing miscommunication",
    inclusion: "including others",
    floorEntry: "entering the floor",
  };
  return labels[behaviour];
}

