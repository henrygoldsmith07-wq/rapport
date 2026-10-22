import { behaviourForSkill } from "./behaviours";
import { realWorldLandingCount, type MissionRecord } from "./real-world-mission";
import { buildTransferRecords, delayedTransferCheck, trainedVersusUntrained } from "./transfer";
import type {
  ChallengeAttempt,
  Id,
  Reflection,
  Simulation,
  SimulationEvaluation,
} from "./types";
// Type-only: erased at compile time, so this module keeps depending on the
// landing rule without taking a runtime dependency on the preparation feature.
import type { UpcomingSituation } from "./preparation";

// ---------------------------------------------------------------------------
// The transfer evidence behind the independence stage.
//
// Independence claims a skill is "landing" outside the app. That claim needs a
// real-world attempt behind it, and the honest number has to keep three very
// different things apart:
//
//   * a completed mission the user rated as manageable    — their own report
//   * a transfer loop closed on deterministic scores      — computed here
//   * a loop independently checked by a person            — researcher tooling
//
// The third is the only one that earns the word "validated", and in the
// consumer app it is always zero: there is no human rater behind a user's own
// history. Reporting that as zero, plainly, is the entire point. It is what
// stops the product implying its evaluator has been checked against a person,
// which is the one claim this app must never make.
//
// The split here also keeps independence.ts free of the transfer machinery: it
// consumes two numbers, and this module is responsible for producing them
// honestly.
// ---------------------------------------------------------------------------

export interface TransferEvidenceInput {
  /** Skills independence is actually judged on. */
  trainedSkillIds: Id[];
  evaluations: SimulationEvaluation[];
  simulations: Simulation[];
  attempts: ChallengeAttempt[];
  reflections: Reflection[];
  /**
   * The mission records, when the caller has them. They carry the user's own
   * report of whether the behaviour landed, which the attempt record alone
   * cannot: a mission answered "they responded" is a landing even when the
   * moment was rated hard.
   */
  missions?: MissionRecord[];
  /**
   * Situations the user prepared for and then handled. Separate real-world
   * attempts with their own record, so there is nothing to de-duplicate
   * against.
   */
  situations?: UpcomingSituation[];
}

export interface TransferEvidence {
  /**
   * Real-world landings: missions the user reported landing, and prepared
   * situations they then handled. A self-report, counted by the same rule the
   * independence stage gate uses, so the two can never disagree.
   */
  landings: number;
  /** Transfer loops that closed end to end on deterministic transcript scores. */
  closedLoops: number;
  /**
   * Loops independently checked by a person. Always 0 in the consumer app.
   * Kept as a field rather than dropped so the UI has something to say.
   */
  validatedLoops: number;
  /** Mean baseline-to-unseen movement where both ends exist. */
  meanGain: number | null;
  /**
   * Whether the trained behaviour moved more than the ones the loop never aimed
   * at. Null when there is not enough material to judge — the check must be
   * allowed to say nothing rather than say something flattering.
   */
  specific: boolean | null;
  /**
   * Whether a later conversation, at least `DELAYED_CHECK_DAYS` after the
   * unseen practice, still showed the gain over baseline. Null when no such
   * conversation exists yet — the question is genuinely open, not answered
   * optimistically.
   */
  persisted: boolean | null;
  /** One line stating what this evidence can and cannot support. */
  note: string;
}

/** Below this, movement is noise and must not be described as a gain. */
const MEANINGFUL_GAIN = 0.08;

export function transferEvidence(input: TransferEvidenceInput): TransferEvidence {
  // The bar for "landed" is defined once, in real-world-mission.ts, so every
  // source that can claim a landing agrees on what it means. This used to carry
  // its own copy of the test, which had drifted: it excluded only "no", so a
  // "no opportunity" report counted as a real-world success. It then drifted
  // the other way, when it was reduced to reading the attempt record alone:
  // the stage gate read the mission ladder and the prepared situations too,
  // so this count could sit below the count the gate used, and the Progress
  // screen could say "Missions landed: 0" beside a stage that said otherwise.
  // One rule, one count: realWorldLandingCount.
  //
  // Without missions and situations the rule reduces to the attempt-level bar,
  // so a caller that cannot supply them keeps the behaviour it had.
  const landings = realWorldLandingCount(
    input.attempts,
    input.missions ?? [],
    input.situations ?? [],
  );

  // An empty set, deliberately. transfer.ts treats an absent set as "assume
  // human-validated", which is the right default for a research harness and the
  // wrong one here.
  const noHumanValidation = new Set<string>();
  let closedLoops = 0;
  const gains: number[] = [];
  // Specificity, per trained behaviour. Aggregated conservatively: a single
  // "everything moved together" verdict taints the claim, because the failure
  // mode it catches is exactly the one that flatters the app — feeling more at
  // ease with the simulator, or with being observed, rather than having
  // trained anything.
  const specificity: boolean[] = [];
  // Persistence, per trained behaviour: did the gain still show up in a later
  // conversation on yet another scenario? Aggregated conservatively for the
  // same reason as specificity — a single behaviour that regressed to baseline
  // means the gain has not been shown to be durable.
  const persistence: boolean[] = [];

  for (const skillId of input.trainedSkillIds) {
    const behaviour = behaviourForSkill(skillId);
    if (!behaviour) continue;
    const loopInput = {
      skillId,
      behaviour,
      evaluations: input.evaluations,
      simulations: input.simulations,
      attempts: input.attempts,
      reflections: input.reflections,
      humanValidatedBehaviours: noHumanValidation,
    };
    const records = buildTransferRecords(loopInput);
    for (const record of records) {
      if (record.phase === "analysis" && record.gain !== null) {
        closedLoops += 1;
        gains.push(record.gain);
      }
      const check = delayedTransferCheck(
        { evaluations: input.evaluations, simulations: input.simulations },
        record,
      );
      if (check.persisted !== null) persistence.push(check.persisted);
    }
    const report = trainedVersusUntrained(loopInput);
    if (report.specific !== null) specificity.push(report.specific);
  }

  const specific = specificity.length === 0
    ? null
    : specificity.every((value) => value);

  const persisted = persistence.length === 0
    ? null
    : persistence.every((value) => value);

  const meanGain = gains.length
    ? Number((gains.reduce((sum, gain) => sum + gain, 0) / gains.length).toFixed(3))
    : null;

  const plural = (n: number) => (n === 1 ? "" : "s");
  let note: string;
  if (closedLoops === 0) {
    note =
      landings > 0
        ? "No transfer loop has closed yet. One needs a practice conversation, a real-world mission, and a later practice conversation on a different scenario."
        : "No real-world mission completed yet. One mission is enough to start this.";
  } else if (meanGain !== null && meanGain >= MEANINGFUL_GAIN) {
    note =
      closedLoops +
      " loop" +
      plural(closedLoops) +
      " closed, mean movement " +
      (meanGain > 0 ? "+" : "") +
      meanGain.toFixed(2) +
      ". That is Rapport scoring itself — no person has checked it.";
  } else {
    note =
      closedLoops +
      " loop" +
      plural(closedLoops) +
      " closed with little movement (" +
      (meanGain === null ? "n/a" : meanGain.toFixed(2)) +
      "). Transfer is not demonstrated on this evidence.";
  }

  // The specificity caveat rides along with a positive gain, because a gain
  // where everything moved together is the one number on this screen that could
  // flatter the product without being true.
  if (specific === false && closedLoops > 0 && meanGain !== null && meanGain >= MEANINGFUL_GAIN) {
    note +=
      " Behaviours the loop never aimed at moved by a similar amount, so this may be growing comfort with practice rather than the skill itself. Treat it as suggestive until the trained behaviour moves further than the rest.";
  } else if (specific === true && closedLoops > 0) {
    note +=
      " The trained behaviour moved more than ones the loop never aimed at, which is what separates a trained change from general ease.";
  }

  // Persistence is the last question, and the one most often skipped: the gain
  // showed up in one later conversation. Did it stay up once that conversation
  // was over and a different one began?
  if (persisted === false) {
    note +=
      " A later conversation fell back to about baseline, so what was seen did not hold once time passed.";
  }

  return { landings, closedLoops, validatedLoops: 0, meanGain, specific, persisted, note };
}
