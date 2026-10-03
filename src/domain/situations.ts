import { behaviourForSkill, behaviourLabel } from "./behaviours";
import type {
  BehaviourKey,
  Challenge,
  ChallengeAttempt,
  Id,
  IsoInstant,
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
  // --- The wider map of ordinary life ------------------------------------
  // A skill only counts once it travels. These situations are the rooms the
  // product can suggest testing a behaviour in: specific enough to picture,
  // ordinary enough to actually happen this week.
  {
    id: "classroom",
    label: "Classroom",
    description: "A class or seminar where you tend to listen rather than contribute.",
    skillId: "conf.groups",
    behaviour: "contribution",
    mission: "In one class or seminar, contribute one point before anyone asks for your view.",
    context: "A lesson, seminar or workshop where discussion happens.",
    completionCriteria: [
      "You spoke before being invited",
      "Your point connected to the work in front of you",
      "It was one sentence, not a speech",
    ],
    contexts: ["study"],
  },
  {
    id: "university",
    label: "Sixth form / university",
    description: "Course-mates and campus life, where conversations start from nothing.",
    skillId: "conv.start",
    behaviour: "questionQuality",
    mission: "In one conversation at sixth form or university, ask one open question about what they are studying or working on.",
    context: "Between classes, in a shared space, or on a course with people you barely know.",
    completionCriteria: [
      "The question could not be answered with yes or no",
      "You asked it out loud",
      "You stayed for their answer",
    ],
    contexts: ["study", "social"],
  },
  {
    id: "workplace",
    label: "Workplace",
    description: "Ordinary work conversations where you stay neutral when you have a view.",
    skillId: "conf.opinions",
    behaviour: "assertiveness",
    mission: "In one workplace conversation, state a preference or opinion once, with one reason, without hedging it.",
    context: "A chat with a colleague where a decision or preference comes up.",
    completionCriteria: [
      "You said what you actually think",
      "One reason, no run-up",
      "You did not immediately soften it",
    ],
    contexts: ["work"],
  },
  {
    id: "meeting",
    label: "Meeting",
    description: "A scheduled meeting where the first contribution is the expensive one.",
    skillId: "conf.groups",
    behaviour: "contribution",
    mission: "In one meeting, make one comment in the first ten minutes — agreement plus one sentence counts.",
    context: "A team meeting, stand-up, or group call.",
    completionCriteria: [
      "You spoke within the first ten minutes",
      "Unprompted — nobody asked you directly",
    ],
    contexts: ["work", "study"],
  },
  {
    id: "sports-team",
    label: "Sports team",
    description: "Training, matches and the social side around them.",
    skillId: "grp.include",
    behaviour: "inclusion",
    mission: "In one session or social with your team, bring someone into the conversation by name with a specific question.",
    context: "Before, during or after training — wherever the group gathers.",
    completionCriteria: [
      "You used their name",
      "Your question was specific, not general",
      "You left space for their answer",
    ],
    contexts: ["social"],
  },
  {
    id: "family",
    label: "Family",
    description: "Family conversations where advice arrives before it is asked for.",
    skillId: "emp.validation",
    behaviour: "empathy",
    mission: "In one family conversation, name how the other person seems to feel before offering any view or advice.",
    context: "At home, on the phone, or in a family group chat.",
    completionCriteria: [
      "You named how it seemed for them",
      "No advice straight after",
    ],
    contexts: ["family"],
  },
  {
    id: "close-friends",
    label: "Close friends",
    description: "Conversations with people you know well, where depth is one question away.",
    skillId: "conv.follow-up",
    behaviour: "followUpQuality",
    mission: "With a close friend, ask one follow-up question about something they mentioned before changing the subject.",
    context: "Any conversation with someone you know well.",
    completionCriteria: [
      "Your question used a detail they actually shared",
      "You asked before moving the conversation on",
    ],
    contexts: ["social", "family"],
  },
  {
    id: "new-people",
    label: "New people",
    description: "First conversations where questions without disclosure feel like an interview.",
    skillId: "conv.balance",
    behaviour: "reciprocity",
    mission: "In one conversation with someone new, offer something about yourself after they answer, before your next question.",
    context: "A first conversation at work, class, an event, or through a mutual friend.",
    completionCriteria: [
      "You offered something of your own between questions",
      "It was related to what they said",
    ],
    contexts: ["strangers", "social", "work", "study"],
  },
  {
    id: "club",
    label: "Club or society",
    description: "A club, class or society where conversations are already running when you arrive.",
    skillId: "grp.joining",
    behaviour: "floorEntry",
    mission: "At a club or society session, join one conversation already in progress — on their topic, not a new one.",
    context: "A club, society, regular class or hobby group.",
    completionCriteria: [
      "You listened first",
      "Your first contribution was on the topic in play",
      "No apology for joining",
    ],
    contexts: ["social", "strangers"],
  },
  {
    id: "disagreement",
    label: "Disagreement",
    description: "A live disagreement where being understood matters more than winning.",
    skillId: "asrt.disagree",
    behaviour: "assertiveness",
    mission: "In one disagreement, restate their position in a way they could recognise before giving your own view.",
    context: "Any disagreement where the relationship matters more than the point.",
    completionCriteria: [
      "You named their position without arguing with it",
      "You gave your view after, not instead",
    ],
    contexts: ["work", "study", "social", "family"],
  },
  {
    id: "asking-for-help",
    label: "Asking for help",
    description: "A moment where a direct request would work better than a hint.",
    skillId: "asrt.requests",
    behaviour: "assertiveness",
    mission: "Ask directly for one thing you need today — what it is and when — without apologising for asking.",
    context: "Work, study or home — anywhere a hint has not worked.",
    completionCriteria: [
      "Stated as a request, not a hint",
      "You said what and by when",
      "No apology for asking",
    ],
    contexts: ["work", "study", "family", "social"],
  },
  {
    id: "saying-no",
    label: "Saying no",
    description: "A request you would normally accept reluctantly.",
    skillId: "asrt.no",
    behaviour: "assertiveness",
    mission: "Decline one request today with a clear no and at most one reason.",
    context: "Any request you would normally take on out of habit or guilt.",
    completionCriteria: [
      "The no came in the first sentence",
      "One reason at most",
      "You did not offer a substitute you did not want",
    ],
    contexts: ["work", "study", "family", "social"],
  },
  {
    id: "join-group",
    label: "Joining a conversation",
    description: "An existing group conversation you would normally hover beside.",
    skillId: "grp.joining",
    behaviour: "floorEntry",
    mission: "Join one conversation already in progress by contributing on the topic being discussed.",
    context: "A break, a kitchen, an event — wherever people are already talking.",
    completionCriteria: [
      "You listened first",
      "Your first contribution was on the topic in play",
      "No apology for joining",
    ],
    contexts: ["work", "study", "social", "strangers"],
  },
  {
    id: "small-talk",
    label: "Keeping small talk going",
    description: "The small exchanges that usually fade after one or two turns.",
    skillId: "conv.start",
    behaviour: "questionQuality",
    mission: "Keep one small-talk conversation going for three exchanges, using one open question.",
    context: "Any brief, ordinary conversation — a queue, a kitchen, before a meeting starts.",
    completionCriteria: [
      "Three back-and-forth exchanges",
      "At least one open question",
      "You ended it deliberately rather than letting it stall",
    ],
    contexts: ["work", "study", "social", "strangers"],
  },
  {
    id: "deeper-conversation",
    label: "Turning small talk into a real conversation",
    description: "The moment where one more genuine question changes the whole exchange.",
    skillId: "conv.follow-up",
    behaviour: "followUpQuality",
    mission: "In one small-talk conversation, follow up on one answer with a slightly more personal question — how they found it, not just what happened.",
    context: "A conversation that is pleasant but surface-level so far.",
    completionCriteria: [
      "Your question went one level deeper than the facts",
      "It grew out of something they actually said",
    ],
    contexts: ["social", "work", "study", "strangers"],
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

// ---------------------------------------------------------------------------
// The behaviour × context transfer map.
//
// "Where does this skill actually work in my life?" is the question the
// product increasingly exists to answer. The rows are behaviour by room —
// speaking up in class, with friends, in new groups — because a skill that
// holds in one room and has never been tried in another is exactly what the
// next mission should test.
//
// Provenance travels with every row. These numbers come from the user's own
// recollection, and the copy says so in the same weight as the number itself.
// ---------------------------------------------------------------------------

export type EvidenceProvenance = "self-report" | "app-evaluation" | "human-validated";

export const PROVENANCE_LABELS: Record<EvidenceProvenance, string> = {
  "self-report": "Based on your own report",
  "app-evaluation": "Based on your practice conversation",
  "human-validated": "Checked by a person",
};

export interface BehaviourContextEvidence {
  situationId: string;
  label: string;
  status: TransferStatus;
  statusLabel: string;
  detail: string;
  provenance: EvidenceProvenance;
  provenanceLabel: string;
}

export interface BehaviourTransferRow {
  behaviour: BehaviourKey;
  label: string;
  contexts: BehaviourContextEvidence[];
  /** One plain line: where it holds, where it is untested. */
  summary: string;
}

export function behaviourTransferMap(
  attempts: ChallengeAttempt[],
  reflections: Reflection[],
): BehaviourTransferRow[] {
  const map = transferMap(attempts, reflections);
  const byBehaviour = new Map<BehaviourKey, TransferMapItem[]>();
  for (const item of map) {
    const list = byBehaviour.get(item.situation.behaviour) ?? [];
    list.push(item);
    byBehaviour.set(item.situation.behaviour, list);
  }

  const rows: BehaviourTransferRow[] = [];
  for (const [behaviour, items] of byBehaviour) {
    const contexts = items.map((item) => ({
      situationId: item.situation.id,
      label: item.situation.label,
      status: item.status,
      statusLabel: item.statusLabel,
      detail: item.detail,
      // The consumer app has no observer in the room and no human rater. Every
      // row here is a self-report, and says so.
      provenance: "self-report" as EvidenceProvenance,
      provenanceLabel: PROVENANCE_LABELS["self-report"],
    }));
    const holding = contexts.filter((item) => item.status === "holding").length;
    const mixed = contexts.filter((item) => item.status === "mixed").length;
    const untested = contexts.filter((item) => item.status === "not-tested").length;
    const parts: string[] = [];
    if (holding > 0) parts.push(`holding in ${holding} context${holding === 1 ? "" : "s"}`);
    if (mixed > 0) parts.push(`mixed in ${mixed}`);
    const early = contexts.filter((item) => item.status === "first-signal").length;
    if (early > 0) parts.push(`first signal in ${early}`);
    if (untested > 0) parts.push(`not tried in ${untested}`);
    rows.push({
      behaviour,
      label: behaviourLabel(behaviour),
      contexts,
      summary: parts.length > 0 ? parts.join(" · ") : "No real-world evidence yet.",
    });
  }
  return rows.sort((a, b) => a.behaviour.localeCompare(b.behaviour));
}

// ---------------------------------------------------------------------------
// Mission planning: the real-world mission generated from the user's actual
// life — the skill being trained, the behaviour being measured, their selected
// contexts, recent difficulty, previous mission outcomes, situations already
// attempted, and situations where the behaviour has not yet transferred.
// ---------------------------------------------------------------------------

export interface MissionPlanInput {
  /** The skill today is built around. */
  focusSkillId: Id;
  states: UserSkillState[];
  /** Contexts the user selected — their actual week. */
  contexts: TrainingContext[];
  attempts: ChallengeAttempt[];
  reflections: Reflection[];
  now: IsoInstant;
}

export interface MissionPlan {
  situation: Situation;
  challenge: Challenge;
  behaviour: BehaviourKey;
  skillId: Id;
  difficulty: 1 | 2 | 3 | 4 | 5;
  /** Why Rapport picked this one, in plain words. */
  reason: string;
  /** What counts as a successful first attempt. */
  successDefinition: string;
  /** Same behaviour, different room — for when today's suggestion does not fit. */
  alternatives: Situation[];
}

function situationIdOf(attempt: ChallengeAttempt): string | undefined {
  return situationIdForAttempt(attempt);
}

export function planMission(input: MissionPlanInput): MissionPlan | null {
  const state = input.states.find((item) => item.skillId === input.focusSkillId);
  const behaviour = behaviourForSkill(input.focusSkillId);
  const candidates = SITUATIONS.filter(
    (situation) =>
      situation.skillId === input.focusSkillId || (behaviour && situation.behaviour === behaviour),
  );
  const relevant = candidates.filter((situation) =>
    situation.contexts.some((context) => input.contexts.includes(context)),
  );
  const pool = relevant.length > 0 ? [...relevant] : [...candidates];
  if (pool.length === 0) return null;

  const map = transferMap(input.attempts, input.reflections);
  const statusOf = new Map(map.map((item) => [item.situation.id, item.status]));
  const attempted = new Set(
    input.attempts
      .map(situationIdOf)
      .filter((id): id is string => Boolean(id)),
  );
  const recent = new Set(
    input.attempts
      .slice(-3)
      .map(situationIdOf)
      .filter((id): id is string => Boolean(id)),
  );

  // Strongest first: a behaviour that holds somewhere but is untested here is
  // the deliberate nearby-context test. Then a genuinely new room. Then the
  // least-supported room. Rooms used in the last few missions step back.
  const holdingSomewhere = map.some((item) => item.status === "holding");
  const score = (situation: (typeof SITUATIONS)[number]): number => {
    const status = statusOf.get(situation.id) ?? "not-tested";
    let value = 0;
    if (status === "not-tested" && holdingSomewhere) value += 4;
    if (status === "not-tested") value += 2;
    if (status === "mixed") value += 1;
    if (!attempted.has(situation.id)) value += 1;
    if (recent.has(situation.id)) value -= 3;
    if (situation.contexts.some((context) => input.contexts.includes(context))) value += 1;
    return value;
  };
  const ordered = [...pool].sort((a, b) => score(b) - score(a) || a.id.localeCompare(b.id));
  const chosen = ordered[0];
  if (!chosen) return null;

  // Size the difficulty to recent real experience, not only to the estimate.
  const recentOutcomes = input.attempts
    .filter((attempt) => attempt.completedAt)
    .slice(-2)
    .map((attempt) => attempt.outcome);
  const base = Math.round(Math.min(5, Math.max(1, state?.difficultyTolerance ?? 2))) as 1 | 2 | 3 | 4 | 5;
  const adjustment =
    recentOutcomes.length >= 2 && recentOutcomes.every((outcome) => outcome === "yes")
      ? 1
      : recentOutcomes[recentOutcomes.length - 1] === "no"
        ? -1
        : 0;
  const difficulty = Math.min(5, Math.max(1, base + adjustment)) as 1 | 2 | 3 | 4 | 5;

  const status = statusOf.get(chosen.id) ?? "not-tested";
  const behaviourName = behaviourLabel(chosen.behaviour);
  const titled = behaviourName.charAt(0).toUpperCase() + behaviourName.slice(1);
  const holdingRoom = map.find((item) => item.situation.behaviour === chosen.behaviour && item.status === "holding");
  let reason: string;
  if (status === "not-tested" && holdingRoom) {
    reason = `${titled} is holding at ${holdingRoom.situation.label}. ${chosen.label} is a nearby context it has never been tested in — the cleanest way to see whether it travels.`;
  } else if (status === "not-tested") {
    reason = `You are working on ${behaviourName}. This is a real situation for it that has not been tested yet — and it fits the contexts you chose.`;
  } else if (status === "mixed") {
    reason = `${titled} has been mixed here. One more small, specific try says more than a new setting would.`;
  } else {
    reason = `Matches the behaviour you are training — ${behaviourName} — at a level close to what you have been handling recently.`;
  }

  const challenge: Challenge = {
    ...buildSituationChallenge(chosen, state),
    difficulty,
  };
  const successDefinition =
    chosen.completionCriteria.join(" · ") +
    ". Doing those counts as a successful first attempt — how they respond is recorded, but it is not the pass mark.";

  return {
    situation: chosen,
    challenge,
    behaviour: chosen.behaviour,
    skillId: chosen.skillId,
    difficulty,
    reason,
    successDefinition,
    alternatives: ordered.slice(1, 4).map((situation) => situation),
  };
}
