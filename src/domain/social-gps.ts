import type {
  Challenge,
  ChallengeAttempt,
  Reflection,
  SocialGpsCheckin,
  TrainingContext,
  UserSkillState,
} from "./types";
import type { BehaviourKey, Id } from "./types";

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

function checkinForAttempt(attempt: ChallengeAttempt, reflections: Reflection[]): SocialGpsCheckin | undefined {
  const reflection = reflections
    .filter((item) => item.subject.kind === "challenge" && item.subject.attemptId === attempt.id)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  return reflection?.socialGps;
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
