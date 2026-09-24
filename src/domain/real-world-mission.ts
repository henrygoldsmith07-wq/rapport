// ---------------------------------------------------------------------------
// Real-world missions as the centre of the loop.
//
// The product line is app-time PLUS one real conversation. This module gives
// that conversation a first-class lifecycle instead of a single outcome flag:
//
//   skill -> micro-lesson -> simulation -> REAL MISSION -> outcome ladder
//     -> reflection -> delayed follow-up (same mission, ~5 days) -> retention
//
// The outcome ladder is deliberately staged — doing it is not the same as it
// landing, and neither is the same as doing it again unprompted:
//
//   1. Did you do it?
//   2. Did they respond?
//   3. How natural did it feel?
//   4. Would you do it again without a prompt?
//
// Pure functions over persisted shapes. No I/O.
// ---------------------------------------------------------------------------

import type { BehaviourKey, ChallengeAttempt, Id } from "./types";

export const FOLLOW_UP_DAYS = 5;
/** A retention test after the follow-up confirms (or not) that it stuck. */
export const RETENTION_TEST_DAYS = 12;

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

export interface MissionRecord {
  id: Id;
  attemptId: Id;
  behaviour: BehaviourKey;
  skillId: Id;
  assignedAt: string;
  /** When stage 1+ was logged as done in a real interaction. */
  completedRealAt: string | null;
  ladder: MissionLadder;
  followUpDueAt: string | null;
  followUpCompletedAt: string | null;
  /** Set once a post-follow-up simulation or second mission is scored. */
  retentionCheckedAt: string | null;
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
    completedRealAt: null,
    ladder: { done: null, theyResponded: null, naturalness: null, unpromptedNextTime: null },
    followUpDueAt: null,
    followUpCompletedAt: null,
    retentionCheckedAt: null,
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

export type MissionStage =
  | "awaiting-outcome"
  | "awaiting-reflection"
  | "follow-up-pending"
  | "follow-up-due"
  | "retention-test-due"
  | "complete";

/** What the UI should present right now for this mission. */
export function missionStage(mission: MissionRecord, now: string): MissionStage {
  if (mission.ladder.done !== true) return "awaiting-outcome";
  if (!mission.followUpDueAt) return "awaiting-reflection";
  if (!mission.followUpCompletedAt) {
    return Date.parse(now) >= Date.parse(mission.followUpDueAt) ? "follow-up-due" : "follow-up-pending";
  }
  if (!mission.retentionCheckedAt) {
    const retentionDue = Date.parse(mission.followUpCompletedAt) + (RETENTION_TEST_DAYS - FOLLOW_UP_DAYS) * 86_400_000;
    return Date.parse(now) >= retentionDue ? "retention-test-due" : "follow-up-pending";
  }
  return "complete";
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
