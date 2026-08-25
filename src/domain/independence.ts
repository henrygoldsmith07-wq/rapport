// ---------------------------------------------------------------------------
// Independence: "needing Rapport less" as the product's goal state.
//
// Every other app optimises streaks, sessions and time-in-app. This module
// optimises the opposite: successful training should eventually remove the
// need for the app. Five stages, driven only by stored evidence:
//
//   1 Learning     not enough reliable evidence yet            ~5 sessions/wk
//   2 Practising   some skills have reliable repetitions       ~4 sessions/wk
//   3 Applying     real-world missions are landing             ~2–3 sessions/wk
//   4 Maintenance  everything trained holds without prompts    check-in 2 weeks
//   5 Independent  skills have held across a long no-app gap   check in next month
//
// Stage 5 is measured, not declared: at least one trained skill must have
// gone WITHOUT app practice for eight weeks while its success evidence
// remains intact. Surviving the gap is the proof.
// ---------------------------------------------------------------------------

import type { Id, UserSkillState } from "./types";

export interface IndependenceInput {
  states: UserSkillState[];
  /** Skills with at least one attempt (the trained set). */
  trained?: Id[];
  /** Validated real-world transfers across all skills (transfer.ts verdicts). */
  validatedTransfers: number;
  /** Missions whose ladder ended "would repeat unprompted: yes". */
  unpromptedMissions: number;
  now: string;
}

export interface IndependenceAssessment {
  stage: 1 | 2 | 3 | 4 | 5;
  label: string;
  sessionsPerWeek: number | null;
  nextCheckInDays: number | null;
  readySkills: Id[];
  trainedCount: number;
  criteria: string[];
}

const READY_MASTERY = 0.7;
const READY_UNCERTAINTY = 0.18;
const READY_SUCCESS_EVIDENCE = 3;
/** A ready skill untouched this long while still "ready" is proof of durability. */
const DURABILITY_GAP_DAYS = 56;
const DAY_MS = 86_400_000;
const INDEPENDENT_CHECK_IN_DAYS = 28;

export function assessIndependence(input: IndependenceInput): IndependenceAssessment {
  const { states, validatedTransfers, unpromptedMissions, now } = input;

  const readySkills = states
    .filter((s) => s.mastery >= READY_MASTERY && s.masteryUncertainty <= READY_UNCERTAINTY && s.successEvidence >= READY_SUCCESS_EVIDENCE)
    .map((s) => s.skillId);
  const readySet = new Set(readySkills);
  const trainedStates = states.filter((s) => s.attemptCount > 0);
  const trainedCount = input.trained?.length ?? trainedStates.length;

  const durableReady = readySkills.filter((skillId) => {
    const state = states.find((s) => s.skillId === skillId)!;
    if (!state.lastPractisedAt) return false;
    return (Date.parse(now) - Date.parse(state.lastPractisedAt)) / DAY_MS >= DURABILITY_GAP_DAYS;
  });

  const realWorldLanding = validatedTransfers + unpromptedMissions;
  const majorityReady = trainedCount > 0 && readySkills.length >= Math.ceil(trainedCount / 2);
  const allTrainedReady = trainedCount > 0 && readySkills.length >= trainedCount;

  const criteria: string[] = [];
  let stage: 1 | 2 | 3 | 4 | 5;
  let label: string;
  let sessionsPerWeek: number | null;
  let nextCheckInDays: number | null = null;

  // Ordered so the strongest evidence wins: durability beats maintenance,
  // which beats mission-landing, which beats raw repetitions.
  const anyReady = readySkills.length > 0;

  if (trainedCount === 0) {
    stage = 1;
    label = "Learning";
    sessionsPerWeek = 5;
    criteria.push("Start with one skill: learn, practise, then take a real-world mission.");
  } else if (allTrainedReady && durableReady.length === trainedCount) {
    stage = 5;
    label = "Independent";
    sessionsPerWeek = null;
    nextCheckInDays = INDEPENDENT_CHECK_IN_DAYS;
    criteria.push(
      `${durableReady.length} skill${durableReady.length === 1 ? "" : "s"} held ${DURABILITY_GAP_DAYS}+ days without app practice. You are done — check back next month or whenever life changes.`,
    );
  } else if (allTrainedReady) {
    stage = 4;
    label = "Maintenance";
    sessionsPerWeek = null;
    nextCheckInDays = 14;
    criteria.push("Every trained skill holds without prompting. Check in every two weeks.");
  } else if ((majorityReady || anyReady) && realWorldLanding >= 1) {
    stage = 3;
    label = "Applying";
    sessionsPerWeek = 2;
    criteria.push("Missions are landing outside the app — simulation frequency drops from here.");
  } else if (anyReady || trainedCount > 0) {
    stage = 2;
    label = "Practising";
    sessionsPerWeek = 4;
    criteria.push(`Reliable repetitions exist on ${readySkills.length} skill${readySkills.length === 1 ? "" : "s"}; shift weight toward real-world missions.`);
  } else {
    stage = 1;
    label = "Learning";
    sessionsPerWeek = 5;
    criteria.push(`${readySkills.length} of ${trainedCount} trained skills are solid yet.`);
  }

  return {
    stage,
    label,
    sessionsPerWeek,
    nextCheckInDays,
    readySkills,
    trainedCount,
    criteria,
  };
}
