import { behaviourForSkill, skillForBehaviour } from "./behaviours";
import { BEHAVIOUR_KEYS } from "./types";
import { ledgerConfidence } from "./confidence";
import { reliabilityByBehaviour } from "./agreement";
import type { BehaviourRaterItem, BehaviourReliability } from "./agreement";
import type {
  AssistLevel,
  BehaviourKey,
  BehaviourScore,
  ChallengeAttempt,
  Id,
  IsoInstant,
  Simulation,
  SimulationEvaluation,
  UserSkillState,
} from "./types";
import type { HumanEvidenceState } from "./human-evidence";

/** Evidence channels are intentionally not collapsed into one score. */
export const EVIDENCE_SOURCES = [
  "simulator",
  "self-reported-mission",
  "human-rated",
  "validated-transfer",
] as const;
export type EvidenceSource = (typeof EVIDENCE_SOURCES)[number];

export interface EvidenceSourceSummary {
  count: number;
  meanPerformance: number | null;
  lastAt: IsoInstant | null;
}

export type ConfidenceLevel = "high" | "moderate" | "low" | "insufficient evidence";

export interface BehaviourEvidenceProfile {
  behaviour: BehaviourKey;
  /** The skill the evidence most directly maps to, when the link is known. */
  skillId?: Id;
  /** Counts independent observations; validated transfer is a subset of human-rated data. */
  amountOfEvidence: number;
  /** A sampling-confidence estimate, not competence. */
  confidence: number;
  /** Categorical confidence considering amount, consistency, transcript quality, rubric reliability, extraction uncertainty. */
  confidenceLevel: ConfidenceLevel;
  /** Why that confidence level, for inspectability. */
  confidenceReasons: string[];
  /** Most recent observed performance across the separate evidence channels. */
  recentPerformance: number | null;
  /** Distinct simulator situations that exercised this behaviour. */
  scenarioDiversity: number;
  /** Assistance used on the most recent simulator observation. */
  assistance: AssistLevel | null;
  /** Current retention estimate for the linked skill, when available. */
  retention: number | null;
  /** Remaining uncertainty in the evidence sample, separate from mastery. */
  uncertainty: number;
  sources: Record<EvidenceSource, EvidenceSourceSummary>;
}

interface Observation {
  behaviour: BehaviourKey;
  skillId?: Id;
  source: EvidenceSource;
  performance: number;
  at: IsoInstant;
  scenarioId?: Id;
  /** The simulation this observation came from, so its transcript quality can be graded. */
  simulationId?: Id;
  assistance?: AssistLevel;
}

export interface EvidenceLedgerInput {
  evaluations: SimulationEvaluation[];
  simulations: Simulation[];
  attempts: ChallengeAttempt[];
  states: UserSkillState[];
  humanEvidence?: HumanEvidenceState;
}

function emptySources(): Record<EvidenceSource, EvidenceSourceSummary> {
  return {
    simulator: { count: 0, meanPerformance: null, lastAt: null },
    "self-reported-mission": { count: 0, meanPerformance: null, lastAt: null },
    "human-rated": { count: 0, meanPerformance: null, lastAt: null },
    "validated-transfer": { count: 0, meanPerformance: null, lastAt: null },
  };
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));
}

function missionPerformance(attempt: ChallengeAttempt): number | null {
  // Only a moment that happened is evidence about the behaviour. "No",
  // "no opportunity" and "wrong situation" are check-ins about the world, not
  // performance — the store stamps completedAt on the last two and the event
  // log keeps "no" as comfort-only, so counting any of them here would add a
  // zero the user never earned and drag the ledger's recent score down.
  switch (attempt.outcome) {
    case "yes":
      return 1;
    case "partly":
      return 0.5;
    default:
      return null;
  }
}

function addObservation(observations: Observation[], observation: Observation): void {
  observations.push({ ...observation, performance: clamp01(observation.performance) });
}

function sourceSummary(observations: Observation[], source: EvidenceSource): EvidenceSourceSummary {
  const values = observations.filter((item) => item.source === source);
  if (values.length === 0) return { count: 0, meanPerformance: null, lastAt: null };
  const ordered = [...values].sort((a, b) => a.at.localeCompare(b.at));
  return {
    count: values.length,
    meanPerformance: values.reduce((sum, item) => sum + item.performance, 0) / values.length,
    lastAt: ordered[ordered.length - 1]?.at ?? null,
  };
}

function observationsFor(
  input: EvidenceLedgerInput,
): Map<BehaviourKey, Observation[]> {
  const simulationsById = new Map(input.simulations.map((simulation) => [simulation.id, simulation]));
  const byBehaviour = new Map<BehaviourKey, Observation[]>();
  const add = (observation: Observation) => {
    const list = byBehaviour.get(observation.behaviour) ?? [];
    addObservation(list, observation);
    byBehaviour.set(observation.behaviour, list);
  };

  for (const evaluation of input.evaluations) {
    const simulation = simulationsById.get(evaluation.simulationId);
    const skillId = simulation?.scenario.skillIds[0] ?? evaluation.nextExercise.skillId;
    for (const score of evaluation.scores.filter((item) => item.reliable)) {
      add({
        behaviour: score.key,
        skillId,
        source: "simulator",
        performance: score.score,
        at: evaluation.createdAt,
        scenarioId: simulation?.scenarioId,
        simulationId: simulation?.id,
        assistance: simulation?.assistLevel,
      });
    }
  }

  for (const attempt of input.attempts) {
    const performance = missionPerformance(attempt);
    const behaviour = attempt.challenge.behaviour ?? behaviourForSkill(attempt.challenge.skillId);
    if (performance === null || !behaviour) continue;
    add({
      behaviour,
      skillId: attempt.challenge.skillId,
      source: "self-reported-mission",
      performance,
      at: attempt.completedAt ?? attempt.assignedAt,
    });
  }

  const human = input.humanEvidence;
  if (human) {
    const activeRatings = human.ratings.filter((rating) => rating.status !== "excluded");
    for (const item of human.items) {
      const ratings = activeRatings.filter((rating) => rating.itemId === item.id);
      for (const key of BEHAVIOUR_KEYS) {
        const labels = ratings.flatMap((rating) => rating.labels.filter((label) => label.key === key));
        if (labels.length === 0) continue;
        const performance = labels.reduce((sum, label) => sum + clamp01(label.score), 0) / labels.length;
        const skillId = item.skillIds[0] ?? skillForBehaviour(key);
        add({
          behaviour: key,
          skillId,
          source: "human-rated",
          performance,
          at: item.occurredAt,
        });

        const raterCount = new Set(ratings.map((rating) => rating.raterId)).size;
        const disagreement = human.disagreements.find(
          (candidate) => candidate.itemId === item.id && candidate.behaviourKey === key,
        );
        const adjudicated = human.adjudications.some(
          (candidate) => candidate.itemId === item.id && candidate.behaviourKey === key,
        );
        if (item.kind === "real-world-challenge" && (adjudicated || (raterCount >= 2 && disagreement?.status !== "open"))) {
          add({
            behaviour: key,
            skillId,
            source: "validated-transfer",
            performance,
            at: item.occurredAt,
          });
        }
      }
    }
  }

  return byBehaviour;
}

/**
 * Collapse a per-behaviour reliability row into the single 0-1 figure the
 * confidence model expects. Agreement statistics are only comparable within
 * their own family, so this takes the strongest available evidence of
 * consistency in a fixed order rather than averaging incompatible numbers:
 * categorical agreement (kappa) first, then weighted agreement, then exact
 * agreement, and finally the inverse of mean score disagreement.
 *
 * Returns null when the row carries no usable statistic — an unmeasured rubric
 * is unknown, not reliable, and confidenceFor treats null as "no signal".
 */
function reliabilityScore(reliability: BehaviourReliability): number | null {
  const { cohenKappa, weightedAgreement, exactAgreement, meanAbsDisagreement } = reliability;
  if (cohenKappa !== null && cohenKappa !== undefined) return clamp01(cohenKappa);
  if (weightedAgreement !== null && weightedAgreement !== undefined) return clamp01(weightedAgreement);
  if (exactAgreement !== null && exactAgreement !== undefined) return clamp01(exactAgreement);
  if (meanAbsDisagreement !== null && meanAbsDisagreement !== undefined) return clamp01(1 - meanAbsDisagreement);
  return null;
}

function profileFor(
  behaviour: BehaviourKey,
  observations: Observation[],
  states: UserSkillState[],
  /** Latest evaluation's scores for this behaviour, for extraction uncertainty. */
  recentBehaviourScores?: BehaviourScore[],
  /** Per-behaviour human agreement, when any human ratings exist. */
  reliability?: BehaviourReliability | null,
  /** Simulations by id, for transcript quality. */
  simulationsById?: Map<Id, Simulation>,
): BehaviourEvidenceProfile {
  const ordered = [...observations].sort((a, b) => a.at.localeCompare(b.at));
  const skillId = ordered.find((item) => item.skillId)?.skillId ?? skillForBehaviour(behaviour);
  const state = skillId ? states.find((item) => item.skillId === skillId) : undefined;
  const sources = emptySources();
  for (const source of EVIDENCE_SOURCES) sources[source] = sourceSummary(ordered, source);

  const independentCount = sources.simulator.count + sources["self-reported-mission"].count + sources["human-rated"].count;
  const uncertainty = independentCount === 0 ? 0.75 : Math.max(0.15, Math.min(0.75, 0.7 / Math.sqrt(independentCount)));
  const simulator = ordered.filter((item) => item.source === "simulator");
  const recent = ordered[ordered.length - 1];
  const scenarioDiversity = new Set(simulator.flatMap((item) => (item.scenarioId ? [item.scenarioId] : []))).size;

  // Confidence is the shared five-factor implementation in confidence.ts, not a
  // second local formula. The two previously shared identical thresholds while
  // this one silently ignored transcript quality and extraction uncertainty —
  // the two factors that most often make a thin transcript look stronger than
  // it is — and substituted a constant for rubric reliability.
  const latestSimulationId = [...simulator].reverse().find((item) => item.simulationId)?.simulationId;
  const conf = ledgerConfidence({
    behaviour,
    amountOfEvidence: independentCount,
    recentScores: ordered.map((item) => item.performance),
    ...(latestSimulationId && simulationsById?.get(latestSimulationId)
      ? { simulation: simulationsById.get(latestSimulationId)! }
      : {}),
    ...(recentBehaviourScores ? { recentBehaviourScores } : {}),
    rubricReliability: reliability ? reliabilityScore(reliability) : null,
    behaviourReliability: reliability ?? null,
    // An observation only reaches this ledger when the evaluator marked it
    // reliable, so the hard gate in confidenceFor is already satisfied.
    reliable: independentCount > 0,
  });

  const profile: BehaviourEvidenceProfile = {
    behaviour,
    amountOfEvidence: independentCount,
    confidence: conf.score,
    confidenceLevel: conf.level,
    confidenceReasons: conf.reasons,
    recentPerformance: recent?.performance ?? null,
    scenarioDiversity,
    assistance: simulator[simulator.length - 1]?.assistance ?? null,
    retention: state?.retentionEstimate ?? null,
    uncertainty: Number(uncertainty.toFixed(3)),
    sources,
  };
  if (skillId) profile.skillId = skillId;
  return profile;
}

/** Build a behaviour-level ledger without ever pretending the sources are interchangeable. */
export function buildEvidenceLedger(input: EvidenceLedgerInput): BehaviourEvidenceProfile[] {
  const observations = observationsFor(input);
  const simulationsById = new Map(input.simulations.map((simulation) => [simulation.id, simulation]));

  // Human agreement per behaviour, when raters exist. Without ratings the row is
  // absent and rubric reliability stays null — unknown, never assumed good.
  const reliabilityByKey = new Map<string, BehaviourReliability>();
  if (input.humanEvidence) {
    const entries = raterEntriesFor(input.humanEvidence);
    if (entries.length > 0) {
      for (const row of reliabilityByBehaviour(entries)) reliabilityByKey.set(row.behaviour, row);
    }
  }

  // The most recent evaluation's scores per behaviour, so extraction uncertainty
  // reflects the transcript the user actually produced rather than a constant.
  const recentScoresByBehaviour = new Map<BehaviourKey, BehaviourScore[]>();
  const newestFirst = [...input.evaluations].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  for (const evaluation of newestFirst) {
    for (const score of evaluation.scores) {
      if (!recentScoresByBehaviour.has(score.key)) {
        recentScoresByBehaviour.set(
          score.key,
          evaluation.scores.filter((item) => item.key === score.key),
        );
      }
    }
  }

  return BEHAVIOUR_KEYS.map((behaviour) =>
    profileFor(
      behaviour,
      observations.get(behaviour) ?? [],
      input.states,
      recentScoresByBehaviour.get(behaviour),
      reliabilityByKey.get(behaviour) ?? null,
      simulationsById,
    ),
  );
}

/**
 * Per-behaviour rater entries from human evidence, in the shape the agreement
 * module expects. Kept local rather than importing the benchmark's corpus
 * builder because this reads the user's own ratings, not the research corpus.
 */
function raterEntriesFor(state: HumanEvidenceState): BehaviourRaterItem[] {
  const groups = new Map<string, BehaviourRaterItem>();
  for (const rating of state.ratings) {
    if (rating.status === "excluded") continue;
    for (const label of rating.labels) {
      const entry = groups.get(label.key) ?? { behaviour: label.key, categorical: [], scores: [] };
      entry.categorical.push(label.decision);
      entry.scores.push(label.score);
      groups.set(label.key, entry);
    }
  }
  return [...groups.values()];
}

export function evidenceSourceLabel(source: EvidenceSource): string {
  switch (source) {
    case "simulator":
      return "Simulator";
    case "self-reported-mission":
      return "Self-reported mission";
    case "human-rated":
      return "Human-rated";
    case "validated-transfer":
      return "Validated transfer";
  }
}

