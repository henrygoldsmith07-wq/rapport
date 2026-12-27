"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { buildInitialProfile, sessionMinutesFor } from "@/domain/assessment";
import type { AssessmentResult } from "@/domain/assessment";
import { behaviourForSkill } from "@/domain/behaviours";
import { generateInsights } from "@/domain/analytics";
import { selectChallenge } from "@/domain/challenges";
import { evaluateSimulation, performanceFrom } from "@/domain/evaluation";
import { assessIndependence } from "@/domain/independence";
import { transferEvidence } from "@/domain/transfer-evidence";
import {
  behaviourTransferMap,
  buildSituationChallenge,
  getSituation,
  nextBridge,
} from "@/domain/situations";
import {
  dueMissionCheckins,
  logFollowUp,
  logLadder,
  logRetentionCheck,
  missionEvidenceCounts,
  newMission,
  realWorldLandingCount,
  reconcileMissions,
} from "@/domain/real-world-mission";
import type { MissionEvidenceCounts } from "@/domain/real-world-mission";
import { skillContextMap } from "@/domain/skill-context";
import type {
  MissionCheckin,
  MissionFollowUpAnswer,
  MissionLadder,
  MissionRecord,
} from "@/domain/real-world-mission";
import { focusHistoryFrom, recentEvidence, recomputeStates } from "@/domain/events";
import { SKILLS } from "@/domain/skills";
import type { DomainEvent } from "@/domain/events";
import { buildContext, newlyUnlocked } from "@/domain/gamification";
import { applyUserCorrection, retentionHalfLifeDays } from "@/domain/mastery";
import {
  activeUpcoming,
  analyseDescription,
  buildPreparationPlan,
  nextUpcoming,
  parseWhen,
} from "@/domain/preparation";
import type {
  PreparationPlan,
  SituationAnalysis,
  SituationOutcome,
  UpcomingSituation,
} from "@/domain/preparation";
import { extractSignals, performanceFromReflection, screenReflection } from "@/domain/reflection";
import { localDateFrom, todayIso } from "@/domain/scheduling";
import { buildSession, markStepComplete, restoreSessionProgress } from "@/domain/session";
import { recentCompletedScenarioIds } from "@/domain/scenarios";
import { activeChallengeAttempt } from "@/domain/training";
import type { IndependenceAssessment } from "@/domain/independence";
import type { TransferEvidence } from "@/domain/transfer-evidence";
import type {
  BehaviourTransferRow,
  BridgeRecommendation,
} from "@/domain/situations";
import type { SessionPlan } from "@/domain/session";
import { buildWeeklyReview, weekStartFor } from "@/domain/weekly-review";
import type {
  Achievement,
  Assessment,
  ChallengeAttempt,
  Experiment,
  ExperimentObservation,
  Exercise,
  Goal,
  Id,
  Insight,
  Preference,
  Reflection,
  Simulation,
  SimulationEvaluation,
  TrainingContext,
  TrainingSession,
  User,
  UserSkillState,
  WeeklyReview,
} from "@/domain/types";
import * as repo from "@/data/repository";
import { LOCAL_USER_ID } from "@/data/repository";
import { useNow } from "@/state/clock";
import { publishRapportPulseHistory, setRapportPulseOptIn } from "@/data/pulse-history";
import { clearOnboardingDraft } from "@/data/local-drafts";
import { newId } from "@/data/crypto";

// ---------------------------------------------------------------------------
// One store for the whole app.
//
// The data is small â€” a few thousand rows at the outside â€” so it is held in
// memory and every derived value (skill states, today's plan, insights) is
// recomputed from the event log on change. That keeps the numbers consistent by
// construction rather than by cache invalidation, which matters here because
// mastery, the recommender and the weekly review all have to agree.
//
// Writes go to IndexedDB first and the UI never awaits the network.
// ---------------------------------------------------------------------------

interface StoreValue {
  ready: boolean;
  /** Set when the local database could not be opened; the app still renders. */
  loadError: string | null;
  needsOnboarding: boolean;
  user: User | null;
  preference: Preference;
  states: UserSkillState[];
  goals: Goal[];
  events: DomainEvent[];
  attempts: ChallengeAttempt[];
  reflections: Reflection[];
  simulations: Simulation[];
  evaluations: SimulationEvaluation[];
  sessions: TrainingSession[];
  insights: Insight[];
  experiments: Experiment[];
  observations: ExperimentObservation[];
  achievements: Achievement[];
  reviews: WeeklyReview[];
  /** Where the user is on "needing Rapport less", with the evidence behind it. */
  independence: IndependenceAssessment;
  /** The real-world transfer evidence behind that stage, and its limits. */
  transfer: TransferEvidence;
  /** The behaviour Ã— context view of the real-world evidence. Also self-reported. */
  behaviourMap: BehaviourTransferRow[];
  /** The next situation worth testing, chosen to test travel rather than repeat comfort. */
  bridge: BridgeRecommendation | null;
  /** The real-world mission lifecycle â€” one record per mission. */
  missions: MissionRecord[];
  /** Delayed mission check-ins that are due right now. One per mission, ever. */
  missionCheckIns: MissionCheckin[];
  /**
   * Counts over the mission lifecycle, including `noOpportunity` â€” the honest
   * record of a week where the situation never came up. Surfaced on Progress so
   * silence is shown as silence, not folded into success or failure.
   */
  missionEvidence: MissionEvidenceCounts;
  /** Situations the user knows are coming, soonest first. */
  upcoming: UpcomingSituation[];
  /** The one situation worth surfacing on Today, or null. */
  nextSituation: UpcomingSituation | null;
  /** The full preparation pathway for every unresolved situation. */
  upcomingPlans: PreparationPlan[];
  /** Where the user said they are today, or null. Day-scoped; resets daily. */
  todayContext: TrainingContext | null;
  todayPlan: SessionPlan | null;
  /** Achievements unlocked during this session, for the one-time toast. */
  justUnlocked: Achievement[];
  dismissUnlocked(): void;

  completeOnboarding(assessment: Assessment, statement: string): Promise<void>;
  recordEvidenceEvent(event: DomainEvent): Promise<void>;
  setFocus(skillId: Id): Promise<void>;
  /** Declare where today's conversations will happen, or clear it. Day-scoped. */
  setTodayContext(context: TrainingContext | null): Promise<void>;
  recordLessonRead(skillId: Id, lessonId: Id): Promise<void>;
  recordExercise(exercise: Exercise, performance: number): Promise<void>;
  saveSimulation(simulation: Simulation): Promise<SimulationEvaluation | null>;
  assignChallenge(skillId: Id, options?: { situationId?: string }): Promise<ChallengeAttempt>;
  completeChallenge(
    attemptId: Id,
    reflection: Omit<Reflection, "id" | "userId" | "createdAt" | "subject"> & { ladder?: Partial<MissionLadder> },
  ): Promise<{ warning?: string }>;
  skipChallenge(attemptId: Id, reason?: string): Promise<void>;
  swapChallenge(attemptId: Id): Promise<ChallengeAttempt | null>;
  /** Swap today's mission into a different room â€” same behaviour, different context. */
  swapMissionContext(attemptId: Id, situationId: string): Promise<ChallengeAttempt | null>;
  /** The delayed follow-up: has a similar situation happened since? */
  answerMissionFollowUp(missionId: Id, answer: MissionFollowUpAnswer): Promise<void>;
  /** The retention check: did the behaviour hold after the gap? */
  answerMissionRetention(missionId: Id, answer: MissionFollowUpAnswer): Promise<void>;
  postponeChallenge(attemptId: Id, days?: number): Promise<void>;
  correctSkill(skillId: Id, values: { mastery?: number; confidence?: number }): Promise<void>;
  updatePreference(patch: Partial<Preference>): Promise<void>;
  /**
   * Add a situation the user knows is coming. `description` is their own words;
   * the date and context default from parsing it, and both stay editable.
   * Returns the analysis so the UI can show what was recognised and let the
   * user correct it.
   */
  addUpcomingSituation(
    description: string,
    when: string,
  ): Promise<{ situation: UpcomingSituation; analysis: SituationAnalysis }>;
  /** Correct a recognised skill, room or date the user got wrong. */
  updateUpcomingSituation(
    id: Id,
    patch: Partial<Pick<UpcomingSituation, "happensOn" | "context" | "skillIds">>,
  ): Promise<void>;
  /** Record what actually happened, which is the evidence the whole loop exists for. */
  resolveUpcomingSituation(id: Id, outcome: Omit<SituationOutcome, "recordedAt">): Promise<void>;
  /** Drop a situation the user no longer plans to do. */
  removeUpcomingSituation(id: Id): Promise<void>;
  startExperiment(experiment: Experiment): Promise<void>;
  recordObservation(observation: ExperimentObservation): Promise<void>;
  endExperiment(experimentId: Id): Promise<void>;
  dismissInsight(insightId: Id): Promise<void>;
  exportData(): Promise<string>;
  importData(json: string): Promise<void>;
  wipeData(): Promise<void>;
}

const StoreContext = createContext<StoreValue | null>(null);

const EMPTY_PREFERENCE: Preference = {
  ...repo.DEFAULT_PREFERENCE,
  userId: LOCAL_USER_ID,
  updatedAt: new Date().toISOString(),
};

export function StoreProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [preference, setPreference] = useState<Preference>(EMPTY_PREFERENCE);
  const [states, setStates] = useState<UserSkillState[]>([]);
  const [events, setEvents] = useState<DomainEvent[]>([]);
  const [goals, setGoals] = useState<Goal[]>([]);
  const [attempts, setAttempts] = useState<ChallengeAttempt[]>([]);
  const [reflections, setReflections] = useState<Reflection[]>([]);
  const [simulations, setSimulations] = useState<Simulation[]>([]);
  const [evaluations, setEvaluations] = useState<SimulationEvaluation[]>([]);
  const [sessions, setSessions] = useState<TrainingSession[]>([]);
  const [dismissedInsightIds, setDismissedInsightIds] = useState<string[]>([]);
  const [experiments, setExperiments] = useState<Experiment[]>([]);
  const [observations, setObservations] = useState<ExperimentObservation[]>([]);
  const [missions, setMissions] = useState<MissionRecord[]>([]);
  const [upcoming, setUpcoming] = useState<UpcomingSituation[]>([]);
  const [achievements, setAchievements] = useState<Achievement[]>([]);
  const [justUnlocked, setJustUnlocked] = useState<Achievement[]>([]);
  // Mirror of `achievements` updated synchronously with every unlock. Two
  // events can be applied within one user action (an attempt, then the session
  // that contains it), and both would otherwise read the same stale closure
  // and unlock the same milestone twice.
  const achievementsRef = useRef<Achievement[]>([]);
  const challengeAssignmentRef = useRef<Promise<ChallengeAttempt> | null>(null);
  // Completion appends mastery evidence and a reflection. Two invocations for
  // the same attempt (double tap, remount) must not each produce an event.
  const completionRef = useRef<Set<Id>>(new Set());
  const [focusOverride, setFocusOverride] = useState<Id | null>(null);
  // Where the user says they are today. Narrows the recommender's context
  // relevance to one declared room rather than every room they have ever
  // chosen; cleared automatically when the day changes (see load()).
  const [todayContext, setTodayContextState] = useState<TrainingContext | null>(null);

  const load = useCallback(async () => {
    try {
      const now = new Date().toISOString();
      const [
        loadedUser,
        loadedPreference,
        loadedStates,
        loadedEvents,
        loadedGoals,
        loadedAttempts,
        loadedReflections,
        loadedSimulations,
        loadedEvaluations,
        loadedSessions,
        loadedDismissed,
        loadedExperiments,
        loadedObservations,
        loadedAchievements,
        loadedFocusOverride,
        loadedTodayContext,
        loadedMissions,
        loadedUpcoming,
      ] = await Promise.all([
        repo.getUser(),
        repo.getPreference(),
        repo.getSkillStates(now),
        repo.allEvents(),
        repo.all("goals"),
        repo.all("attempts"),
        repo.all("reflections"),
        repo.all("simulations"),
        repo.all("evaluations"),
        repo.all("sessions"),
        repo.dismissedInsightIds(),
        repo.all("experiments"),
        repo.all("observations"),
        repo.all("achievements"),
        repo.getDailyFocusOverride(todayIso(new Date(now))),
        repo.getDailyContext(todayIso(new Date(now))),
        repo.all("missions"),
        repo.all("upcomingSituations"),
      ]);

      setUser(loadedUser);
      setPreference(loadedPreference);
      setStates(loadedStates);
      setEvents(loadedEvents);
      setGoals(loadedGoals);
      setAttempts(loadedAttempts);
      setReflections(loadedReflections);
      setSimulations(loadedSimulations);
      setEvaluations(loadedEvaluations);
      setSessions(loadedSessions);
      setDismissedInsightIds(loadedDismissed);
      setExperiments(loadedExperiments);
      setObservations(loadedObservations);
      setAchievements(loadedAchievements);
      achievementsRef.current = loadedAchievements;
      setFocusOverride(loadedFocusOverride);
      setTodayContextState(loadedTodayContext);
      // Missions are the real-world lifecycle. Attempts written before the
      // lifecycle existed get their record derived here, once, so follow-ups
      // cover the whole history rather than only what happened after today.
      const reconciledMissions = reconcileMissions(loadedAttempts, loadedReflections, loadedMissions, now);
      if (reconciledMissions.length > loadedMissions.length) {
        await repo.putMany("missions", reconciledMissions);
      }
      setMissions(reconciledMissions);
      setUpcoming(loadedUpcoming);

      if (loadedPreference.retentionDays > 0) {
        const redacted = await repo.applyRetention(loadedPreference.retentionDays, now);
        if (redacted > 0) setReflections(await repo.all("reflections"));
      }
      // Fit per-skill retention half-lives from realised performance so decay
      // projections track observed forgetting, not the assumed curve. Fitting
      // changes the projection inputs without changing the scoring-version
      // stamp, so force a re-fold here instead of reading the cached states.
      try {
        await repo.getSkillStates(now); // ensures any persisted learned cache is loaded first
        await repo.refreshLearnedRetention(now);
        const refreshed = await repo.refreshStates(now).catch(() => null);
        if (refreshed) setStates(refreshed);
      } catch {
        /* calibration is best-effort */
      }
      // Automatic transcript deletion runs on load, so a chosen window is
      // honoured even when the app is opened infrequently.
      if (loadedPreference.transcriptRetentionDays > 0) {
        const purged = await repo.purgeOldTranscripts(loadedPreference.transcriptRetentionDays, now);
        if (purged > 0) {
          const keptIds = new Set((await repo.all("simulations")).map((sim) => sim.id));
          setSimulations((current) => current.filter((sim) => keptIds.has(sim.id)));
        }
      }
    } catch {
      // Blocked or corrupted storage (private mode, quota) must not leave the
      // app on a loading screen forever: render with defaults and say so.
      setLoadError("Your training data could not be loaded. Progress will not be saved until this is fixed.");
    } finally {
      setReady(true);
    }
  }, []);

  useEffect(() => {
    // Hydrating from IndexedDB is the "subscribe to an external system" case
    // the lint rule exists to allow: every setState here happens after an
    // await, not synchronously during the effect, so no cascading render is
    // possible. The rule cannot see through the async boundary.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  useEffect(() => {
    if (!ready) return;
    publishRapportPulseHistory(events, simulations);
  }, [ready, events, simulations]);

  const now = useNow();

  // Streaks, weeks and focus history bucket days by the user's local calendar,
  // not the UTC day the instant was stamped with.
  const timezoneOffsetMinutes = user?.timezoneOffsetMinutes ?? 0;

  // Where the user has actually used each skill, by room. This is what the
  // recommender reads for contextual relevance, in preference to the static
  // authoring tag â€” the tag is a statement about where a skill could apply,
  // and on its own it gave every skill the same number.
  const contextEvidence = useMemo(
    () => skillContextMap(upcoming, preference.contexts),
    [upcoming, preference.contexts],
  );

  const recommendationInput = useMemo(
    () => ({
      states,
      goals,
      preference,
      focusHistory: focusHistoryFrom(events, timezoneOffsetMinutes),
      recentEvidence: recentEvidence(events),
      now,
      upcomingSituations: upcoming,
      contextEvidence,
      // Only today's declared context narrows relevance; absent that, the
      // recommender falls back to every context the user selected.
      ...(todayContext ? { context: todayContext } : {}),
    }),
    [states, goals, preference, events, now, timezoneOffsetMinutes, upcoming, contextEvidence, todayContext],
  );

  const todayPlan = useMemo(() => {
    if (!ready || states.length === 0) return null;
    const date = todayIso(new Date(now));
    const existingSession = sessions.find((session) => session.userId === LOCAL_USER_ID && session.date === date);
    const built = buildSession({
      ...recommendationInput,
      userId: LOCAL_USER_ID,
      date,
      // The session's day-bucketing needs the user's calendar, not the
      // recommender's â€” which never reads it.
      timezoneOffsetMinutes,
      recentScenarioIds: recentCompletedScenarioIds(simulations, 4),
      challengeHistory: attempts,
      evaluations,
      focusSkillId: focusOverride ?? existingSession?.focusSkillId,
      missionHistory: { attempts, missions, reflections },
    });
    const canRestore =
      !focusOverride || !existingSession || focusOverride === existingSession.focusSkillId;
    return built ? restoreSessionProgress(built, canRestore ? existingSession : undefined) : null;
  }, [ready, states, recommendationInput, simulations, attempts, missions, reflections, evaluations, focusOverride, sessions, now, timezoneOffsetMinutes]);

  // Insights and weekly reviews are derived from the event log rather than
  // accumulated and stored. Two consequences, both wanted: they can never go
  // stale relative to the evidence, and a change to the scoring model
  // regenerates the whole history rather than leaving old conclusions behind.
  // The only thing persisted is which insights the user dismissed.
  //
  // Insight generation buckets by day, so the clock feeding it is quantized to
  // the hour â€” the shared one-minute tick would otherwise re-scan the whole log
  // sixty times more often than the output could change.
  const insightNow = useMemo(() => `${now.slice(0, 13)}:00:00.000Z`, [now]);
  const insights = useMemo(() => {
    if (!ready || events.length < 3) return [];
    const weekAgo = new Date(new Date(insightNow).getTime() - 7 * 86_400_000).toISOString();
    const previousStates = recomputeStates(
      LOCAL_USER_ID,
      events.filter((event) => event.at < weekAgo),
      weekAgo,
    );
    const dismissed = new Set(dismissedInsightIds);
    return generateInsights({
      userId: LOCAL_USER_ID,
      states,
      previousStates,
      attempts,
      events,
      now: insightNow,
      timezoneOffsetMinutes,
    }).filter((item) => !dismissed.has(item.id));
  }, [ready, events, states, attempts, insightNow, dismissedInsightIds, timezoneOffsetMinutes]);

  const reviews = useMemo(() => {
    if (!ready || events.length === 0) return [];
    const today = todayIso(new Date(now));
    // The last four completed weeks, most recent first.
    const weeks: string[] = [];
    for (let offset = 1; offset <= 4; offset += 1) {
      const start = weekStartFor(shiftDays(today, -7 * offset));
      if (!weeks.includes(start)) weeks.push(start);
    }
    return weeks
      .map((weekStart) =>
        buildWeeklyReview({
          userId: LOCAL_USER_ID,
          events,
          attempts,
          weekStart,
          recommendation: {
            goals,
            preference,
            focusHistory: focusHistoryFrom(events, timezoneOffsetMinutes),
            recentEvidence: recentEvidence(events),
          },
          now,
          timezoneOffsetMinutes,
        }),
      )
      .filter(
        (review) =>
          review.trainingCompleted.simulations +
            review.trainingCompleted.challenges +
            review.trainingCompleted.sessions >
          0,
      );
  }, [ready, events, attempts, goals, preference, now, timezoneOffsetMinutes]);

  // Independence and its transfer evidence are derived, never stored, for the
  // same reason insights and reviews are: a change to the scoring model has to
  // regenerate them rather than leave a stale stage behind.
  const transfer = useMemo(
    () =>
      transferEvidence({
        trainedSkillIds: states.filter((state) => state.attemptCount > 0).map((state) => state.skillId),
        evaluations,
        simulations,
        attempts,
        reflections,
        // The mission ladder and the prepared situations are the user's own
        // report of what landed. Without them this count would be read from
        // the attempt record alone and could sit below the count the stage
        // gate uses, and the Progress screen would contradict itself.
        missions,
        situations: upcoming,
      }),
    [states, evaluations, simulations, attempts, reflections, missions, upcoming],
  );

  // Situational transfer is the cheap half of the evidence independence stands
  // on: the user says where the behaviour held, rather than Rapport inferring
  // it from a transcript it scored itself. Derived, never stored.
  //
  // Only the behaviour view is kept. The raw situation map it is built from
  // (`transferMap`) was also exposed here, and nothing ever read it â€” it was
  // computed a second time on every render and thrown away.
  const behaviourMap = useMemo(() => behaviourTransferMap(attempts, reflections), [attempts, reflections]);
  const bridge = useMemo(() => nextBridge(attempts, reflections), [attempts, reflections]);

  // The mission lifecycle: what is due, and what each mission is worth.
  const missionCheckIns = useMemo(() => dueMissionCheckins(missions, now), [missions, now]);
  const missionEvidence = useMemo(() => missionEvidenceCounts(missions), [missions]);
  // Real-world landings come from two places with their own records: completed
  // missions, and situations the user prepared for and then handled. Both clear
  // the same bar, so they are counted by the same rule in one place.
  const landings = useMemo(
    () => realWorldLandingCount(attempts, missions, upcoming),
    [attempts, missions, upcoming],
  );

  // Upcoming situations. The plan is re-derived whenever the situation or the
  // user's states move, because it is a function of both: a rehearsal that was
  // the right call last week stops being one once the skill has been practised.
  // The clock is quantized to the hour like insights, so the plan cannot churn.
  const upcomingActive = useMemo(() => activeUpcoming(upcoming), [upcoming]);
  const upcomingPlans = useMemo(
    () =>
      upcomingActive.map((situation) =>
        buildPreparationPlan({ situation, states, today: todayIso(new Date(insightNow)) }),
      ),
    [upcomingActive, states, insightNow],
  );
  const nextSituation = useMemo(() => nextUpcoming(upcoming), [upcoming]);

  const independence = useMemo(
    () =>
      assessIndependence({
        states,
        goals,
        contexts: preference.contexts,
        focusSkillId: focusOverride ?? todayPlan?.session.focusSkillId,
        skills: SKILLS,
        validatedTransfers: transfer.validatedLoops,
        // Missions the user reported landing in real life â€” enough for
        // "Applying". NOT enough for "Maintaining"; that needs the count below.
        realWorldLandings: landings,
        // Only follow-up-confirmed unprompted use reaches the stages whose
        // wording promises behaviour without a prompt. A completed mission at
        // any difficulty is not that, and is never counted as it.
        unpromptedMissions: missionEvidence.unprompted,
        // Most recent practice conversations, oldest first.
        assistLevels: [...simulations]
          .sort((a, b) => a.startedAt.localeCompare(b.startedAt))
          .slice(-6)
          .map((simulation) => simulation.assistLevel),
        now,
      }),
    [
      states,
      goals,
      preference.contexts,
      focusOverride,
      todayPlan,
      transfer.validatedLoops,
      landings,
      missionEvidence,
      simulations,
      now,
    ],
  );

  const applyEvent = useCallback(async (event: DomainEvent): Promise<UserSkillState[]> => {
    const at = event.at;
    const nextStates = await repo.appendEvent(event, at);
    const nextEvents = await repo.allEvents();
    setStates(nextStates);
    setEvents(nextEvents);

    const context = buildContext(nextStates, nextEvents, timezoneOffsetMinutes, { experiments, observations });
    const unlocked = newlyUnlocked(LOCAL_USER_ID, context, achievementsRef.current, at);
    if (unlocked.length > 0) {
      achievementsRef.current = [...achievementsRef.current, ...unlocked];
      setAchievements(achievementsRef.current);
      await repo.putMany("achievements", unlocked);
      setJustUnlocked(unlocked);
    }
    return nextStates;
  }, [timezoneOffsetMinutes, experiments, observations]);

  const recordEvidenceEvent = useCallback<StoreValue["recordEvidenceEvent"]>(async (event) => {
    await applyEvent(event);
  }, [applyEvent]);

  const completeOnboarding = useCallback<StoreValue["completeOnboarding"]>(async (assessment, statement) => {
    const at = new Date().toISOString();
    const result: AssessmentResult = buildInitialProfile(LOCAL_USER_ID, assessment, at);

    const newUser: User = {
      id: LOCAL_USER_ID,
      displayName: "",
      createdAt: at,
      timezoneOffsetMinutes: new Date().getTimezoneOffset(),
    };
    const newPreference: Preference = {
      ...preference,
      intensity: result.intensity,
      sessionMinutes: sessionMinutesFor(result.intensity),
      contexts: result.contexts,
      updatedAt: at,
    };
    const goal: Goal = {
      id: `goal.${at}`,
      userId: LOCAL_USER_ID,
      statement: statement.trim()
        ? statement.trim()
        : result.goalDomains.length
          ? `Get better at ${result.goalDomains.join(", ")}`
          : "General practice",
      skillIds: result.prioritySkillIds,
      createdAt: at,
    };
    const assessmentEvent: DomainEvent = {
      kind: "assessment-completed",
      at,
      assessmentId: assessment.id,
      priors: result.states.map((state) => ({
        skillId: state.skillId,
        mastery: state.mastery,
        confidence: state.confidence,
        masteryUncertainty: state.masteryUncertainty,
        confidenceUncertainty: state.confidenceUncertainty,
      })),
    };

    const committed = await repo.saveOnboardingSetup(
      {
        user: newUser,
        preference: newPreference,
        goal,
        assessmentEvent,
      },
      at,
    );

    setUser(newUser);
    setPreference(newPreference);
    setGoals([goal]);
    setStates(committed.states);
    setEvents(committed.events);
  }, [preference]);

  const setFocus = useCallback<StoreValue["setFocus"]>(async (skillId) => {
    const date = todayIso(new Date());
    await repo.saveDailyFocusOverride(skillId, date);
    setFocusOverride(skillId);
  }, []);

  const setTodayContext = useCallback<StoreValue["setTodayContext"]>(async (context) => {
    const date = todayIso(new Date());
    await repo.saveDailyContext(context, date);
    setTodayContextState(context);
  }, []);

  const recordLessonRead = useCallback<StoreValue["recordLessonRead"]>(async (skillId, lessonId) => {
    await applyEvent({ kind: "lesson-read", at: new Date().toISOString(), lessonId, skillId });
    if (todayPlan) {
      const updated = markStepComplete(todayPlan.session, "lesson", new Date().toISOString());
      await repo.put("sessions", updated);
      setSessions((current) => [...current.filter((item) => item.id !== updated.id), updated]);
    }
  }, [applyEvent, todayPlan]);

  const recordExercise = useCallback<StoreValue["recordExercise"]>(async (exercise, performance) => {
    const at = new Date().toISOString();
    await applyEvent({
      kind: "exercise-completed",
      at,
      exerciseId: exercise.id,
      skillId: exercise.skillId,
      performance: Math.min(1, Math.max(0, performance)),
      difficulty: exercise.difficulty,
    });
    if (todayPlan) {
      const updated = markStepComplete(todayPlan.session, "exercise", at);
      await repo.put("sessions", updated);
      setSessions((current) => [...current.filter((item) => item.id !== updated.id), updated]);
    }
  }, [applyEvent, todayPlan]);

  const saveSimulation = useCallback<StoreValue["saveSimulation"]>(async (simulation) => {
    const at = new Date().toISOString();
    await repo.put("simulations", simulation);
    setSimulations((current) => [...current.filter((item) => item.id !== simulation.id), simulation]);

    const evaluation = evaluateSimulation(simulation, `eval.${simulation.id}`, at);
    await repo.put("evaluations", evaluation);
    setEvaluations((current) => [...current.filter((item) => item.id !== evaluation.id), evaluation]);
    await repo.put("exercises", evaluation.nextExercise);

    const performance = performanceFrom(evaluation.scores);
    if (performance) {
      const skillEvidence = simulation.scenario.skillIds.map((skillId) => {
        const behaviour = behaviourForSkill(skillId);
        const score = behaviour ? evaluation.scores.find((item) => item.key === behaviour && item.reliable) : undefined;
        return {
          skillId,
          performance: score?.score ?? performance.performance,
          reliability: score ? 1 : performance.reliability,
        };
      });
      await applyEvent({
        kind: "simulation-evaluated",
        at,
        simulationId: simulation.id,
        skillIds: simulation.scenario.skillIds,
        performance: performance.performance,
        difficulty: simulation.deliveredDifficulty,
        reliability: performance.reliability,
        behaviours: evaluation.scores.map((score) => ({ key: score.key, score: score.score })),
        // Recorded so the log can say whether the conversation was run
        // unassisted, rather than leaving the milestone to assume it.
        assistLevel: simulation.assistLevel,
        skillEvidence,
      });
    }

    if (todayPlan) {
      const updated = markStepComplete(todayPlan.session, "simulation", at);
      await repo.put("sessions", updated);
      setSessions((current) => [...current.filter((item) => item.id !== updated.id), updated]);
    }
    return evaluation;
  }, [applyEvent, todayPlan]);

  const assignChallenge = useCallback<StoreValue["assignChallenge"]>((skillId, options) => {
    if (challengeAssignmentRef.current) return challengeAssignmentRef.current;

    const task = (async () => {
      const history = await repo.all("attempts").catch(() => attempts);
      const existing = activeChallengeAttempt(history);
      if (existing) return existing;

      const at = new Date().toISOString();
      const state = states.find((item) => item.skillId === skillId);
      // A named situation is taken as given; otherwise today's planned mission
      // (built from the user's contexts, history and transfer gaps) is used;
      // otherwise the challenge library fills in.
      const situation = options?.situationId ? getSituation(options.situationId) : undefined;
      const planned = todayPlan?.challenge?.challenge;
      let challenge = situation
        ? buildSituationChallenge(situation, state)
        : planned && planned.skillId === skillId
          ? planned
          : selectChallenge(
              skillId,
              state ?? {
                userId: LOCAL_USER_ID,
                skillId,
                mastery: 0.4,
                masteryUncertainty: 0.3,
                confidence: 0.4,
                confidenceUncertainty: 0.3,
                attemptCount: 0,
                successEvidence: 0,
                difficultyTolerance: 2,
                retentionEstimate: 0.5,
                updatedAt: at,
              },
              history,
              preference.contexts,
              todayPlan?.challenge?.challenge.behaviour,
            ).challenge;
      if (situation && state) {
        challenge = { ...challenge, difficulty: Math.min(5, Math.max(1, Math.round(state.difficultyTolerance))) as 1 | 2 | 3 | 4 | 5 };
      }
      const situationId = options?.situationId ?? (challenge.id.startsWith("gps.") ? challenge.id.slice(4) : undefined);
      const attempt: ChallengeAttempt = {
        id: `attempt.${at}`,
        userId: LOCAL_USER_ID,
        challengeId: challenge.id,
        challenge,
        assignedAt: at,
        reminderAt: at,
        // Every mission joins the one real-world lifecycle, whatever produced it.
        source: situationId ? "social-gps" : "daily",
        ...(situationId ? { situationId } : {}),
      };
      const mission = newMission(attempt, at);
      await repo.put("attempts", attempt);
      if (challenge.generated) await repo.put("challenges", challenge);
      await repo.put("missions", mission);
      setAttempts((current) => [...current.filter((item) => item.id !== attempt.id), attempt]);
      setMissions((current) => [...current.filter((item) => item.id !== mission.id), mission]);
      return attempt;
    })();

    challengeAssignmentRef.current = task;
    void task.then(
      () => {
        if (challengeAssignmentRef.current === task) challengeAssignmentRef.current = null;
      },
      () => {
        if (challengeAssignmentRef.current === task) challengeAssignmentRef.current = null;
      },
    );
    return task;
  }, [states, attempts, preference.contexts, todayPlan]);

  const completeChallenge = useCallback<StoreValue["completeChallenge"]>((attemptId, input) => {
    if (completionRef.current.has(attemptId)) return Promise.resolve({});
    completionRef.current.add(attemptId);
    const task = (async () => {
      const at = new Date().toISOString();
      const attempt = attempts.find((item) => item.id === attemptId);
      if (!attempt) return {};
      const { ladder, ...reflectionInput } = input;

      const reflection: Reflection = {
        ...reflectionInput,
        id: `reflection.${at}`,
        userId: LOCAL_USER_ID,
        subject: { kind: "challenge", attemptId },
        createdAt: at,
      };

      const screen = screenReflection(reflection);
      const signal = extractSignals(reflection);

      await repo.put("reflections", reflection);
      await repo.put("signals", signal);
      setReflections((current) => [...current, reflection]);

      // The reflection is activity in its own right and is counted
      // independently of whether the underlying attempt happened.
      await applyEvent({
        kind: "reflection-recorded",
        at,
        reflectionId: reflection.id,
        skillIds: input.skillIds ?? [],
      });

      const updatedAttempt: ChallengeAttempt = {
        ...attempt,
        completedAt: input.attempted === "no" ? undefined : at,
        skippedAt: input.attempted === "no" ? at : undefined,
        postponedUntil: undefined,
        reminderAt: undefined,
        outcome: input.attempted,
        perceivedDifficulty: input.difficulty,
      };
      await repo.put("attempts", updatedAttempt);
      setAttempts((current) => current.map((item) => (item.id === attemptId ? updatedAttempt : item)));

      // The mission lifecycle is the canonical record of what happened outside
      // the app. Recording the outcome advances it to the delayed follow-up;
      // "no opportunity" keeps the mission alive and reschedules instead of
      // being scored as failure.
      const mission = missions.find((item) => item.attemptId === attemptId);
      if (mission) {
        const updatedMission = logLadder(
          mission,
          {
            done: input.attempted === "yes" || input.attempted === "partly",
            theyResponded: ladder?.theyResponded ?? null,
            naturalness: ladder?.naturalness ?? null,
            unpromptedNextTime: ladder?.unpromptedNextTime ?? null,
          },
          at,
        );
        await repo.put("missions", updatedMission);
        setMissions((current) => current.map((item) => (item.id === updatedMission.id ? updatedMission : item)));
      }

      const performance = performanceFromReflection(reflection, signal);
      if (performance && input.attempted !== "no-opportunity" && input.attempted !== "wrong-situation") {
        await applyEvent({
          kind: "challenge-attempted",
          at,
          attemptId,
          skillId: attempt.challenge.skillId,
          outcome: input.attempted,
          difficulty: performance.difficulty,
          performance: performance.performance,
          reliability: performance.reliability,
          comfort: performance.comfort,
        });
      }

      if (todayPlan) {
        const updated = markStepComplete(
          markStepComplete(todayPlan.session, "challenge", at),
          "reflection",
          at,
        );
        await repo.put("sessions", updated);
        setSessions((current) => [...current.filter((item) => item.id !== updated.id), updated]);
        if (updated.completedAt) {
          await applyEvent({ kind: "session-completed", at, sessionId: updated.id, focusSkillId: updated.focusSkillId });
        }
      }

      return screen.verdict === "support" ? { warning: screen.message } : {};
    })();
    void task.catch(() => {
      // A failed save can be retried; a successful one stays locked for this
      // mount so the form cannot append the same evidence twice.
      completionRef.current.delete(attemptId);
    });
    return task;
  }, [attempts, missions, applyEvent, todayPlan]);

  const skipChallenge = useCallback<StoreValue["skipChallenge"]>(async (attemptId, reason) => {
    const at = new Date().toISOString();
    const attempt = attempts.find((item) => item.id === attemptId);
    if (!attempt) return;
    const updated = { ...attempt, skippedAt: at };
    await repo.put("attempts", updated);
    setAttempts((current) => current.map((item) => (item.id === attemptId ? updated : item)));
    await applyEvent({ kind: "challenge-skipped", at, attemptId, skillId: attempt.challenge.skillId, reason });

    // "Not today" is not failure. The mission record closes its attempt and
    // schedules the ordinary follow-up, which will simply ask whether a
    // similar situation has happened since.
    if (reason !== "swapped") {
      const mission = missions.find((item) => item.attemptId === attemptId);
      if (mission && mission.ladder.done === null) {
        const updatedMission = logLadder(
          mission,
          { done: false, theyResponded: null, naturalness: null, unpromptedNextTime: null },
          at,
        );
        await repo.put("missions", updatedMission);
        setMissions((current) => current.map((item) => (item.id === updatedMission.id ? updatedMission : item)));
      }
    }

    // "Not today" closes today's optional mission without treating it as a
    // failed attempt. A swap is different: the replacement remains the active
    // mission, so the daily stage stays open.
    if (reason !== "swapped" && todayPlan) {
      const closed = markStepComplete(
        markStepComplete(todayPlan.session, "challenge", at),
        "reflection",
        at,
      );
      await repo.put("sessions", closed);
      setSessions((current) => [...current.filter((item) => item.id !== closed.id), closed]);
      if (closed.completedAt) {
        await applyEvent({ kind: "session-completed", at, sessionId: closed.id, focusSkillId: closed.focusSkillId });
      }
    }
  }, [attempts, missions, applyEvent, todayPlan]);

  const swapChallenge = useCallback<StoreValue["swapChallenge"]>(async (attemptId) => {
    const attempt = attempts.find((item) => item.id === attemptId);
    if (!attempt) return null;
    const currentSituation =
      attempt.situationId ?? (attempt.challengeId.startsWith("gps.") ? attempt.challengeId.slice(4) : undefined);
    const alternative = todayPlan?.missionPlan?.alternatives.find(
      (situation) => situation.id !== currentSituation,
    );
    await skipChallenge(attemptId, "swapped");
    return assignChallenge(attempt.challenge.skillId, alternative ? { situationId: alternative.id } : undefined);
  }, [attempts, todayPlan, skipChallenge, assignChallenge]);

  const swapMissionContext = useCallback<StoreValue["swapMissionContext"]>(async (attemptId, situationId) => {
    const attempt = attempts.find((item) => item.id === attemptId);
    if (!attempt) return null;
    await skipChallenge(attemptId, "swapped");
    return assignChallenge(attempt.challenge.skillId, { situationId });
  }, [attempts, skipChallenge, assignChallenge]);

  // --- Upcoming situations -------------------------------------------------

  const addUpcomingSituation = useCallback<StoreValue["addUpcomingSituation"]>(
    async (description, when) => {
      const at = new Date().toISOString();
      const analysis = analyseDescription(description);
      // Prefer the date the user typed; fall back to parsing it from the words.
      const typed = when.trim();
      const happensOn = /^\d{4}-\d{2}-\d{2}$/.test(typed)
        ? typed
        : parseWhen(typed === "" ? description : typed, new Date(at)) ??
          // Nothing parsed and no date given: tomorrow is the honest default,
          // and the card shows it plainly so it can be corrected in one tap.
          (() => {
            const d = new Date(at);
            d.setDate(d.getDate() + 1);
            return d.toISOString().slice(0, 10);
          })();

      const situation: UpcomingSituation = {
        id: `upcoming:${newId()}`,
        userId: user?.id ?? LOCAL_USER_ID,
        description: description.trim(),
        happensOn,
        context: analysis.context ?? "work",
        skillIds: analysis.skillIds,
        createdAt: at,
      };
      await repo.put("upcomingSituations", situation);
      setUpcoming((current) => [...current, situation]);
      return { situation, analysis };
    },
    [user],
  );

  const updateUpcomingSituation = useCallback<StoreValue["updateUpcomingSituation"]>(
    async (id, patch) => {
      const existing = upcoming.find((item) => item.id === id);
      if (!existing) return;
      const updated: UpcomingSituation = { ...existing, ...patch };
      await repo.put("upcomingSituations", updated);
      setUpcoming((current) => current.map((item) => (item.id === id ? updated : item)));
    },
    [upcoming],
  );

  const resolveUpcomingSituation = useCallback<StoreValue["resolveUpcomingSituation"]>(
    async (id, outcome) => {
      const existing = upcoming.find((item) => item.id === id);
      if (!existing) return;
      const at = new Date().toISOString();
      const updated: UpcomingSituation = {
        ...existing,
        resolvedAt: at,
        outcome: { ...outcome, recordedAt: at },
      };
      await repo.put("upcomingSituations", updated);
      setUpcoming((current) => current.map((item) => (item.id === id ? updated : item)));
    },
    [upcoming],
  );

  const removeUpcomingSituation = useCallback<StoreValue["removeUpcomingSituation"]>(async (id) => {
    await repo.remove("upcomingSituations", id);
    setUpcoming((current) => current.filter((item) => item.id !== id));
  }, []);

  const answerMissionFollowUp = useCallback<StoreValue["answerMissionFollowUp"]>(async (missionId, answer) => {
    const at = new Date().toISOString();
    const mission = missions.find((item) => item.id === missionId);
    if (!mission) return;
    // Schedule the later retention test against this behaviour's own half-life,
    // so "did it hold?" is asked when fading is actually possible rather than on
    // a fixed day that is far too late for a fragile behaviour and far too early
    // for a well-practised one.
    const state = states.find((item) => item.skillId === mission.skillId);
    const updated = logFollowUp(mission, answer, at, state ? retentionHalfLifeDays(state) : undefined);
    await repo.put("missions", updated);
    setMissions((current) => current.map((item) => (item.id === updated.id ? updated : item)));
  }, [missions, states]);

  const answerMissionRetention = useCallback<StoreValue["answerMissionRetention"]>(async (missionId, answer) => {
    const at = new Date().toISOString();
    const mission = missions.find((item) => item.id === missionId);
    if (!mission) return;
    const updated = logRetentionCheck(mission, answer, at);
    await repo.put("missions", updated);
    setMissions((current) => current.map((item) => (item.id === updated.id ? updated : item)));
  }, [missions]);

  const postponeChallenge = useCallback<StoreValue["postponeChallenge"]>(async (attemptId, days = 1) => {
    const attempt = attempts.find((item) => item.id === attemptId);
    if (!attempt || attempt.completedAt || attempt.skippedAt) return;
    const at = new Date().toISOString();
    const reminder = new Date(at);
    reminder.setUTCDate(reminder.getUTCDate() + Math.max(0, days));
    const updated: ChallengeAttempt = {
      ...attempt,
      // "Tomorrow" means tomorrow where the user is, so the day stamp comes from
      // their own calendar rather than whichever UTC date the instant lands on.
      postponedUntil:
        days > 0 ? localDateFrom(reminder.toISOString(), timezoneOffsetMinutes) : undefined,
      reminderAt: reminder.toISOString(),
    };
    await repo.put("attempts", updated);
    setAttempts((current) => current.map((item) => (item.id === attemptId ? updated : item)));
  }, [attempts, timezoneOffsetMinutes]);

  const correctSkill = useCallback<StoreValue["correctSkill"]>(async (skillId, values) => {
    const at = new Date().toISOString();
    await applyEvent({ kind: "user-corrected-skill", at, skillId, ...values });
    setStates((current) =>
      current.map((state) => (state.skillId === skillId ? applyUserCorrection(state, { ...values, at }) : state)),
    );
  }, [applyEvent]);

  const updatePreference = useCallback<StoreValue["updatePreference"]>(async (patch) => {
    const next: Preference = { ...preference, ...patch, updatedAt: new Date().toISOString() };
    await repo.savePreference(next);
    setPreference(next);
  }, [preference]);

  const startExperiment = useCallback<StoreValue["startExperiment"]>(async (experiment) => {
    await repo.put("experiments", experiment);
    setExperiments((current) => [...current.filter((item) => item.id !== experiment.id), experiment]);
  }, []);

  const recordObservation = useCallback<StoreValue["recordObservation"]>(async (observation) => {
    await repo.put("observations", observation);
    setObservations((current) => [...current, observation]);
  }, []);

  const endExperiment = useCallback<StoreValue["endExperiment"]>(async (experimentId) => {
    const experiment = experiments.find((item) => item.id === experimentId);
    if (!experiment) return;
    const updated = { ...experiment, endedAt: new Date().toISOString() };
    await repo.put("experiments", updated);
    setExperiments((current) => current.map((item) => (item.id === experimentId ? updated : item)));
  }, [experiments]);

  const dismissInsight = useCallback<StoreValue["dismissInsight"]>(async (insightId) => {
    const next = [...new Set([...dismissedInsightIds, insightId])];
    await repo.saveDismissedInsightIds(next);
    setDismissedInsightIds(next);
  }, [dismissedInsightIds]);

  const exportData = useCallback<StoreValue["exportData"]>(async () => {
    const payload = await repo.exportAll(new Date().toISOString());
    return JSON.stringify(payload, null, 2);
  }, []);

  const importData = useCallback<StoreValue["importData"]>(async (json) => {
    let decoded: unknown;
    try {
      decoded = JSON.parse(json);
    } catch {
      throw new Error("This file is not valid JSON.");
    }
    const payload = repo.parseImportPayload(decoded);
    await repo.importAll(payload, new Date().toISOString());
    await load();
  }, [load]);

  const wipeData = useCallback<StoreValue["wipeData"]>(async () => {
    await repo.wipe();
    // "Delete everything" must include the Pulse share: the opt-in flag lives
    // in localStorage, outside the IndexedDB wipe, and a surviving flag would
    // silently re-publish a fresh mirror without ever asking again.
    setRapportPulseOptIn(false);
    clearOnboardingDraft();
    setUser(null);
    setStates([]);
    setEvents([]);
    setGoals([]);
    setAttempts([]);
    setReflections([]);
    setSimulations([]);
    setEvaluations([]);
    setSessions([]);
    setDismissedInsightIds([]);
    setExperiments([]);
    setObservations([]);
    achievementsRef.current = [];
    setAchievements([]);
    setMissions([]);
    setUpcoming([]);
    setPreference(EMPTY_PREFERENCE);
    // Day-scoped state is in memory (or localStorage), not in the wiped stores.
    // Leaving it behind would narrow the next onboarding session to the deleted
    // profile's focus skill and context until a full reload.
    setFocusOverride(null);
    setTodayContextState(null);
    setJustUnlocked([]);
    setLoadError(null);
  }, []);

  const value = useMemo<StoreValue>(
    () => ({
      ready,
      loadError,
      // A load failure leaves `user` null too, but sending someone into
      // onboarding would clear the event log they could not read. Wait for a
      // clean load before deciding the app is fresh.
      needsOnboarding: ready && user === null && !loadError,
      user,
      preference,
      states,
      goals,
      events,
      attempts,
      reflections,
      simulations,
      evaluations,
      sessions,
      insights,
      experiments,
      observations,
      achievements,
      reviews,
      independence,
      transfer,
      behaviourMap,
      bridge,
      missions,
      missionCheckIns,
      missionEvidence,
      upcoming,
      nextSituation,
      upcomingPlans,
      todayContext,
      todayPlan,
      justUnlocked,
      dismissUnlocked: () => setJustUnlocked([]),
      completeOnboarding,
      recordEvidenceEvent,
      setFocus,
      setTodayContext,
      recordLessonRead,
      recordExercise,
      saveSimulation,
      assignChallenge,
      completeChallenge,
      skipChallenge,
      swapChallenge,
      swapMissionContext,
      addUpcomingSituation,
      updateUpcomingSituation,
      resolveUpcomingSituation,
      removeUpcomingSituation,
      answerMissionFollowUp,
      answerMissionRetention,
      postponeChallenge,
      correctSkill,
      updatePreference,
      startExperiment,
      recordObservation,
      endExperiment,
      dismissInsight,
      exportData,
      importData,
      wipeData,
    }),
    [
      ready, loadError, user, preference, states, goals, events, attempts, reflections, simulations, evaluations,
      sessions, insights, experiments, observations, achievements, reviews, independence, transfer,
      behaviourMap, bridge, missions, missionCheckIns, missionEvidence, upcoming, nextSituation, upcomingPlans,
      todayContext, todayPlan, justUnlocked,
      completeOnboarding, setFocus, setTodayContext, recordLessonRead, recordExercise, saveSimulation, assignChallenge,
      completeChallenge, skipChallenge, swapChallenge, swapMissionContext,
      addUpcomingSituation, updateUpcomingSituation, resolveUpcomingSituation, removeUpcomingSituation,
      answerMissionFollowUp,
      answerMissionRetention, postponeChallenge, correctSkill, updatePreference,
      startExperiment, recordObservation, recordEvidenceEvent,
      endExperiment, dismissInsight, exportData, importData, wipeData,
    ],
  );

  return <StoreContext.Provider value={value}>{children}</StoreContext.Provider>;
}

function shiftDays(date: string, days: number): string {
  const value = new Date(`${date}T00:00:00.000Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

export function useStore(): StoreValue {
  const value = useContext(StoreContext);
  if (!value) throw new Error("useStore must be used inside StoreProvider");
  return value;
}
