import type {
  Challenge,
  ChallengeAttempt,
  Reflection,
  SocialGpsCheckin,
  TrainingContext,
  UserSkillState,
} from "./types";
import type { BehaviourKey, Id } from "./types";
import { behaviourLabel } from "./behaviours";

// ---------------------------------------------------------------------------
// Social GPS.
//
// This is the small product layer that turns the existing challenge engine into
// a context-aware transfer loop: choose the next real situation, get one
// behaviour to try, then record what happened. The data stays deliberately
// modest — enough to learn what transfers for this person without pretending a
// self-report is an objective measure of a conversation.
// ---------------------------------------------------------------------------

export interface SocialGpsSituation {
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

export const SOCIAL_GPS_SITUATIONS = [
  {
    id: "group-project",
    label: "Group project",
    description: "A project meeting, seminar, or shared task where you tend to wait for an opening.",
    skillId: "conf.groups",
    behaviour: "contribution",
    mission: "Contribute one clear point in the first ten minutes, before anyone asks you.",
    context: "A group project, seminar, or planning conversation.",
    completionCriteria: ["You spoke before being invited", "Your point was one clear sentence", "You linked it to the work in front of you"],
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
    completionCriteria: ["Your question used a detail they actually shared", "You asked before telling your own story", "You stayed with their answer for one more beat"],
    contexts: ["social", "strangers"],
  },
  {
    id: "meeting-new",
    label: "Meeting someone new",
    description: "A first conversation where one good question is more useful than a perfect introduction.",
    skillId: "conv.follow-up",
    behaviour: "followUpQuality",
    mission: "Ask one follow-up question about something they said before introducing your own experience.",
    context: "A first conversation at work, class, an event, or through a mutual friend.",
    completionCriteria: ["You noticed one specific detail", "You asked about it before sharing your own experience", "You let their answer finish"],
    contexts: ["social", "work", "study", "strangers"],
  },
  {
    id: "friend-disagreement",
    label: "Disagreement with a friend",
    description: "A moment where being understood matters more than winning the point.",
    skillId: "diff.conflict",
    behaviour: "conversationalRepair",
    mission: "Restate your friend's position in a way they could recognise before giving your own view.",
    context: "A disagreement with someone you want to stay connected to.",
    completionCriteria: ["You named their position without arguing with it", "You checked that you had it right", "You gave your view only after the check"],
    contexts: ["social", "family"],
  },
  {
    id: "presentation",
    label: "Presentation",
    description: "A presentation, demo, or update where clarity is more useful than extra context.",
    skillId: "lead.clarity",
    behaviour: "clarity",
    mission: "Open with your main point in the first sentence, then give one reason.",
    context: "A presentation, demo, stand-up, or spoken update.",
    completionCriteria: ["Your main point came first", "You gave one reason or implication", "You did not apologise before starting"],
    contexts: ["work", "study"],
  },
] satisfies readonly SocialGpsSituation[];

export type SocialGpsSituationId = (typeof SOCIAL_GPS_SITUATIONS)[number]["id"];

const SITUATION_BY_ID = new Map<string, SocialGpsSituation>(SOCIAL_GPS_SITUATIONS.map((item) => [item.id, item]));

export function getSocialGpsSituation(id: string | null | undefined): SocialGpsSituation | undefined {
  return id ? SITUATION_BY_ID.get(id) : undefined;
}

function difficultyFor(state?: UserSkillState): 1 | 2 | 3 | 4 | 5 {
  const value = Math.round(state?.difficultyTolerance ?? 2);
  return Math.min(5, Math.max(1, value)) as 1 | 2 | 3 | 4 | 5;
}

/** Turn a situation into a normal ChallengeAttempt snapshot for the existing event pipeline. */
export function buildSocialGpsChallenge(
  situation: SocialGpsSituation,
  state?: UserSkillState,
): Challenge {
  return {
    id: `gps.${situation.id}`,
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

export type SocialGpsCoachingMode = "guided" | "light-touch" | "self-directed";

export interface SocialGpsMetrics {
  missionCount: number;
  checkedInCount: number;
  rememberedCount: number;
  continuedCount: number;
  averageEase: number | null;
  transferRate: number | null;
  mode: SocialGpsCoachingMode;
  modeLabel: string;
  modeDetail: string;
}

/**
 * A context-specific transfer signal. The map is intentionally less precise
 * than a score: it distinguishes an early signal from a behaviour that has
 * held more than once, and leaves room for another bridge attempt when the
 * evidence is mixed.
 */
export type SocialGpsTransferStatus = "not-tested" | "first-signal" | "holding" | "bridge-next";

export interface SocialGpsTransferMapItem {
  situation: SocialGpsSituation;
  checkinCount: number;
  opportunityCount: number;
  transferCount: number;
  transferRate: number | null;
  averageEase: number | null;
  status: SocialGpsTransferStatus;
  statusLabel: string;
  detail: string;
}

export interface SocialGpsBridgeRecommendation {
  situation: SocialGpsSituation;
  reason: string;
  basis: "same-behaviour" | "untested" | "repeat";
}

function checkinForAttempt(attempt: ChallengeAttempt, reflections: Reflection[]): SocialGpsCheckin | undefined {
  const reflection = reflections
    .filter((item) => item.subject.kind === "challenge" && item.subject.attemptId === attempt.id)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  return reflection?.socialGps;
}

function situationIdForAttempt(attempt: ChallengeAttempt): string | undefined {
  if (attempt.situationId) return attempt.situationId;
  if (attempt.challengeId.startsWith("gps.")) return attempt.challengeId.slice("gps.".length);
  return undefined;
}

function average(values: number[]): number | null {
  return values.length > 0 ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
}

function mapStatus(checkinCount: number, opportunityCount: number, transferCount: number, transferRate: number | null): SocialGpsTransferStatus {
  if (checkinCount === 0) return "not-tested";
  if (opportunityCount === 0 || transferRate === null || (transferCount === 1 && opportunityCount === 1)) return "first-signal";
  if (transferCount >= 2 && transferRate >= 0.5) return "holding";
  return "bridge-next";
}

function mapDetail(item: {
  checkinCount: number;
  opportunityCount: number;
  transferCount: number;
  status: SocialGpsTransferStatus;
  averageEase: number | null;
}): string {
  if (item.status === "not-tested") return "No real-world check-in yet.";
  if (item.opportunityCount === 0) return "No opportunity logged yet — choose this context when it fits.";
  const moments = `${item.transferCount} of ${item.opportunityCount} moment${item.opportunityCount === 1 ? "" : "s"}`;
  if (item.status === "holding") {
    return `${moments} held and the conversation continued${item.averageEase === null ? "" : ` · ease ${item.averageEase.toFixed(1)}/5`}.`;
  }
  if (item.status === "bridge-next") return `${moments} held so far — one more small try can make the pattern clearer.`;
  return `${moments} held so far — one more check-in will sharpen this signal.`;
}

/** Build the situation-by-situation transfer map from the user's check-ins. */
export function socialGpsTransferMap(attempts: ChallengeAttempt[], reflections: Reflection[]): SocialGpsTransferMapItem[] {
  const bySituation = new Map<string, SocialGpsCheckin[]>();

  for (const attempt of attempts) {
    if (attempt.source !== "social-gps") continue;
    const situationId = situationIdForAttempt(attempt);
    const situation = getSocialGpsSituation(situationId);
    const checkin = checkinForAttempt(attempt, reflections);
    if (!situation || !checkin) continue;
    const current = bySituation.get(situation.id) ?? [];
    current.push(checkin);
    bySituation.set(situation.id, current);
  }

  return SOCIAL_GPS_SITUATIONS.map((situation) => {
    const checkins = bySituation.get(situation.id) ?? [];
    const opportunityCheckins = checkins.filter((checkin) => checkin.remembered !== "no-opportunity");
    const transferCount = opportunityCheckins.filter(
      (checkin) => checkin.remembered === "yes" && checkin.conversation === "continued",
    ).length;
    const transferRate = opportunityCheckins.length > 0 ? transferCount / opportunityCheckins.length : null;
    const averageEase = average(checkins.map((checkin) => checkin.ease));
    const status = mapStatus(checkins.length, opportunityCheckins.length, transferCount, transferRate);
    return {
      situation,
      checkinCount: checkins.length,
      opportunityCount: opportunityCheckins.length,
      transferCount,
      transferRate,
      averageEase,
      status,
      statusLabel: {
        "not-tested": "Not tested",
        "first-signal": "First signal",
        holding: "Holding",
        "bridge-next": "Bridge next",
      }[status],
      detail: mapDetail({ checkinCount: checkins.length, opportunityCount: opportunityCheckins.length, transferCount, status, averageEase }),
    } satisfies SocialGpsTransferMapItem;
  });
}

/**
 * Pick a next context that tests transfer rather than simply repeating the
 * same scene. When a behaviour has held, an untested situation with that same
 * behaviour is the cleanest bridge; once every context has a signal, repeat
 * the weakest or least-supported one.
 */
export function nextSocialGpsBridge(
  attempts: ChallengeAttempt[],
  reflections: Reflection[],
): SocialGpsBridgeRecommendation | null {
  const map = socialGpsTransferMap(attempts, reflections);
  const untested = map.filter((item) => item.status === "not-tested");

  const latestCheckedIn = attempts
    .filter((attempt) => attempt.source === "social-gps" && checkinForAttempt(attempt, reflections))
    .sort((a, b) => b.assignedAt.localeCompare(a.assignedAt))[0];
  const latestSituation = latestCheckedIn
    ? getSocialGpsSituation(situationIdForAttempt(latestCheckedIn))
    : undefined;

  const holding = map
    .filter((item) => item.status === "holding")
    .sort((a, b) => b.transferCount - a.transferCount || (b.transferRate ?? 0) - (a.transferRate ?? 0))[0];
  const behaviourToBridge = holding?.situation.behaviour ?? latestSituation?.behaviour;
  const sameBehaviourUntested = behaviourToBridge
    ? untested.find((item) => item.situation.behaviour === behaviourToBridge)
    : undefined;
  if (sameBehaviourUntested) {
    return {
      situation: sameBehaviourUntested.situation,
      basis: "same-behaviour",
      reason: `Same ${behaviourLabel(sameBehaviourUntested.situation.behaviour)} behaviour, different context — a clean test of whether it travels.`,
    };
  }

  if (untested[0]) {
    return {
      situation: untested[0].situation,
      basis: "untested",
      reason: "A fresh context gives you the next place to see if the behaviour transfers.",
    };
  }

  const bridge = map
    .filter((item) => item.status === "bridge-next")
    .sort((a, b) => (a.transferRate ?? 1) - (b.transferRate ?? 1) || a.checkinCount - b.checkinCount)[0];
  if (bridge) {
    return {
      situation: bridge.situation,
      basis: "repeat",
      reason: "This context has mixed evidence — another small try will show whether the behaviour is becoming reliable.",
    };
  }

  const earlySignal = map
    .filter((item) => item.status === "first-signal" && item.opportunityCount > 0)
    .sort((a, b) => a.checkinCount - b.checkinCount)[0];
  return earlySignal
    ? {
        situation: earlySignal.situation,
        basis: "repeat",
        reason: "This is still an early signal — one more check-in will make the map more trustworthy.",
      }
    : null;
}

/** Summarise realised transfer and decide how much prompting to show next. */
export function socialGpsMetrics(attempts: ChallengeAttempt[], reflections: Reflection[]): SocialGpsMetrics {
  const missions = attempts.filter((attempt) => attempt.source === "social-gps");
  const checkins = missions
    .map((attempt) => checkinForAttempt(attempt, reflections))
    .filter((checkin): checkin is SocialGpsCheckin => Boolean(checkin));
  const remembered = checkins.filter((checkin) => checkin.remembered === "yes");
  const attempted = checkins.filter((checkin) => checkin.remembered !== "no-opportunity");
  const continued = checkins.filter((checkin) => checkin.conversation === "continued");
  const averageEase = checkins.length > 0
    ? checkins.reduce((sum, checkin) => sum + checkin.ease, 0) / checkins.length
    : null;
  const transfers = checkins.filter(
    (checkin) => checkin.remembered === "yes" && checkin.conversation === "continued",
  );
  const transferRate = attempted.length > 0 ? transfers.length / attempted.length : null;

  let mode: SocialGpsCoachingMode = "guided";
  if (transfers.length >= 3) mode = "self-directed";
  else if (checkins.length > 0) mode = "light-touch";

  const copy: Record<SocialGpsCoachingMode, { label: string; detail: string }> = {
    guided: {
      label: "Guided",
      detail: "One clear mission at a time. Rapport is still learning what carries into your real conversations.",
    },
    "light-touch": {
      label: "Light touch",
      detail: "You have real-world evidence now. Rapport will keep the mission small and reduce the extra explanation.",
    },
    "self-directed": {
      label: "Self-directed",
      detail: "This behaviour has held across three real moments. Rapport will step back and prompt less often.",
    },
  };

  return {
    missionCount: missions.length,
    checkedInCount: checkins.length,
    rememberedCount: remembered.length,
    continuedCount: continued.length,
    averageEase,
    transferRate,
    mode,
    modeLabel: copy[mode].label,
    modeDetail: copy[mode].detail,
  };
}
