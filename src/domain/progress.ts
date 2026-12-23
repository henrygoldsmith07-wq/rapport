import { stateFor, stateIsConfident } from "./mastery";
import { daysBetween, localDateFrom } from "./scheduling";
import { DOMAIN_LABELS, getSkill } from "./skills";
import type { DomainEvent } from "./events";
import type { ChallengeAttempt, Id, IsoDate, SkillDomain, UserSkillState } from "./types";

// ---------------------------------------------------------------------------
// Progress.
//
// There is no overall score. A single "social ability" number would be the most
// engaging thing in the product and the most dishonest: the underlying skills
// are not commensurable, the measurement error is large, and one number invites
// exactly the self-evaluation the product is trying to move people away from.
//
// So progress is reported as separate, checkable quantities — counts of things
// done, and per-skill movement with the evidence attached. Where a number is an
// estimate rather than a count, it is labelled as one.
// ---------------------------------------------------------------------------

export interface ActivityCounts {
  simulations: number;
  /**
   * Every real-world check-in that was recorded, including the ones the user
   * answered "no" to. This is app usage, not evidence.
   */
  challengesLogged: number;
  /**
   * Real-world attempts that actually happened: the user reported using the
   * behaviour. A check-in answered "no" is not an attempt — the moment never
   * came — so counting it as one would tell the user they tried something they
   * have just said they did not try.
   */
  challengesAttempted: number;
  /**
   * Attempts the user reported completing outright ("yes", rather than
   * "partly"). "Partly" is an attempt that happened, but it is not a completed
   * one.
   */
  challengesCompleted: number;
  reflections: number;
  lessons: number;
  sessions: number;
  skillsPractised: number;
}

export function countActivity(events: DomainEvent[], since?: IsoDate, timezoneOffsetMinutes = 0): ActivityCounts {
  const inWindow = since
    ? events.filter((event) => localDateFrom(event.at, timezoneOffsetMinutes) >= since)
    : events;
  const skills = new Set<Id>();
  let simulations = 0;
  let challengesLogged = 0;
  let challengesAttempted = 0;
  let challengesCompleted = 0;
  let reflections = 0;
  let lessons = 0;
  let sessions = 0;

  for (const event of inWindow) {
    switch (event.kind) {
      case "simulation-evaluated":
        simulations += 1;
        event.skillIds.forEach((id) => skills.add(id));
        break;
      case "challenge-attempted":
        challengesLogged += 1;
        // "Did you attempt it? — No" is not an attempt. The event stays in the
        // log, because a logged non-attempt is information about confidence,
        // but it must not be counted as something the user did.
        if (event.outcome === "no") break;
        challengesAttempted += 1;
        if (event.outcome === "yes") challengesCompleted += 1;
        skills.add(event.skillId);
        break;
      case "lesson-read":
        lessons += 1;
        skills.add(event.skillId);
        break;
      case "reflection-recorded":
        reflections += 1;
        break;
      case "session-completed":
        sessions += 1;
        break;
      default:
        break;
    }
  }

  return {
    simulations,
    challengesLogged,
    challengesAttempted,
    challengesCompleted,
    reflections,
    lessons,
    sessions,
    skillsPractised: skills.size,
  };
}

export interface ConsistencyStats {
  /** Distinct days with any training in the window. */
  activeDays: number;
  windowDays: number;
  /** Consecutive days up to today. Never used to punish — see gamification.ts. */
  currentStreak: number;
  longestStreak: number;
  /** Most common day of week for training, or null when there is not enough data. */
  usualDay: string | null;
}

export function consistency(events: DomainEvent[], now: string, windowDays = 28, timezoneOffsetMinutes = 0): ConsistencyStats {
  // Bucket "today" the same way the events are bucketed: by the user's offset,
  // not the machine's timezone. Otherwise a late-evening session can belong to
  // a different day from the instant the streak is measured at.
  const today = localDateFrom(now, timezoneOffsetMinutes);
  const days = new Set(
    events
      .map((event) => localDateFrom(event.at, timezoneOffsetMinutes))
      .filter((date) => daysBetween(date, today) <= windowDays && daysBetween(date, today) >= 0),
  );
  const sorted = [...days].sort();

  let longest = 0;
  let running = 0;
  let previous: string | null = null;
  for (const date of sorted) {
    running = previous && daysBetween(previous, date) === 1 ? running + 1 : 1;
    longest = Math.max(longest, running);
    previous = date;
  }

  let current = 0;
  for (let offset = 0; ; offset += 1) {
    const date = shiftDate(today, -offset);
    if (days.has(date)) current += 1;
    // An empty today ends the run. Skipping it let yesterday's streak survive
    // into today and the UI assert "Trained today." with no activity today.
    else break;
  }

  const weekdayCounts = new Map<string, number>();
  for (const date of sorted) {
    const label = new Date(`${date}T00:00:00Z`).toLocaleDateString("en-GB", { weekday: "long", timeZone: "UTC" });
    weekdayCounts.set(label, (weekdayCounts.get(label) ?? 0) + 1);
  }
  const usual = [...weekdayCounts.entries()].sort((a, b) => b[1] - a[1])[0];

  return {
    activeDays: days.size,
    windowDays,
    currentStreak: current,
    longestStreak: longest,
    usualDay: usual && usual[1] >= 3 ? usual[0] : null,
  };
}

function shiftDate(date: IsoDate, days: number): IsoDate {
  const d = new Date(`${date}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export interface SkillProgress {
  skillId: Id;
  name: string;
  domain: SkillDomain;
  mastery: number;
  masteryDelta: number;
  confidence: number;
  confidenceDelta: number;
  state: ReturnType<typeof stateFor>;
  /** False when the app is still guessing — the UI must say so. */
  confidentEstimate: boolean;
  attempts: number;
  lastPractisedAt?: string;
  retention: number;
}

/**
 * Per-skill movement over a window, by re-folding the log to the window start
 * and comparing. This is why the event log exists.
 */
export function skillProgress(
  current: UserSkillState[],
  atWindowStart: UserSkillState[],
  minAttempts = 1,
): SkillProgress[] {
  const before = new Map(atWindowStart.map((state) => [state.skillId, state]));
  return current
    .filter((state) => state.attemptCount >= minAttempts)
    .map((state) => {
      const skill = getSkill(state.skillId);
      const previous = before.get(state.skillId);
      return {
        skillId: state.skillId,
        name: skill?.name ?? state.skillId,
        domain: skill?.domain ?? "conversation",
        mastery: state.mastery,
        masteryDelta: state.mastery - (previous?.mastery ?? state.mastery),
        confidence: state.confidence,
        confidenceDelta: state.confidence - (previous?.confidence ?? state.confidence),
        state: stateFor(state.mastery),
        confidentEstimate: stateIsConfident(state),
        attempts: state.attemptCount,
        lastPractisedAt: state.lastPractisedAt,
        retention: state.retentionEstimate,
      };
    })
    .sort((a, b) => Math.abs(b.masteryDelta) - Math.abs(a.masteryDelta));
}

export interface DifficultyTrend {
  skillId: Id;
  name: string;
  earlierAverage: number;
  recentAverage: number;
  samples: number;
  /** The sentence the brief asks for, or null when there is not enough data. */
  statement: string | null;
}

/**
 * Whether a check-in carries a difficulty rating for a moment that actually
 * happened. The form asks for a 1-5 rating for every outcome, including "no",
 * "no opportunity" and "wrong situation" — a moment that never happened is
 * silence, not a failed attempt, so difficulty comparisons must exclude them.
 */
export function isRatedAttempt(attempt: ChallengeAttempt): boolean {
  if (attempt.perceivedDifficulty === undefined) return false;
  return attempt.outcome !== "no" && attempt.outcome !== "no-opportunity" && attempt.outcome !== "wrong-situation";
}

/**
 * Difficulty progression from the user's own 1-5 ratings. This is the metric
 * that most directly answers "is this working?", because it is reported by the
 * person doing the thing rather than inferred by the app.
 */
export function difficultyTrends(attempts: ChallengeAttempt[], minSamples = 4): DifficultyTrend[] {
  const bySkill = new Map<Id, ChallengeAttempt[]>();
  for (const attempt of attempts) {
    if (!isRatedAttempt(attempt)) continue;
    const list = bySkill.get(attempt.challenge.skillId) ?? [];
    list.push(attempt);
    bySkill.set(attempt.challenge.skillId, list);
  }

  const trends: DifficultyTrend[] = [];
  for (const [skillId, list] of bySkill) {
    if (list.length < minSamples) continue;
    const ordered = [...list].sort((a, b) => a.assignedAt.localeCompare(b.assignedAt));
    const half = Math.floor(ordered.length / 2);
    const earlier = ordered.slice(0, half);
    const recent = ordered.slice(half);
    const earlierAverage = mean(earlier.map((item) => item.perceivedDifficulty ?? 0));
    const recentAverage = mean(recent.map((item) => item.perceivedDifficulty ?? 0));
    const skill = getSkill(skillId);
    const drop = earlierAverage - recentAverage;
    trends.push({
      skillId,
      name: skill?.name ?? skillId,
      earlierAverage,
      recentAverage,
      samples: ordered.length,
      statement:
        Math.abs(drop) >= 0.7
          ? `${skill?.name ?? skillId} challenges that averaged ${earlierAverage.toFixed(1)}/5 now average ${recentAverage.toFixed(1)}/5 (${ordered.length} attempts).`
          : null,
    });
  }
  return trends.sort((a, b) => b.earlierAverage - b.recentAverage - (a.earlierAverage - a.recentAverage));
}

/**
 * The trends that answer "is it getting easier?".
 *
 * A trend that went the other way is a real fact and worth showing, but it is
 * not an answer to this question — so the two directions are kept apart here
 * rather than in the view, where a heading would end up answering a question
 * it does not address.
 */
export function easierTrends(trends: DifficultyTrend[]): DifficultyTrend[] {
  return trends.filter((trend) => trend.recentAverage < trend.earlierAverage);
}

/** The trends that answer "is it getting harder?". */
export function harderTrends(trends: DifficultyTrend[]): DifficultyTrend[] {
  return trends.filter((trend) => trend.recentAverage > trend.earlierAverage);
}

function mean(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

export interface DomainSummary {
  domain: SkillDomain;
  label: string;
  practised: number;
  total: number;
  averageMastery: number;
  /** Whether enough evidence exists to say anything at all about this domain. */
  hasEvidence: boolean;
}

export function domainSummaries(states: UserSkillState[]): DomainSummary[] {
  const byDomain = new Map<SkillDomain, UserSkillState[]>();
  for (const state of states) {
    const skill = getSkill(state.skillId);
    if (!skill) continue;
    const list = byDomain.get(skill.domain) ?? [];
    list.push(state);
    byDomain.set(skill.domain, list);
  }
  return [...byDomain.entries()].map(([domain, list]) => {
    const practised = list.filter((state) => state.attemptCount > 0);
    return {
      domain,
      label: DOMAIN_LABELS[domain],
      practised: practised.length,
      total: list.length,
      averageMastery: practised.length ? mean(practised.map((state) => state.mastery)) : 0,
      hasEvidence: practised.length > 0,
    };
  });
}

/** Real-world practice frequency — the number the product is ultimately judged on. */
export function realWorldFrequency(
  attempts: ChallengeAttempt[],
  now: string,
  windowDays = 28,
  /** The user's UTC offset. An attempt after midnight local is "today", not tomorrow. */
  timezoneOffsetMinutes = 0,
): {
  attempts: number;
  perWeek: number;
  completionRate: number;
} {
  const today = localDateFrom(now, timezoneOffsetMinutes);
  // Only a moment that actually happened is real-world practice: "no",
  // "no-opportunity" and "wrong-situation" are check-ins about the world, not
  // attempts, and the store stamps completedAt on the last two all the same.
  // "Partly" is an attempt that happened but not a completion; only "yes" is
  // (the same split countActivity uses).
  const recent = attempts.filter(
    (attempt) =>
      (attempt.outcome === "yes" || attempt.outcome === "partly") &&
      daysBetween(localDateFrom(attempt.assignedAt, timezoneOffsetMinutes), today) <= windowDays,
  );
  const finished = recent.filter((attempt) => attempt.outcome === "yes");
  return {
    attempts: recent.length,
    perWeek: Number(((recent.length / windowDays) * 7).toFixed(1)),
    completionRate: recent.length ? finished.length / recent.length : 0,
  };
}
