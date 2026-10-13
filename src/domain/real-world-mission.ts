// ---------------------------------------------------------------------------
// Real-world missions as the centre of the loop — and the single canonical
// lifecycle for them.
//
// The product line is app-time PLUS one real conversation. This module gives
// that conversation a first-class lifecycle instead of a single outcome flag:
//
//   skill -> micro-lesson -> simulation -> REAL MISSION -> outcome ladder
//     -> reflection -> delayed follow-up (same mission, ~5 days) -> retention
//
// Everything about a real-world mission lives here. Challenges are how a
// mission is *assigned*, reflections are how it is *remembered*, but the
// lifecycle state machine — what is due, what counts as success, what evidence
// a mission produced — is this file and nothing else. No other module may
// define a second idea of "a successful mission".
//
// The outcome ladder is deliberately staged — doing it is not the same as it
// landing, and neither is the same as doing it again unprompted:
//
//   1. Did you do it?
//   2. Did they respond?
//   3. How natural did it feel?
//   4. Would you do it again without a prompt?
//
// and the delayed follow-up separates intent from behaviour:
//
//   "Yes, and I did it naturally"            spontaneous use
//   "Yes, but I still had to think about it" emerging transfer
//   "The situation came up but I did not"    an honest miss — recorded, never punished
//   "It has not come up yet"                 silence, not failure
//
// Pure functions over persisted shapes. No I/O.
// ---------------------------------------------------------------------------

import { behaviourLabel } from "./behaviours";
import type { BehaviourKey, ChallengeAttempt, Id, IsoInstant, Reflection } from "./types";
// Type-only: erased at compile time, so this module keeps owning the landing rule
// without creating any runtime dependency on the preparation feature.
import type { UpcomingSituation } from "./preparation";

export const FOLLOW_UP_DAYS = 5;
/**
 * A retention test after the follow-up confirms (or not) that it stuck.
 *
 * This is the fallback used when nothing better is known about the behaviour.
 * A fixed twelve days is only a reasonable guess; see retentionWindowDays for
 * why it should normally come from the behaviour's own half-life instead.
 */
export const RETENTION_TEST_DAYS = 12;

/** Bounds on the calibrated window. Below/above these the test stops meaning anything. */
export const MIN_RETENTION_TEST_DAYS = 7;
export const MAX_RETENTION_TEST_DAYS = 120;

/**
 * How long after the follow-up to ask whether the behaviour has held.
 *
 * The question this answers is "did it fade?", so the test is only meaningful
 * once enough time has passed for fading to be possible. Half of a half-life is
 * the point where retention has dropped to about 0.7 — the behaviour has been
 * asked to survive without practice, but has not yet had every chance to fail.
 *
 * A fixed window cannot do this. `retentionHalfLifeDays` ranges from roughly a
 * week for a new, unreliable behaviour to several months for one that is well
 * practised and has been fitted from realised performance. Testing both on day
 * twelve made one of the two meaningless:
 *
 *   - A fragile behaviour is asked at day 12, long past the point it had faded,
 *     so the answer is "no" regardless of what the user actually did. The test
 *     reports the passage of time, not their skill.
 *   - A solid behaviour is asked at day 12, far too early to have lost anything,
 *     so it passes trivially and manufactures confidence.
 *
 * Both outcomes are worse than not asking, because each one is recorded as
 * evidence. Calibrating to the behaviour's own half-life asks at the moment the
 * answer is actually informative.
 */
export function retentionWindowDays(halfLifeDays: number): number {
  if (!Number.isFinite(halfLifeDays) || halfLifeDays <= 0) return RETENTION_TEST_DAYS;
  const days = Math.round(halfLifeDays * 0.5);
  return Math.min(MAX_RETENTION_TEST_DAYS, Math.max(MIN_RETENTION_TEST_DAYS, days));
}


export interface MissionLadder {
  /** Stage 1 — did the real-world action happen at all? */
  done: boolean | null;
  /** Stage 2 — did the other person visibly respond? */
  theyResponded: "yes" | "no" | "unclear" | null;
  /** Stage 3 — 1–5, how natural did it feel in the moment? */
  naturalness: 1 | 2 | 3 | 4 | 5 | null;
  /** Stage 4 — would you repeat it without an app prompt? */
  unpromptedNextTime: "yes" | "not-yet" | "no" | null;
}

/**
 * The delayed follow-up is the honest half of the ladder: it asks what
 * actually happened later, in ordinary life, rather than what the user
 * intended in the moment.
 */
export const MISSION_FOLLOW_UP_ANSWERS = [
  "natural",
  "effortful",
  "missed",
  "no-opportunity",
] as const;
export type MissionFollowUpAnswer = (typeof MISSION_FOLLOW_UP_ANSWERS)[number];

export const MISSION_FOLLOW_UP_LABELS: Record<MissionFollowUpAnswer, string> = {
  natural: "Yes, and I did it naturally",
  effortful: "Yes, but I still had to think about it",
  missed: "The situation came up but I did not do it",
  "no-opportunity": "It has not come up yet",
};

export interface MissionRecord {
  id: Id;
  attemptId: Id;
  behaviour: BehaviourKey;
  skillId: Id;
  assignedAt: string;
  /** Named situation this mission came from, when there was one. */
  situationId?: string;
  /** When stage 1+ was logged as done in a real interaction. */
  completedRealAt: string | null;
  ladder: MissionLadder;
  followUpDueAt: string | null;
  followUpCompletedAt: string | null;
  /** The delayed follow-up's answer — behaviour later, not intent in the moment. */
  followUpAnswer: MissionFollowUpAnswer | null;
  /** Set once a post-follow-up simulation or second mission is scored. */
  retentionCheckedAt: string | null;
  /**
   * When the retention check comes due, decided from the behaviour's own
   * half-life when the follow-up was logged. Older records predate this and fall
   * back to the fixed window.
   */
  retentionDueAt?: string | null;
  /** The retention check's answer: did the behaviour hold after the gap? */
  retentionAnswer: MissionFollowUpAnswer | null;
}

export function newMission(attempt: ChallengeAttempt, now: string): MissionRecord {
  // Kept in the signature so callers can stamp mission creation consistently
  // when the record gains time-derived fields; assignment time remains the
  // challenge's actual persisted timestamp.
  void now;
  return {
    id: `mission:${attempt.id}`,
    attemptId: attempt.id,
    behaviour: (attempt.challenge.behaviour ?? "empathy") as BehaviourKey,
    skillId: attempt.challenge.skillId,
    assignedAt: attempt.assignedAt,
    ...(attempt.situationId ? { situationId: attempt.situationId } : {}),
    completedRealAt: null,
    ladder: { done: null, theyResponded: null, naturalness: null, unpromptedNextTime: null },
    followUpDueAt: null,
    followUpCompletedAt: null,
    followUpAnswer: null,
    retentionCheckedAt: null,
    retentionAnswer: null,
  };
}

/**
 * Per-behaviour mission phrasing: the concrete real-world ask, not the
 * skill name. Unknown behaviours fall back to the challenge's own objective.
 */
const MISSION_TEMPLATES: Partial<Record<BehaviourKey, string>> = {
  inclusion: "During one group conversation today, directly invite someone who has spoken less by asking them a specific question.",
  floorEntry: "In one group conversation today, enter while two people are already talking — on their topic, not a new one.",
  empathy: "In one conversation today, name how the other person seems to feel before offering any view or advice.",
  followUpQuality: "In one conversation today, ask one follow-up question about something they said before changing topic.",
  listening: "In one conversation today, say back what you heard in your own words before responding.",
  relevance: "In your next conversation, reply to something they just said before adding anything new.",
  clarity: "In one conversation today, land your point in the first sentence — no build-up, no hedging.",
  topicTransitions: "In one conversation today, bridge a topic change with 'that reminds me' or similar instead of jumping.",
  questionQuality: "In one conversation today, ask one open question (how/what/why) instead of a yes/no question.",
  reciprocity: "After each question you ask today, offer something about yourself before asking another.",
  contribution: "In one group conversation today, speak up within the first ten minutes rather than waiting to be asked.",
  assertiveness: "Say one clear no today — state your position once with one reason, without over-apologising.",
  conversationalRepair: "Notice one miscommunication today and repair it out loud by restating what you meant.",
  interruptionHandling: "If someone talks over you today, return calmly to your unfinished sentence once.",
};

export function missionText(behaviour: BehaviourKey, fallbackObjective: string): string {
  return MISSION_TEMPLATES[behaviour] ?? fallbackObjective;
}

/** Log the staged outcome. Stages 2–4 are only asked when stage 1 happened. */
export function logLadder(
  mission: MissionRecord,
  ladder: MissionLadder,
  now: string,
): MissionRecord {
  if (!ladder.done) {
    // An honest "didn't do it" keeps the mission live and reschedules.
    return {
      ...mission,
      ladder,
      completedRealAt: null,
      followUpDueAt: new Date(Date.parse(now) + FOLLOW_UP_DAYS * 86_400_000).toISOString(),
    };
  }
  return {
    ...mission,
    completedRealAt: now,
    ladder: { ...ladder },
    followUpDueAt: new Date(Date.parse(now) + FOLLOW_UP_DAYS * 86_400_000).toISOString(),
  };
}

/**
 * The delayed follow-up. Recording "it has not come up yet" is a complete and
 * valid answer: it produces no evidence in either direction and is never
 * counted against the user.
 */
export function logFollowUp(
  mission: MissionRecord,
  answer: MissionFollowUpAnswer,
  now: string,
  /**
   * The behaviour's own retention half-life in days, when it is known. Supplying
   * it schedules the retention test at a point where "did it hold?" can still be
   * answered honestly; omitting it keeps the original fixed window.
   */
  halfLifeDays?: number,
): MissionRecord {
  // Without a half-life, reproduce the original schedule exactly: the retention
  // test fell RETENTION_TEST_DAYS - FOLLOW_UP_DAYS after the follow-up was
  // answered, not RETENTION_TEST_DAYS after it. The follow-up has already
  // consumed the first stretch of the window.
  const window = halfLifeDays === undefined
    ? RETENTION_TEST_DAYS - FOLLOW_UP_DAYS
    : retentionWindowDays(halfLifeDays);
  return {
    ...mission,
    followUpAnswer: answer,
    followUpCompletedAt: now,
    retentionDueAt: new Date(Date.parse(now) + window * 86_400_000).toISOString(),
  };
}

/** The retention check: did the behaviour hold after the gap? */
export function logRetentionCheck(
  mission: MissionRecord,
  answer: MissionFollowUpAnswer,
  now: string,
): MissionRecord {
  return {
    ...mission,
    retentionAnswer: answer,
    retentionCheckedAt: now,
  };
}

export type MissionStage =
  | "awaiting-outcome"
  | "awaiting-reflection"
  | "follow-up-pending"
  | "follow-up-due"
  | "retention-test-due"
  | "complete";

/** What the UI should present right now for this mission. */
export function missionStage(mission: MissionRecord, now: string): MissionStage {
  // No outcome recorded yet at all. Once one is — including an honest "didn't
  // do it" — the mission moves into its follow-up schedule rather than sitting
  // unfinished forever.
  if (mission.ladder.done === null) return "awaiting-outcome";
  if (!mission.followUpDueAt) return "awaiting-reflection";
  if (!mission.followUpCompletedAt) {
    return Date.parse(now) >= Date.parse(mission.followUpDueAt) ? "follow-up-due" : "follow-up-pending";
  }
  if (!mission.retentionCheckedAt) {
    // Records written before the window was calibrated carry no retentionDueAt;
    // they keep the original schedule rather than jumping to a new one after the
    // fact, so a user's existing history stays consistent with what was asked of
    // them at the time.
    const retentionDue = mission.retentionDueAt
      ? Date.parse(mission.retentionDueAt)
      : Date.parse(mission.followUpCompletedAt) + (RETENTION_TEST_DAYS - FOLLOW_UP_DAYS) * 86_400_000;
    return Date.parse(now) >= retentionDue ? "retention-test-due" : "follow-up-pending";
  }
  return "complete";
}

// ---------------------------------------------------------------------------
// Evidence tiers.
//
// One ladder answer is a moment. A follow-up is a later week. A retention
// check is a later month. The tier is the strongest thing this mission can
// honestly claim, and every consumer — the transfer map, independence, the
// Progress page — reads the tier rather than re-deciding what a mission meant.
// ---------------------------------------------------------------------------

export type MissionEvidenceTier =
  | "not-attempted"
  | "attempt"
  | "landing"
  | "emerging"
  | "spontaneous"
  | "retained";

export const MISSION_TIER_LABELS: Record<MissionEvidenceTier, string> = {
  "not-attempted": "Not attempted yet",
  attempt: "Tried once",
  landing: "Worked in real life",
  emerging: "Coming back with effort",
  spontaneous: "Used it without being prompted",
  retained: "Still holding after a gap",
};

const TIER_RANK: Record<MissionEvidenceTier, number> = {
  "not-attempted": 0,
  attempt: 1,
  landing: 2,
  emerging: 3,
  spontaneous: 4,
  retained: 5,
};

function heldLater(answer: MissionFollowUpAnswer | null): boolean {
  return answer === "natural" || answer === "effortful";
}

export function missionEvidenceTier(mission: MissionRecord): MissionEvidenceTier {
  if (mission.ladder.done !== true) return "not-attempted";
  const landed =
    mission.ladder.theyResponded === "yes" ||
    (typeof mission.ladder.naturalness === "number" && mission.ladder.naturalness >= 3);
  if (heldLater(mission.retentionAnswer)) return "retained";
  if (mission.followUpAnswer === "natural" || mission.retentionAnswer === "natural") return "spontaneous";
  if (mission.followUpAnswer === "effortful") return "emerging";
  return landed ? "landing" : "attempt";
}

export function tierAtLeast(tier: MissionEvidenceTier, minimum: MissionEvidenceTier): boolean {
  return TIER_RANK[tier] >= TIER_RANK[minimum];
}

export type MissionVerdictTier = "full" | "partial" | "attempted-only" | "not-attempted";

/** Tiered verdict from the ladder — richer than a binary pass/fail. */
export function missionVerdict(mission: MissionRecord): { tier: MissionVerdictTier; note: string } {
  const { done, theyResponded, naturalness, unpromptedNextTime } = mission.ladder;
  if (done !== true) {
    return { tier: "not-attempted", note: "Not attempted yet — the mission stays live and rescheduled." };
  }
  const responded = theyResponded === "yes";
  const naturalish = typeof naturalness === "number" && naturalness >= 3;
  const wouldRepeat = unpromptedNextTime === "yes";

  if (responded && wouldRepeat && (naturalness === null || naturalish)) {
    return { tier: "full", note: "Done, it landed, and you would repeat it unprompted." };
  }
  if (responded || naturalish) {
    return {
      tier: "partial",
      note:
        typeof naturalness === "number" && !naturalish
          ? `It landed partially and felt forced (${naturalness}/5). Naturalness is the next target.`
          : responded
            ? "It landed partially — worth repeating within the follow-up window."
            : "You did it, but it felt forced. Naturalness is the next target.",
    };
  }
  return { tier: "attempted-only", note: "Attempted without a visible response — try a smaller, more specific version." };
}

/**
 * Retention comparison between the original real-world performance proxy
 * (ladder-based tier score) and a later test (a scored simulation or a
 * repeated mission verdict).
 */
export function retentionOutcome(tierAtFollowUp: MissionVerdictTier, tierOriginal: MissionVerdictTier): "held" | "improved" | "faded" {
  const rank: Record<MissionVerdictTier, number> = { full: 3, partial: 2, "attempted-only": 1, "not-attempted": 0 };
  if (rank[tierAtFollowUp] > rank[tierOriginal]) return "improved";
  if (rank[tierAtFollowUp] < rank[tierOriginal]) return "faded";
  return "held";
}

// ---------------------------------------------------------------------------
// Delayed follow-ups, surfaced when due.
//
// A follow-up is offered at most once per checkpoint: a mission is either
// follow-up-due or retention-test-due, never both, and once answered it does
// not reappear. "It has not come up yet" is an answer that closes the
// checkpoint — silence is recorded as silence, not upgraded into a failure by
// asking again tomorrow.
// ---------------------------------------------------------------------------

export interface MissionCheckin {
  mission: MissionRecord;
  kind: "follow-up" | "retention";
  /** The whole question, ready to show. */
  question: string;
  options: { value: MissionFollowUpAnswer; label: string }[];
}

const CHECKIN_OPTIONS = MISSION_FOLLOW_UP_ANSWERS.map((value) => ({
  value,
  label: MISSION_FOLLOW_UP_LABELS[value],
}));

function daysSince(from: IsoInstant, now: IsoInstant): number {
  return Math.max(1, Math.round((Date.parse(now) - Date.parse(from)) / 86_400_000));
}

export function missionFollowUpQuestion(mission: MissionRecord, now: IsoInstant): string {
  const when = mission.completedRealAt ?? mission.assignedAt;
  const days = daysSince(when, now);
  return `${days} day${days === 1 ? "" : "s"} ago you practised ${behaviourLabel(mission.behaviour)}. Has a similar situation happened since?`;
}

export function missionRetentionQuestion(mission: MissionRecord): string {
  return `Last check-in you were using ${behaviourLabel(mission.behaviour)} outside the app. Has it come up again since — and did it hold without practice?`;
}

/** Every check-in that is due right now, oldest first — one per mission at most. */
export function dueMissionCheckins(missions: MissionRecord[], now: IsoInstant): MissionCheckin[] {
  const due: MissionCheckin[] = [];
  for (const mission of missions) {
    const stage = missionStage(mission, now);
    if (stage === "follow-up-due") {
      due.push({
        mission,
        kind: "follow-up",
        question: missionFollowUpQuestion(mission, now),
        options: CHECKIN_OPTIONS,
      });
    } else if (stage === "retention-test-due") {
      due.push({
        mission,
        kind: "retention",
        question: missionRetentionQuestion(mission),
        options: CHECKIN_OPTIONS,
      });
    }
  }
  return due.sort((a, b) => a.mission.assignedAt.localeCompare(b.mission.assignedAt));
}

// ---------------------------------------------------------------------------
// Evidence a mission produced. This is the only translation layer between
// mission history and the independence model, so the store never counts a
// completed easy mission as unprompted behaviour again.
// ---------------------------------------------------------------------------

export interface MissionEvidenceCounts {
  /** Missions where the behaviour happened at all. */
  attempts: number;
  /** Missions where it happened AND landed — real-world success, self-reported. */
  landings: number;
  /**
   * Missions with later evidence of use without a Rapport prompt: a delayed
   * follow-up or retention check reporting "I did it naturally". Intent at the
   * time ("would do it again unprompted") is NOT counted here.
   */
  unprompted: number;
  /** Missions where the behaviour held again after the gap. */
  retained: number;
  /** Follow-ups that honestly reported the situation never arose. Never failure. */
  noOpportunity: number;
}

/**
 * The bar a real-world report has to clear to count as a landing: the behaviour
 * happened, and the moment was not rated as hard. Deliberately one number in one
 * place, because "landed" has to mean the same thing for every source that can
 * claim it.
 */
const LANDING_MAX_DIFFICULTY = 3;

/**
 * Did a real-world attempt produce a landing, judged from the attempt record?
 *
 * The outcome must be an explicit yes or partly. "No opportunity" and "wrong
 * situation" are answers about the world, not about the person: the user is
 * reporting that the moment never came up, or that a different skill was
 * needed. Counting those as success is how a landing count becomes a number
 * that only goes up — and it would tell someone their skills are landing
 * outside the app on the strength of a report that they never got to use them.
 *
 * The mastery path already excludes these two outcomes (store.tsx); this keeps
 * the landing count consistent with it.
 */
export function attemptLanded(attempt: ChallengeAttempt): boolean {
  if (attempt.completedAt === undefined) return false;
  if (attempt.outcome !== "yes" && attempt.outcome !== "partly") return false;
  if (typeof attempt.perceivedDifficulty !== "number") return false;
  return attempt.perceivedDifficulty <= LANDING_MAX_DIFFICULTY;
}

/**
 * Did a prepared situation produce a real-world landing?
 *
 * A situation the user prepared for is a real conversation like any other, so it
 * clears the same bar a mission does rather than a softer one for being newer:
 * the behaviour was actually used, and the moment was not rated as hard. Partial
 * use counts — the bar is "it happened", not "it was perfect".
 *
 * The difficulty rating is required. A one-tap "I did it" cannot distinguish a
 * moment that landed from one the user got through by the skin of their teeth,
 * and reading it in the user's favour is how a landing count becomes a number
 * that only goes up.
 */
export function situationLanded(situation: UpcomingSituation): boolean {
  const outcome = situation.outcome;
  if (!outcome) return false;
  if (outcome.usedTheSkills !== "yes" && outcome.usedTheSkills !== "partly") return false;
  if (typeof outcome.difficulty !== "number") return false;
  return outcome.difficulty <= LANDING_MAX_DIFFICULTY;
}

/**
 * Real-world landing count over the whole record. Each mission counts at most
 * once, if EITHER its ladder/follow-up says it landed OR its recorded outcome
 * says it worked at a manageable difficulty — so the two self-report sources
 * can never double-count the same mission.
 *
 * Prepared situations are added on top: they are separate real-world attempts
 * with their own record, so there is nothing to de-duplicate against. Pass them
 * in and a presentation the user prepared for and then handled counts toward
 * their real-world evidence, exactly as a completed mission does.
 */
export function realWorldLandingCount(
  attempts: readonly ChallengeAttempt[],
  missions: readonly MissionRecord[],
  situations: readonly UpcomingSituation[] = [],
): number {
  const byAttempt = new Map(missions.map((mission) => [mission.attemptId, mission]));
  let count = 0;
  for (const attempt of attempts) {
    const mission = byAttempt.get(attempt.id);
    const tierLanded = mission ? tierAtLeast(missionEvidenceTier(mission), "landing") : false;
    const outcomeLanded = attemptLanded(attempt);
    if (tierLanded || outcomeLanded) count += 1;
  }
  return count + situations.filter(situationLanded).length;
}

export function missionEvidenceCounts(missions: MissionRecord[]): MissionEvidenceCounts {
  const counts: MissionEvidenceCounts = {
    attempts: 0,
    landings: 0,
    unprompted: 0,
    retained: 0,
    noOpportunity: 0,
  };
  for (const mission of missions) {
    const tier = missionEvidenceTier(mission);
    if (tier !== "not-attempted") counts.attempts += 1;
    if (tierAtLeast(tier, "landing")) counts.landings += 1;
    if (tier === "spontaneous" || tier === "retained") counts.unprompted += 1;
    if (tier === "retained") counts.retained += 1;
    if (mission.followUpAnswer === "no-opportunity" || mission.retentionAnswer === "no-opportunity") {
      counts.noOpportunity += 1;
    }
  }
  return counts;
}

// ---------------------------------------------------------------------------
// Reconciliation with history.
//
// Missions are created at assignment, but attempts written by older versions
// of the app (or restored from a backup) have no mission row. One pass over
// the attempt history derives them deterministically, so the lifecycle covers
// the whole record rather than only what happened after this version shipped.
// ---------------------------------------------------------------------------

export function reconcileMissions(
  attempts: readonly ChallengeAttempt[],
  reflections: readonly Reflection[],
  existing: readonly MissionRecord[],
  now: IsoInstant,
): MissionRecord[] {
  const byId = new Map(existing.map((mission) => [mission.id, mission]));
  const result = [...existing];
  for (const attempt of attempts) {
    const id = `mission:${attempt.id}`;
    if (byId.has(id)) continue;
    let mission = newMission(attempt, now);
    const reflection = reflections
      .filter((item) => item.subject.kind === "challenge" && item.subject.attemptId === attempt.id)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
    if (reflection) {
      const done = reflection.attempted === "yes" || reflection.attempted === "partly";
      mission = logLadder(
        mission,
        {
          done,
          theyResponded: null,
          naturalness: null,
          unpromptedNextTime: null,
        },
        reflection.createdAt,
      );
    }
    byId.set(id, mission);
    result.push(mission);
  }
  return result;
}
