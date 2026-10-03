import { behaviourLabel } from "./behaviours";
import type {
  BehaviourKey,
  Challenge,
  ChallengeAttempt,
  Id,
  Reflection,
  SocialGpsCheckin,
  TrainingContext,
  UserSkillState,
} from "./types";

// ---------------------------------------------------------------------------
// Situational transfer.
//
// Independence is the product's central claim, and until now it rested on two
// weak foundations: a closed transfer loop computed from transcripts Rapport
// scored itself, and real-world missions whose only record was "did you do it"
// and a 1-5 difficulty. Neither says anything about *where* a behaviour holds.
//
// This module is the cheap half of the answer: after a real mission in a named
// situation, three questions — did the moment come up, did they try it, did the
// conversation continue, how hard was it. That yields a situation-by-situation
// map, which is what makes "does this travel?" a question rather than a guess.
//
// Two constraints shape everything here.
//
// First, this is a self-report and the copy says so wherever the number
// appears. Nobody else was in the room; the person answering is the same person
// the app is trying to help, and their recollection is as fallible as anyone's.
// The honest name for this evidence is "observed transfer, self-reported".
//
// Second, absence is recorded rather than treated as failure. A check-in can
// answer "no-opportunity", because in any real week the situation sometimes
// never arises. Without that, a check-in could only ever say yes, and a measure
// that cannot say no is decoration, not measurement.
// ---------------------------------------------------------------------------

export interface Situation {
  id: string;
  label: string;
  description: string;
  skillId: Id;
  behaviour: BehaviourKey;
  mission: string;
  context: string;
  completionCriteria: string[];
  contexts: TrainingContext[];
}

export const SITUATIONS = [
  {
    id: "group-project",
    label: "Group project",
    description: "A meeting, seminar or shared task where you tend to wait for an opening.",
    skillId: "conf.groups",
    behaviour: "contribution",
    mission: "Contribute one clear point in the first ten minutes, before anyone asks you.",
    context: "A group project, seminar, or planning conversation.",
    completionCriteria: [
      "You spoke before being invited",
      "Your point was one clear sentence",
      "It connected to the work in front of you",
    ],
    contexts: ["work", "study"],
  },
  {
    id: "party",
    label: "Party",
    description: "A social setting where the goal is to stay curious rather than perform.",
    skillId: "conv.follow-up",
    behaviour: "followUpQuality",
    mission: "Ask one follow-up question about something they said before introducing your own experience.",
    context: "A party, dinner, or informal conversation with someone you do not know well.",
    completionCriteria: [
      "Your question used a detail they actually shared",
      "You asked before telling your own story",
      "You stayed with their answer for one more beat",
    ],
    contexts: ["social", "strangers"],
  },
  {
    id: "meeting-new",
    label: "Meeting someone new",
    description: "A first conversation where one good question beats a perfect introduction.",
    skillId: "conv.follow-up",
    behaviour: "followUpQuality",
    mission: "Ask one follow-up question about something they said before introducing your own experience.",
    context: "A first conversation at work, class, an event, or through a mutual friend.",
    completionCriteria: [
      "You noticed one specific detail",
      "You asked about it before sharing your own experience",
      "You let their answer finish",
    ],
    contexts: ["social", "work", "study", "strangers"],
  },
  {
    id: "friend-disagreement",
    label: "Disagreement with a friend",
    description: "A moment where being understood matters more than winning the point.",
    skillId: "diff.conflict",
    behaviour: "conversationalRepair",
    mission: "Restate your friend's position in a way they could recognise, before giving your own view.",
    context: "A disagreement with someone you want to stay connected to.",
    completionCriteria: [
      "You named their position without arguing with it",
      "You checked that you had it right",
      "You gave your view only after the check",
    ],
    contexts: ["social", "family"],
  },
  {
    id: "presentation",
    label: "Presentation",
    description: "A presentation, demo or update where clarity beats extra context.",
    skillId: "lead.clarity",
    behaviour: "clarity",
    mission: "Open with your main point in the first sentence, then give one reason.",
    context: "A presentation, demo, stand-up, or spoken update.",
    completionCriteria: [
      "Your main point came first",
      "You gave one reason or implication",
      "You did not apologise before starting",
    ],
    contexts: ["work", "study"],
  },
] as const satisfies readonly Situation[];

export type SituationId = (typeof SITUATIONS)[number]["id"];

const BY_ID = new Map<string, Situation>(SITUATIONS.map((item) => [item.id, item]));

export function getSituation(id: string | null | undefined): Situation | undefined {
  return id ? BY_ID.get(id) : undefined;
}

function difficultyFor(state?: UserSkillState): 1 | 2 | 3 | 4 | 5 {
  const value = Math.round(state?.difficultyTolerance ?? 2);
  return Math.min(5, Math.max(1, value)) as 1 | 2 | 3 | 4 | 5;
}

/**
 * Turn a situation into an ordinary challenge.
 *
 * The point of going through the normal ChallengeAttempt pipeline rather than
 * inventing a parallel one is that a situation mission then behaves like every
 * other mission: same reminders, same reflections, same retention rules, same
 * evidence. One loop, not two.
 */
export function buildSituationChallenge(situation: Situation, state?: UserSkillState): Challenge {
  return {
    id: "gps." + situation.id,
    skillId: situation.skillId,
    behaviour: situation.behaviour,
    difficulty: difficultyFor(state),
    objective: situation.mission,
    context: situation.context,
    completionCriteria: [...situation.completionCriteria],
    reflectionPrompt: "What happened after you tried it?",
    contexts: [...situation.contexts],
    generated: true,
  };
}

export type SupportMode = "guided" | "light-touch" | "self-directed";

export interface SituationalMetrics {
  missionCount: number;
  checkinCount: number;
  /** Check-ins where the moment actually arose. */
  opportunityCount: number;
  attemptCount: number;
  heldCount: number;
  averageEase: number | null;
  /** Self-reported. Null until there has been at least one opportunity. */
  holdRate: number | null;
  mode: SupportMode;
  modeLabel: string;
  modeDetail: string;
}

/** What the evidence supports. Deliberately coarser than a score. */
export type TransferStatus = "not-tested" | "first-signal" | "holding" | "mixed";

export interface TransferMapItem {
  situation: Situation;
  checkinCount: number;
  opportunityCount: number;
  heldCount: number;
  holdRate: number | null;
  averageEase: number | null;
  status: TransferStatus;
  statusLabel: string;
  detail: string;
}

export interface BridgeRecommendation {
  situation: Situation;
  reason: string;
  basis: "same-behaviour" | "untested" | "repeat";
}

function average(values: number[]): number | null {
  return values.length > 0 ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
}

function situationIdForAttempt(attempt: ChallengeAttempt): string | undefined {
  if (attempt.situationId) return attempt.situationId;
  if (attempt.challengeId.startsWith("gps.")) return attempt.challengeId.slice("gps.".length);
  return undefined;
}

function checkinForAttempt(attempt: ChallengeAttempt, reflections: Reflection[]): SocialGpsCheckin | undefined {
  const reflection = reflections
    .filter((item) => item.subject.kind === "challenge" && item.subject.attemptId === attempt.id)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  return reflection?.socialGps;
}

function mapStatus(checkins: number, opportunities: number, held: number, rate: number | null): TransferStatus {
  if (checkins === 0) return "not-tested";
  if (opportunities === 0) return "not-tested";
  if (held === 1 && opportunities === 1) return "first-signal";
  if (held >= 2 && rate !== null && rate >= 0.5) return "holding";
  return "mixed";
}

const STATUS_LABEL: Record<TransferStatus, string> = {
  "not-tested": "Not tested",
  "first-signal": "First signal",
  holding: "Holding",
  mixed: "Mixed",
};

function mapDetail(input: {
  checkins: number;
  opportunities: number;
  held: number;
  status: TransferStatus;
  ease: number | null;
}): string {
  if (input.checkins === 0) return "No real-world check-in yet.";
  if (input.opportunities === 0) return "The moment has not come up yet — which is a fact about the week, not about you.";
  const moments =
    input.held + " of " + input.opportunities + " moment" + (input.opportunities === 1 ? "" : "s");
  const ease = input.ease === null ? "" : " · ease " + input.ease.toFixed(1) + "/5";
  if (input.status === "holding") return moments + " held and the conversation continued" + ease + ".";
  if (input.status === "mixed") return moments + " held so far — another small try would show more than one occasion can.";
  if (input.status === "first-signal") return moments + " held — one more check-in would sharpen this.";
  return moments + " held so far" + ease + ".";
}

/**
 * The situation-by-situation map, built entirely from check-ins the user filed.
 */
export function transferMap(attempts: ChallengeAttempt[], reflections: Reflection[]): TransferMapItem[] {
  const bySituation = new Map<string, SocialGpsCheckin[]>();

  for (const attempt of attempts) {
    if (attempt.source !== "social-gps") continue;
    const situation = getSituation(situationIdForAttempt(attempt));
    const checkin = checkinForAttempt(attempt, reflections);
    if (!situation || !checkin) continue;
    const current = bySituation.get(situation.id) ?? [];
    current.push(checkin);
    bySituation.set(situation.id, current);
  }

  return SITUATIONS.map((situation) => {
    const checkins = bySituation.get(situation.id) ?? [];
    const opportunities = checkins.filter((checkin) => checkin.remembered !== "no-opportunity");
    const held = opportunities.filter(
      (checkin) =>
        (checkin.remembered === "yes" || checkin.remembered === "partly") &&
        checkin.conversation === "continued",
    ).length;
    const holdRate = opportunities.length > 0 ? held / opportunities.length : null;
    const ease = average(checkins.map((checkin) => checkin.ease));
    const status = mapStatus(checkins.length, opportunities.length, held, holdRate);
    return {
      situation,
      checkinCount: checkins.length,
      opportunityCount: opportunities.length,
      heldCount: held,
      holdRate,
      averageEase: ease,
      status,
      statusLabel: STATUS_LABEL[status],
      detail: mapDetail({ checkins: checkins.length, opportunities: opportunities.length, held, status, ease }),
    };
  });
}

/**
 * Choose the next situation worth trying.
 *
 * When a behaviour has held, the cleanest next test is the same behaviour in a
 * different room: same skill, different scene, which is the closest thing to a
 * real transfer test a person can run on themselves. Once every situation has a
 * signal, repeat the least-supported one.
 */
export function nextBridge(attempts: ChallengeAttempt[], reflections: Reflection[]): BridgeRecommendation | null {
  const map = transferMap(attempts, reflections);
  const untested = map.filter((item) => item.status === "not-tested");

  const latest = attempts
    .filter((attempt) => attempt.source === "social-gps" && checkinForAttempt(attempt, reflections))
    .sort((a, b) => b.assignedAt.localeCompare(a.assignedAt))[0];
  const latestSituation = latest ? getSituation(situationIdForAttempt(latest)) : undefined;

  const holding = map
    .filter((item) => item.status === "holding")
    .sort((a, b) => b.heldCount - a.heldCount || (b.holdRate ?? 0) - (a.holdRate ?? 0))[0];
  const behaviourToBridge = holding?.situation.behaviour ?? latestSituation?.behaviour;

  const sameBehaviourUntested = behaviourToBridge
    ? untested.find((item) => item.situation.behaviour === behaviourToBridge)
    : undefined;
  if (sameBehaviourUntested) {
    return {
      situation: sameBehaviourUntested.situation,
      basis: "same-behaviour",
      reason:
        "Same " +
        behaviourLabel(sameBehaviourUntested.situation.behaviour).toLowerCase() +
        ", different room — a clean test of whether it travels.",
    };
  }

  if (untested[0]) {
    return {
      situation: untested[0].situation,
      basis: "untested",
      reason: "A new situation gives you the next place to find out whether the behaviour travels.",
    };
  }

  const mixed = map
    .filter((item) => item.status === "mixed")
    .sort((a, b) => (a.holdRate ?? 1) - (b.holdRate ?? 1) || a.checkinCount - b.checkinCount)[0];
  if (mixed) {
    return {
      situation: mixed.situation,
      basis: "repeat",
      reason: "The evidence here is mixed — one more small try says more than the last occasion did.",
    };
  }

  const early = map
    .filter((item) => item.status === "first-signal" && item.opportunityCount > 0)
    .sort((a, b) => a.checkinCount - b.checkinCount)[0];
  return early
    ? {
        situation: early.situation,
        basis: "repeat",
        reason: "Still an early signal — one more check-in would make this map more trustworthy.",
      }
    : null;
}

/**
 * Summarise what has held, and decide how much prompting is still warranted.
 *
 * The step down to self-directed is deliberately conservative: three held
 * moments, all self-reported. Ramping the app's own help is the one thing the
 * product is trying to earn, so it stops helping on the same evidence it uses
 * to claim progress — and it says which evidence that was.
 */
export function situationalMetrics(attempts: ChallengeAttempt[], reflections: Reflection[]): SituationalMetrics {
  const missions = attempts.filter((attempt) => attempt.source === "social-gps");
  const checkins = missions
    .map((attempt) => checkinForAttempt(attempt, reflections))
    .filter((checkin): checkin is SocialGpsCheckin => Boolean(checkin));
  const opportunities = checkins.filter((checkin) => checkin.remembered !== "no-opportunity");
  const attemptsMade = checkins.filter((checkin) => checkin.remembered !== "no" && checkin.remembered !== "no-opportunity");
  const held = opportunities.filter(
    (checkin) =>
      (checkin.remembered === "yes" || checkin.remembered === "partly") &&
      checkin.conversation === "continued",
  );
  const ease = average(checkins.map((checkin) => checkin.ease));
  const holdRate = opportunities.length > 0 ? held.length / opportunities.length : null;

  let mode: SupportMode = "guided";
  if (held.length >= 3) mode = "self-directed";
  else if (checkins.length > 0) mode = "light-touch";

  const copy: Record<SupportMode, { label: string; detail: string }> = {
    guided: {
      label: "Guided",
      detail: "One clear mission at a time. Rapport is still learning what carries into your real conversations.",
    },
    "light-touch": {
      label: "Light touch",
      detail: "You have checked in from a real situation now. Missions stay small and the extra explanation steps back.",
    },
    "self-directed": {
      label: "Self-directed",
      detail:
        "This has held across three real moments, by your own report. Rapport will step back and prompt less.",
    },
  };

  return {
    missionCount: missions.length,
    checkinCount: checkins.length,
    opportunityCount: opportunities.length,
    attemptCount: attemptsMade.length,
    heldCount: held.length,
    averageEase: ease,
    holdRate,
    mode,
    modeLabel: copy[mode].label,
    modeDetail: copy[mode].detail,
  };
}
