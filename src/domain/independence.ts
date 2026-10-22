// ---------------------------------------------------------------------------
// Independence: "needing Rapport less" as the product's goal state.
//
// Every other app optimises streaks, sessions and time-in-app. This module
// optimises the opposite: successful training should eventually remove the
// need for the app. Five stages, driven only by stored evidence:
//
//   1 Learning     not enough reliable evidence yet            ~5 sessions/wk
//   2 Practising   some trained skills have reliable repetitions ~4 sessions/wk
//   3 Applying     real-world missions are landing             ~2-3 sessions/wk
//   4 Maintenance  everything trained holds without prompts    check-in 2 weeks
//   5 Independent  skills have held across a long no-app gap   check in next month
//
// Stage 5 is measured, not declared: at least one trained skill must have
// gone WITHOUT app practice for eight weeks while its success evidence
// remains intact. Surviving the gap is the proof.
//
// THE TRAINED SET IS A CHOICE, NOT A HISTORY.
//
// The first version of this module treated "every skill with one attempt" as
// the trained set. That is a trap. The product deliberately lets people poke
// at a hard skill for thirty seconds on a bad day, and one such tap made
// Maintenance and Independent permanently unreachable, because reaching them
// required *every* touched skill to be solid. Curiosity permanently
// downgraded the product's own goal state.
//
// Independence is therefore judged over skills the user has reason to care
// about, resolved in resolveTrainedSet:
//   * named by an active goal,
//   * a prerequisite gating one of those,
//   * relevant to a context the user selected,
//   * deliberately chosen as a focus,
//   * carrying substantial repeated evidence.
// Everything else is incidental: counted and reported, never blocking.
// ---------------------------------------------------------------------------

import { transitivePrerequisites } from "./skills";
import type { Goal, Id, IsoInstant, Skill, TrainingContext, UserSkillState } from "./types";

export type IndependenceStage = 1 | 2 | 3 | 4 | 5;

export const INDEPENDENCE_STAGE_LABELS: Record<IndependenceStage, string> = {
  1: "Learning",
  2: "Practising",
  3: "Applying",
  4: "Maintaining",
  5: "Independent",
};

export type AssistSetting = "full" | "partial" | "minimal" | "none";

/** Why a skill is inside the trained set. Listed strongest first. */
export type TrainedReason = "goal" | "prerequisite" | "focus" | "context" | "evidence";

export const TRAINED_REASON_LABELS: Record<TrainedReason, string> = {
  goal: "named in one of your goals",
  prerequisite: "gates a skill you are training",
  focus: "you chose it as your focus",
  context: "matches a context you selected",
  evidence: "you have practised it repeatedly",
};

export interface TrainedSkill {
  skillId: Id;
  /** Every reason that put it in; one skill often has several. */
  reasons: TrainedReason[];
}

export interface IndependenceInput {
  states: UserSkillState[];
  /** Goals. Archived goals are deliberately excluded. */
  goals?: Goal[];
  /** Contexts the user chose in preferences. */
  contexts?: TrainingContext[];
  /** The skill the user picked for today, when they picked one themselves. */
  focusSkillId?: Id;
  /** Skill catalogue, used to read context relevance off the skill graph. */
  skills?: Skill[];
  /** Validated real-world transfers across all skills (transfer.ts verdicts). */
  validatedTransfers: number;
  /**
   * Missions the user reported landing in real life (done and it worked).
   * Self-report — enough for "Applying", never enough for "Maintaining".
   */
  realWorldLandings?: number;
  /**
   * Missions with EVIDENCE of use without a Rapport prompt: a delayed
   * follow-up or retention check reporting the behaviour came back on its own.
   * Completing a mission — at any difficulty — is NOT this, and intent at the
   * time ("would do it again unprompted") is not this either. The stage that
   * says "without prompting" is only reached by evidence of unprompted use.
   */
  unpromptedMissions: number;
  /** Assist level used per recent practice conversation, oldest first. */
  assistLevels?: AssistSetting[];
  now: IsoInstant;
}

export interface IndependenceEvidenceLine {
  label: string;
  value: string;
}

export interface IndependenceRequirement {
  label: string;
  statement: string;
  met: boolean;
  /** What specifically satisfies it, once met. */
  evidence: string;
}

export interface AssistanceTrend {
  /** The most recent practice conversations, oldest first. */
  recent: AssistSetting[];
  /** 0-1 share of recent practice conversations run with no hints. */
  unassistedShare: number;
  /** False below the sample floor: the number exists but must not be claimed. */
  reliable: boolean;
}

export interface IndependenceAssessment {
  stage: IndependenceStage;
  label: string;
  /** One sentence: where you are and what that means practically. */
  summary: string;
  /** The quantities that produced this stage, not a narrative. */
  evidence: IndependenceEvidenceLine[];
  /** What has to happen to move on. Empty once there is nowhere above to go. */
  next: IndependenceRequirement[];
  sessionsPerWeek: number | null;
  nextCheckInDays: number | null;
  /** Skills independence is actually judged on. */
  trainedSkills: TrainedSkill[];
  /** Skills with evidence but no claim on the user. Reported, never blocking. */
  incidentalSkills: Id[];
  readySkills: Id[];
  /** Ready AND untouched for the durability gap. */
  selfSustaining: Id[];
  assistance: AssistanceTrend;
  /** Retained for callers that still want a single line of copy. */
  criteria: string[];
}

const READY_MASTERY = 0.7;
const READY_UNCERTAINTY = 0.18;
const READY_SUCCESS_EVIDENCE = 3;
/** A ready skill untouched this long while still "ready" is proof of durability. */
export const DURABILITY_GAP_DAYS = 56;
const DAY_MS = 86_400_000;
const INDEPENDENT_CHECK_IN_DAYS = 28;

/** Below this, a history is a glance rather than a practice. */
const SUBSTANTIAL_ATTEMPTS = 3;
const SUBSTANTIAL_SUCCESS_EVIDENCE = 4;

/** Practice conversations needed before the hint trend means anything. */
export const ASSISTANCE_SAMPLE = 3;

/**
 * Which skills independence is judged on.
 *
 * The contract: a single exploratory attempt cannot lower the stage, while
 * every way of *choosing* to train something still counts.
 */
export function resolveTrainedSet(input: IndependenceInput): {
  trained: TrainedSkill[];
  incidental: Id[];
} {
  const reasons = new Map<Id, Set<TrainedReason>>();
  const add = (skillId: Id, reason: TrainedReason) => {
    if (!skillId) return;
    const set = reasons.get(skillId) ?? new Set<TrainedReason>();
    set.add(reason);
    reasons.set(skillId, set);
  };

  const activeGoals = (input.goals ?? []).filter((goal) => !goal.archivedAt);

  // 1. What the user actually asked to work on.
  for (const goal of activeGoals) {
    for (const skillId of goal.skillIds) add(skillId, "goal");
  }

  // 2. What gates that. A prerequisite belongs to the ask whether or not the
  //    user ever named it, because without it the goal skill does not land.
  for (const goal of activeGoals) {
    for (const skillId of goal.skillIds) {
      for (const prerequisite of transitivePrerequisites(skillId)) add(prerequisite, "prerequisite");
    }
  }

  // 3. What the user deliberately pointed the app at.
  if (input.focusSkillId) add(input.focusSkillId, "focus");

  // 4. Context relevance, but only where some history already exists. A
  //    selected context describes the world the user wants to cope in; it is
  //    not a licence to be assessed on all 75 skills inside it.
  const byId = new Map((input.skills ?? []).map((skill) => [skill.id, skill]));
  const touched = new Set(
    input.states.filter((state) => state.attemptCount > 0).map((state) => state.skillId),
  );
  for (const context of input.contexts ?? []) {
    for (const skillId of touched) {
      const skill = byId.get(skillId);
      if (skill?.contexts.includes(context)) add(skillId, "context");
    }
  }

  // 5. Substantial repeated evidence, whatever the skill is.
  for (const state of input.states) {
    if (
      state.attemptCount >= SUBSTANTIAL_ATTEMPTS ||
      state.successEvidence >= SUBSTANTIAL_SUCCESS_EVIDENCE
    ) {
      add(state.skillId, "evidence");
    }
  }

  const trained: TrainedSkill[] = [];
  const incidental: Id[] = [];
  for (const state of input.states) {
    const set = reasons.get(state.skillId);
    if (set && set.size > 0) trained.push({ skillId: state.skillId, reasons: [...set] });
    else if (state.attemptCount > 0) incidental.push(state.skillId);
  }
  // A goal named before any practice has no state row yet. Keep it in the set
  // so a freshly-set goal cannot silently produce an empty trained list.
  for (const [skillId, set] of reasons) {
    if (!trained.some((entry) => entry.skillId === skillId)) {
      trained.push({ skillId, reasons: [...set] });
    }
  }
  trained.sort((a, b) => a.skillId.localeCompare(b.skillId));
  return { trained, incidental };
}

function daysSince(instant: IsoInstant | undefined, now: string): number | null {
  if (!instant) return null;
  return (Date.parse(now) - Date.parse(instant)) / DAY_MS;
}

/**
 * How the user is doing on hints, from stored simulations only.
 *
 * Below the sample floor this returns an explicitly unreliable reading rather
 * than a number pretending to be one.
 */
export function assistanceTrend(
  assistLevels: (AssistSetting | undefined)[],
  sample = ASSISTANCE_SAMPLE,
): AssistanceTrend {
  const known = assistLevels.filter(
    (level): level is AssistSetting =>
      level === "full" || level === "partial" || level === "minimal" || level === "none",
  );
  return {
    recent: known.slice(-sample),
    unassistedShare:
      known.length === 0 ? 0 : known.filter((level) => level === "none").length / known.length,
    reliable: known.length >= sample,
  };
}

interface NextStageContext {
  trainedCount: number;
  readySkills: Id[];
  selfSustaining: Id[];
  realWorldLanding: number;
  unpromptedEvidence: number;
  readyNames: string[];
}

/**
 * The honest answer to "what has to happen next?".
 *
 * Every entry names a quantity the user can actually move. An empty list means
 * there is no stage above this one.
 */
function nextStageRequirements(
  stage: IndependenceStage,
  ctx: NextStageContext,
): IndependenceRequirement[] {
  const allReady = ctx.trainedCount > 0 && ctx.readySkills.length === ctx.trainedCount;
  const allDurable = ctx.trainedCount > 0 && ctx.selfSustaining.length === ctx.trainedCount;
  const held = ctx.readyNames.length === 1 ? ctx.readyNames[0] : ctx.readyNames.slice(0, 3).join(", ");
  const plural = (n: number) => (n === 1 ? "" : "s");

  if (stage === 1) {
    return [
      {
        label: "Reach Practising",
        statement: "Build reliable repetitions on at least one skill you are training.",
        met: ctx.readySkills.length > 0,
        evidence: ctx.readySkills.length > 0 ? "Holding: " + held : "No skill is reliable yet.",
      },
    ];
  }
  if (stage === 2) {
    return [
      {
        label: "Reach Applying",
        statement: "Use the behaviour successfully in one real situation — a mission you tried and reported as landing.",
        met: ctx.realWorldLanding >= 1,
        evidence:
          ctx.realWorldLanding >= 1
            ? ctx.realWorldLanding + " landing" + plural(ctx.realWorldLanding) + " recorded."
            : "No real-world landing recorded yet.",
      },
      {
        label: "Hold every trained skill",
        statement:
          "Bring the remaining trained skills up to the same level (" +
          ctx.readySkills.length +
          "/" +
          ctx.trainedCount +
          " now).",
        met: allReady,
        evidence: allReady ? "Every trained skill is holding." : "",
      },
    ];
  }
  if (stage === 3) {
    return [
      {
        label: "Reach Maintaining",
        statement:
          "Use it at least once without a prompt from Rapport — a later check-in where the behaviour came back on its own.",
        met: ctx.unpromptedEvidence >= 1,
        evidence:
          ctx.unpromptedEvidence >= 1
            ? ctx.unpromptedEvidence + " occasion" + plural(ctx.unpromptedEvidence) + " used unprompted, confirmed at a later check-in."
            : "No unprompted use confirmed yet — completing a mission does not count here.",
      },
      {
        label: "Hold every trained skill",
        statement:
          "Bring the remaining trained skills up to the same level (" +
          ctx.readySkills.length +
          "/" +
          ctx.trainedCount +
          " now).",
        met: allReady,
        evidence: allReady ? "Every trained skill is holding." : "",
      },
    ];
  }
  if (stage === 4) {
    return [
      {
        label: "Reach Independent",
        statement:
          "Go " +
          DURABILITY_GAP_DAYS +
          " days without app practice and still hold every trained skill.",
        met: allDurable,
        evidence: allDurable
          ? ctx.selfSustaining.length + " skills held the full gap."
          : ctx.selfSustaining.length + " of " + ctx.trainedCount + " held the gap.",
      },
    ];
  }
  return [];
}

export function assessIndependence(input: IndependenceInput): IndependenceAssessment {
  const { states, validatedTransfers, unpromptedMissions, now } = input;
  const byId = new Map(states.map((state) => [state.skillId, state]));
  const { trained, incidental } = resolveTrainedSet(input);
  const names = new Map((input.skills ?? []).map((skill) => [skill.id, skill.name]));

  const readySkills = trained
    .map((entry) => entry.skillId)
    .filter((skillId) => {
      const state = byId.get(skillId);
      return (
        state !== undefined &&
        state.mastery >= READY_MASTERY &&
        state.masteryUncertainty <= READY_UNCERTAINTY &&
        state.successEvidence >= READY_SUCCESS_EVIDENCE
      );
    });

  const selfSustaining = readySkills.filter((skillId) => {
    const elapsed = daysSince(byId.get(skillId)?.lastPractisedAt, now);
    return elapsed !== null && elapsed >= DURABILITY_GAP_DAYS;
  });

  const trainedCount = trained.length;
  const realWorldLandings = input.realWorldLandings ?? 0;
  // Real-world success, self-reported or deterministically closed. Enough for
  // "Applying" — using it successfully in real situations. Unprompted use
  // implies a landing, so the two are unioned, never summed: one mission must
  // never count twice.
  const realWorldLanding = validatedTransfers + Math.max(realWorldLandings, unpromptedMissions);
  // Evidence the behaviour came back WITHOUT a prompt. Only this reaches
  // "Maintaining" — the stage whose wording promises unprompted use.
  const unpromptedEvidence = unpromptedMissions;
  const allTrainedReady = trainedCount > 0 && readySkills.length === trainedCount;
  const allDurable = trainedCount > 0 && selfSustaining.length === trainedCount;
  const majorityReady = trainedCount > 0 && readySkills.length >= Math.ceil(trainedCount / 2);
  const plural = (n: number) => (n === 1 ? "" : "s");

  const evidence: IndependenceEvidenceLine[] = [];
  const criteria: string[] = [];
  let stage: IndependenceStage;
  let summary: string;
  let sessionsPerWeek: number | null;
  let nextCheckInDays: number | null = null;

  // Ordered so the strongest evidence wins: durability beats unprompted use,
  // which beats mission-landing, which beats raw repetitions. Every gate names
  // stored evidence that matches the stage's own wording — a completed easy
  // mission can reach "Applying", and can never reach "Maintaining".
  if (trainedCount === 0) {
    stage = 1;
    summary = "Nothing is being trained yet, so there is nothing yet to be independent of.";
    sessionsPerWeek = 5;
    criteria.push("Start with one skill: learn, practise, then take a real-world mission.");
  } else if (allTrainedReady && allDurable && realWorldLanding >= 1) {
    stage = 5;
    summary =
      trainedCount +
      " trained skill" +
      plural(trainedCount) +
      " held for over " +
      Math.round(DURABILITY_GAP_DAYS / 7) +
      " weeks without app practice. That is the whole point.";
    sessionsPerWeek = null;
    nextCheckInDays = INDEPENDENT_CHECK_IN_DAYS;
    criteria.push(
      selfSustaining.length +
        " skill" +
        plural(selfSustaining.length) +
        " held " +
        DURABILITY_GAP_DAYS +
        "+ days without app practice. Check back next month, or whenever life changes.",
    );
  } else if (allTrainedReady && unpromptedEvidence >= 1) {
    stage = 4;
    summary = "Every skill you are training holds without prompting. The remaining risk is forgetting.";
    sessionsPerWeek = null;
    nextCheckInDays = 14;
    criteria.push("Every trained skill holds without prompting. Check in every two weeks.");
  } else if (majorityReady && realWorldLanding >= 1) {
    stage = 3;
    summary = "Your skills are landing outside the app. Simulation frequency drops from here.";
    sessionsPerWeek = 2;
    criteria.push("Missions are landing outside the app, so simulation frequency drops from here.");
  } else if (allTrainedReady) {
    // Everything holds in rehearsal, but nothing has been shown outside the
    // app yet. The honest answer is Practising, not Maintaining.
    stage = 2;
    summary =
      "Everything you are training holds in rehearsal. The next evidence that matters is a real conversation.";
    sessionsPerWeek = 3;
    criteria.push("Rehearsal is solid; one real-world mission is what moves this on.");
  } else if (readySkills.length > 0) {
    stage = 2;
    summary =
      readySkills.length +
      " skill" +
      plural(readySkills.length) +
      " reliable; the rest still need real attempts.";
    sessionsPerWeek = 4;
    criteria.push(
      "Reliable repetitions exist on " +
        readySkills.length +
        " skill" +
        plural(readySkills.length) +
        "; shift weight toward real-world missions.",
    );
  } else {
    stage = 2;
    summary = "Practising. Reliability comes from repetitions, so keep taking them.";
    sessionsPerWeek = 4;
    criteria.push(readySkills.length + " of " + trainedCount + " trained skills are solid yet.");
  }

  if (trainedCount > 0) {
    evidence.push({
      label: "Skills being trained",
      value: readySkills.length + "/" + trainedCount + " holding",
    });
  } else {
    evidence.push({ label: "Skills being trained", value: "0" });
  }
  evidence.push({
    label: "Real-world transfer",
    // Strongest signal first: a transfer a person checked, then behaviour that
    // came back without a prompt, then a landing the user reported. The
    // landings used to be missing from this line entirely, so a user with real
    // landings on file was told "none recorded yet" by the same screen whose
    // stage gate was counting those landings.
    value:
      validatedTransfers > 0
        ? validatedTransfers + " validated transfer" + plural(validatedTransfers)
        : unpromptedMissions > 0
          ? unpromptedMissions + " mission" + plural(unpromptedMissions) + " repeated without a prompt"
          : realWorldLandings > 0
            ? realWorldLandings + " mission" + plural(realWorldLandings) + " landed in real life"
            : "none recorded yet",
  });
  if (unpromptedEvidence > 0) {
    evidence.push({
      label: "Used without prompting",
      value: unpromptedEvidence + " time" + plural(unpromptedEvidence) + ", confirmed at a later check-in",
    });
  }
  if (selfSustaining.length > 0) {
    evidence.push({
      label: "Holding without practice",
      value: selfSustaining.length + " for " + DURABILITY_GAP_DAYS + "+ days",
    });
  }
  if (incidental.length > 0) {
    evidence.push({
      label: "Explored, not counted",
      value: incidental.length + " skill" + plural(incidental.length),
    });
  }

  const next = nextStageRequirements(stage, {
    trainedCount,
    readySkills,
    selfSustaining,
    realWorldLanding,
    unpromptedEvidence,
    readyNames: readySkills.map((skillId) => names.get(skillId) ?? skillId),
  });

  return {
    stage,
    label: INDEPENDENCE_STAGE_LABELS[stage],
    summary,
    evidence,
    next,
    sessionsPerWeek,
    nextCheckInDays,
    trainedSkills: trained,
    incidentalSkills: incidental,
    readySkills,
    selfSustaining,
    assistance: assistanceTrend(input.assistLevels ?? []),
    criteria,
  };
}
