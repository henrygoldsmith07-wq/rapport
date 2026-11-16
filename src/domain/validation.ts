// ---------------------------------------------------------------------------
// Rapport vs human validation — per-behaviour, no hiding.
//
// The evaluator's output is compared against the human consensus from the
// corpus. Results are broken down by behaviour so a single overall number cannot
// hide that the system is weak on empathy or curiosity while being good on
// question quality. Every comparison carries the exact human evidence and the
// system evidence side by side, so a reviewer can audit the disagreement
// without taking any metric on trust.
//
// Human ratings are never fabricated: a missing human rating is a gap. A
// behaviour where inter-rater agreement is weak is reported as weak rather than
// smoothed into the overall.
//
// Per behaviour this module reports seven things:
//
//   1. mean absolute error          (system vs human consensus score)
//   2. rank correlation             (Spearman ρ — monotonicity of the ranking)
//   3. score calibration            (binned predicted vs observed, with ECE)
//   4. false positives              (system strong where humans say absent)
//   5. false negatives              (system weak where humans say present)
//   6. evidence-span match          (do system and humans cite the same turns?)
//   7. confidence calibration       (does high confidence coincide with low error?)
//
// All eleven corpus behaviours always appear in the report. A behaviour with no
// comparable data yet renders as an explicit gap, never as a pass.
// ---------------------------------------------------------------------------

import type { BehaviourKey, Id } from "./types";
import type { CorpusBenchmark, CorpusBehaviour, CorpusEvidenceSpan } from "./corpus";
import { CORPUS_BEHAVIOURS, CORPUS_BEHAVIOUR_MAP } from "./corpus";
import { pearsonCorrelation, spearmanCorrelation } from "./agreement";

/** What a caller supplies per item: the evaluator's own output, verbatim. */
export interface SystemBehaviourScore {
  key: BehaviourKey;
  score: number;
  evidence: string;
  /** Turn-level evidence spans for this behaviour, when span validation is wanted. */
  spans?: CorpusEvidenceSpan[];
  /** The system's own confidence for this score, 0–1, when confidence calibration is wanted. */
  confidence?: number;
}

export type SystemScoresByItem = Map<Id, SystemBehaviourScore[]>;

export interface ComparisonRecord {
  itemId: Id;
  behaviour: CorpusBehaviour;
  internalKey: BehaviourKey;
  systemScore: number;
  systemEvidence: string;
  humanScore: number;
  humanDecision: string;
  humanEvidence: string[];
  absoluteError: number;
  classification: "aligned" | "false-positive" | "false-negative" | "uncertain";
  consensusMethod: string;
  rubricVersion: string;
  /** Turn-level evidence carried by each side for this comparison. */
  systemSpans: CorpusEvidenceSpan[];
  humanSpans: CorpusEvidenceSpan[];
  /** System's stated confidence for this score, when supplied. */
  systemConfidence?: number;
}

// ---------------------------------------------------------------------------
// Metric shapes
// ---------------------------------------------------------------------------

/** A pair of scores within this tolerance counts as aligned for confidence accuracy. */
export const CONFIDENCE_ACCURACY_TOLERANCE = 0.15;

/**
 * Minimum number of comparisons before a per-behaviour verdict claims anything
 * about reliability. Below this, Pearson's r is either unavailable (n<2) or
 * vacuous (n=2 always gives ±1), so `pr === null` must never count as a pass.
 */
export const MIN_VERDICT_COMPARISONS = 8;

export interface CalibrationBin {
  /** Half-open range [lo, hi) of system scores; the last bin is closed. */
  range: [number, number];
  n: number;
  meanSystem: number | null;
  meanHuman: number | null;
  /** |meanSystem − meanHuman| within the bin. */
  absoluteGap: number | null;
}

export interface ScoreCalibration {
  bins: CalibrationBin[];
  /** Expected calibration error: Σ (n_bin/N)·|meanSystem − meanHuman|. Null without records. */
  expectedCalibrationError: number | null;
}

export interface SpanMatchMetrics {
  /** Human-cited evidence turns for this behaviour across all items. */
  humanSpans: number;
  /** System-cited evidence turns for this behaviour across all items. */
  systemSpans: number;
  /** Turns cited by both sides with the same role. */
  matched: number;
  precision: number | null;
  recall: number | null;
  f1: number | null;
}

export interface ConfidenceBand {
  band: "low" | "moderate" | "high";
  n: number;
  meanConfidence: number | null;
  /** Share of the band's comparisons within CONFIDENCE_ACCURACY_TOLERANCE of the human score. */
  observedAccuracy: number | null;
}

export interface ConfidenceCalibration {
  bands: ConfidenceBand[];
  /** Σ (n_band/N)·|meanConfidence − observedAccuracy|. Null when no confidences supplied. */
  expectedCalibrationError: number | null;
  /**
   * Spearman ρ between stated confidence and absolute error. A calibrated
   * system scores negative here: more confident, less wrong.
   */
  confidenceErrorCorrelation: number | null;
}

export interface BehaviourValidation {
  /**
   * The behaviour's own name: a corpus rubric slug for imported corpora, or
   * whatever internal key the caller's taxonomy used (the workspace bridge
   * passes evaluator keys straight through).
   */
  behaviour: string;
  internalKeys: BehaviourKey[];
  compared: number;
  meanAbsoluteError: number | null;
  pearsonR: number | null;
  spearmanR: number | null;
  exactAgreementRate: number | null; // within tolerance
  calibration: ScoreCalibration | null;
  falsePositives: number;
  falseNegatives: number;
  uncertain: number;
  spanMatch: SpanMatchMetrics | null;
  confidenceCalibration: ConfidenceCalibration | null;
  worstExamples: ComparisonRecord[];
  verdict: string;
}

export interface ValidationReport {
  compared: number;
  meanAbsoluteError: number | null;
  overallPearsonR: number | null;
  overallSpearmanR: number | null;
  perBehaviour: BehaviourValidation[];
  note: string;
}

function classificationFor(system: number, humanScore: number, humanDecision: string): ComparisonRecord["classification"] {
  if (humanDecision === "uncertain" || humanDecision === "not-applicable") return "uncertain";
  if (humanDecision === "absent" && system >= 0.6) return "false-positive";
  if (humanDecision === "present" && system <= 0.35) return "false-negative";
  return Math.abs(system - humanScore) <= 0.2 ? "aligned" : "uncertain";
}

const CALIBRATION_BIN_EDGES = [0, 0.2, 0.4, 0.6, 0.8, 1] as const;

function binIndexFor(score: number): number {
  // Scores exactly at 1 land in the final (closed) bin.
  for (let i = CALIBRATION_BIN_EDGES.length - 2; i >= 0; i -= 1) {
    if (score >= CALIBRATION_BIN_EDGES[i]!) return i;
  }
  return 0;
}

function scoreCalibration(group: ComparisonRecord[]): ScoreCalibration {
  const bins: CalibrationBin[] = [];
  for (let i = 0; i < CALIBRATION_BIN_EDGES.length - 1; i += 1) {
    bins.push({ range: [CALIBRATION_BIN_EDGES[i]!, CALIBRATION_BIN_EDGES[i + 1]!], n: 0, meanSystem: null, meanHuman: null, absoluteGap: null });
  }
  const sums = bins.map(() => ({ sys: 0, hum: 0 }));
  for (const r of group) {
    const index = binIndexFor(r.systemScore);
    const bin = bins[index]!;
    const sum = sums[index]!;
    bin.n += 1;
    sum.sys += r.systemScore;
    sum.hum += r.humanScore;
  }
  let eceSum = 0;
  let total = 0;
  bins.forEach((bin, i) => {
    const sum = sums[i]!;
    total += bin.n;
    if (bin.n > 0) {
      bin.meanSystem = Number((sum.sys / bin.n).toFixed(4));
      bin.meanHuman = Number((sum.hum / bin.n).toFixed(4));
      bin.absoluteGap = Number(Math.abs(bin.meanSystem - bin.meanHuman).toFixed(4));
      eceSum += bin.n * bin.absoluteGap;
    }
  });
  return {
    bins,
    expectedCalibrationError: total === 0 ? null : Number((eceSum / total).toFixed(4)),
  };
}

/** Consensus-derived spans carry this sentinel instead of a real transcript turn id. */
const CONSENSUS_TURN_SENTINEL = "consensus";

function normaliseQuote(text: string): string {
  return text.toLowerCase().replace(/\s+/g, " ").trim();
}

function quotesOverlap(a: string, b: string): boolean {
  const na = normaliseQuote(a);
  const nb = normaliseQuote(b);
  if (na.length === 0 || nb.length === 0) return false;
  return na.includes(nb) || nb.includes(na);
}

function spansReferToSameEvidence(system: CorpusEvidenceSpan, human: CorpusEvidenceSpan): boolean {
  if (system.role !== human.role) return false;
  const bothReal = system.turnId !== CONSENSUS_TURN_SENTINEL && human.turnId !== CONSENSUS_TURN_SENTINEL;
  // Adjudicated corpora cite real turns: identity of turn + role is decisive.
  if (bothReal) return system.turnId === human.turnId;
  // Consensus spans quote text rather than pointing at turns, so the fallback
  // is textual: the shorter citation must appear inside the longer one.
  return quotesOverlap(system.quote, human.quote);
}

function spanMetricsFor(system: CorpusEvidenceSpan[], human: CorpusEvidenceSpan[]): SpanMatchMetrics {
  const unmatchedSystem = [...system];
  let matched = 0;
  for (const humanSpan of human) {
    const index = unmatchedSystem.findIndex((systemSpan) => spansReferToSameEvidence(systemSpan, humanSpan));
    if (index >= 0) {
      unmatchedSystem.splice(index, 1);
      matched += 1;
    }
  }
  const precision = system.length === 0 ? null : matched / system.length;
  const recall = human.length === 0 ? null : matched / human.length;
  const f1 = precision !== null && recall !== null && precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : null;
  return {
    humanSpans: human.length,
    systemSpans: system.length,
    matched,
    precision: precision === null ? null : Number(precision.toFixed(3)),
    recall: recall === null ? null : Number(recall.toFixed(3)),
    f1: f1 === null ? null : Number(f1.toFixed(3)),
  };
}

function pooledSpanMatch(groups: ComparisonRecord[]): SpanMatchMetrics | null {
  const hasAny = groups.some((r) => r.systemSpans.length > 0 || r.humanSpans.length > 0);
  if (!hasAny) return null;
  const system: CorpusEvidenceSpan[] = groups.flatMap((r) => r.systemSpans);
  const human: CorpusEvidenceSpan[] = groups.flatMap((r) => r.humanSpans);
  return spanMetricsFor(system, human);
}

function confidenceCalibrationFor(group: ComparisonRecord[]): ConfidenceCalibration | null {
  const withConfidence = group.filter((r) => typeof r.systemConfidence === "number");
  if (withConfidence.length === 0) return null;

  const bands: ConfidenceBand[] = [
    { band: "low", n: 0, meanConfidence: null, observedAccuracy: null },
    { band: "moderate", n: 0, meanConfidence: null, observedAccuracy: null },
    { band: "high", n: 0, meanConfidence: null, observedAccuracy: null },
  ];
  const bandOf = (c: number): 0 | 1 | 2 => (c < 0.45 ? 0 : c < 0.65 ? 1 : 2);
  const sums = bands.map(() => ({ conf: 0, accurate: 0 }));

  for (const r of withConfidence) {
    const index = bandOf(r.systemConfidence!);
    const band = bands[index]!;
    const sum = sums[index]!;
    band.n += 1;
    sum.conf += r.systemConfidence!;
    if (r.absoluteError <= CONFIDENCE_ACCURACY_TOLERANCE) sum.accurate += 1;
  }

  let eceSum = 0;
  bands.forEach((band, i) => {
    const sum = sums[i]!;
    if (band.n > 0) {
      band.meanConfidence = Number((sum.conf / band.n).toFixed(3));
      band.observedAccuracy = Number((sum.accurate / band.n).toFixed(3));
      eceSum += band.n * Math.abs(band.meanConfidence - band.observedAccuracy);
    }
  });

  const rho =
    withConfidence.length >= 3
      ? spearmanCorrelation(withConfidence.map((r) => r.systemConfidence!), withConfidence.map((r) => r.absoluteError))
      : null;

  return {
    bands,
    expectedCalibrationError: Number((eceSum / withConfidence.length).toFixed(3)),
    confidenceErrorCorrelation: rho === null ? null : Number(rho.toFixed(3)),
  };
}

/**
 * Compare system scores against corpus consensus.
 *
 * @param corpus       The human-rated corpus (consensus already derived).
 * @param systemScores Map from itemId → the evaluator's scores for that transcript.
 * @param opts         `skipSpanMatch` — set when the corpus carries no real
 *                     turn-level spans on the human side (e.g. the evidence
 *                     workspace stores prose observations), so a one-sided
 *                     span comparison would manufacture a number out of
 *                     missing data. `behaviours` — the taxonomy to report on;
 *                     defaults to the corpus rubric, and callers whose labels
 *                     use other keys (the workspace bridge) pass their own so
 *                     every labelled behaviour gets a row.
 */
export function validateAgainstHuman(
  corpus: CorpusBenchmark,
  systemScores: SystemScoresByItem,
  opts: { skipSpanMatch?: boolean; behaviours?: readonly string[] } = {},
): ValidationReport {
  // For human scores we need to collect per-item per-behaviour human score from consensus
  // For system, we map internal keys to corpus behaviours via CORPUS_BEHAVIOUR_MAP reverse.

  const records: ComparisonRecord[] = [];

  for (const item of corpus.items) {
    if (item.withdrawnAt) continue;
    const sys = systemScores.get(item.id);
    if (!sys) continue;

    for (const consensus of corpus.consensus.filter(
      (c) => c.itemId === item.id && !c.awaitingAdjudication,
    )) {
      // Find system score(s) that correspond to this corpus behaviour
      const internalKeys = CORPUS_BEHAVIOUR_MAP[consensus.behaviour] ?? [];
      // Take the best-matching internal key that exists in system scores
      let matched: SystemBehaviourScore | undefined;
      for (const key of internalKeys) {
        const candidate = sys.find((s) => s.key === key);
        if (candidate) {
          matched = candidate;
          break;
        }
      }
      // Fallback: try direct string match if corpus behaviour name coincides with BehaviourKey
      if (!matched) {
        const direct = sys.find((s) => s.key === (consensus.behaviour as unknown as BehaviourKey));
        if (direct) matched = direct;
      }
      if (!matched) continue;

      const error = Math.abs(matched.score - consensus.consensusScore);
      records.push({
        itemId: item.id,
        behaviour: consensus.behaviour,
        internalKey: matched.key,
        systemScore: matched.score,
        systemEvidence: matched.evidence,
        humanScore: consensus.consensusScore,
        humanDecision: consensus.consensusDecision,
        humanEvidence: consensus.evidence.map((e) => e.quote),
        absoluteError: error,
        classification: classificationFor(matched.score, consensus.consensusScore, consensus.consensusDecision),
        consensusMethod: consensus.method,
        rubricVersion: consensus.rubricVersion,
        systemSpans: matched.spans ?? [],
        humanSpans: consensus.evidence,
        ...(typeof matched.confidence === "number" ? { systemConfidence: matched.confidence } : {}),
      });
    }
  }

  if (records.length === 0) {
    const taxonomy = opts.behaviours ?? CORPUS_BEHAVIOURS;
    return {
      compared: 0,
      meanAbsoluteError: null,
      overallPearsonR: null,
      overallSpearmanR: null,
      // Every behaviour still appears — as an honest gap, not a passing grade.
      perBehaviour: taxonomy.map((behaviour) => emptyBehaviourRow(behaviour)),
      note: "No items with both human consensus and system score — validation not possible. No ratings have been fabricated to fill the gap.",
    };
  }

  const meanAbs = records.reduce((sum, r) => sum + r.absoluteError, 0) / records.length;
  const sysArr = records.map((r) => r.systemScore);
  const humArr = records.map((r) => r.humanScore);
  const overallPearson = sysArr.length >= 2 ? pearsonCorrelation(sysArr, humArr) : null;
  const overallSpearman = sysArr.length >= 2 ? spearmanCorrelation(sysArr, humArr) : null;

  // Per-behaviour breakdown. The taxonomy is caller-declared: corpus rubric
  // slugs by default, or the caller's own keys (the workspace bridge passes
  // its internal keys through), so records are never dropped for using a
  // different name.
  const taxonomy = opts.behaviours ?? CORPUS_BEHAVIOURS;
  const byBehaviour = new Map<string, ComparisonRecord[]>();
  for (const r of records) {
    const list = byBehaviour.get(r.behaviour) ?? [];
    list.push(r);
    byBehaviour.set(r.behaviour, list);
  }

  const perBehaviour: BehaviourValidation[] = taxonomy.map((behaviour) => {
    const group = byBehaviour.get(behaviour);
    if (!group || group.length === 0) return emptyBehaviourRow(behaviour);

    const mae = group.reduce((sum, r) => sum + r.absoluteError, 0) / group.length;
    const a = group.map((r) => r.systemScore);
    const b = group.map((r) => r.humanScore);
    const pr = group.length >= 2 ? pearsonCorrelation(a, b) : null;
    const sr = group.length >= 2 ? spearmanCorrelation(a, b) : null;
    const aligned = group.filter((r) => r.classification === "aligned").length;
    const exactRate = group.length ? aligned / group.length : null;
    const falsePos = group.filter((r) => r.classification === "false-positive").length;
    const falseNeg = group.filter((r) => r.classification === "false-negative").length;
    const uncertain = group.filter((r) => r.classification === "uncertain").length;
    const worstExamples = [...group].sort((x, y) => y.absoluteError - x.absoluteError).slice(0, 3);
    const calibration = scoreCalibration(group);
    const spanMatch = opts.skipSpanMatch ? null : pooledSpanMatch(group);
    const confidenceCalibration = confidenceCalibrationFor(group);

    const enough = group.length >= MIN_VERDICT_COMPARISONS;
    const quality =
      mae <= 0.12 && pr !== null && pr >= 0.6
        ? "good agreement — behaviour is reliably measured"
        : mae <= 0.2 && pr !== null && pr >= 0.4
          ? "moderate agreement — borderline cases will disagree"
          : "poor agreement — do not rely on this behaviour score";
    // Keep the observed quality even on a small sample — "poor agreement" is
    // useful information — but never let a small sample assert reliability.
    let verdict = enough ? quality : `insufficient comparisons (${group.length}) — ${quality}`;
    if (spanMatch?.f1 !== null && spanMatch?.f1 !== undefined) {
      verdict += ` Evidence-span F1 ${spanMatch.f1.toFixed(2)} — ${spanMatch.f1 >= 0.6 ? "the same turns are being cited" : "system and humans cite different evidence"}.`;
    }
    if (confidenceCalibration !== null && confidenceCalibration.expectedCalibrationError !== null) {
      verdict +=
        confidenceCalibration.expectedCalibrationError <= 0.15
          ? " Stated confidence tracks correctness."
          : " Stated confidence does not track correctness.";
    }

    return {
      behaviour,
      internalKeys: CORPUS_BEHAVIOUR_MAP[behaviour as CorpusBehaviour] ?? [],
      compared: group.length,
      meanAbsoluteError: Number(mae.toFixed(3)),
      pearsonR: pr === null ? null : Number(pr.toFixed(3)),
      spearmanR: sr === null ? null : Number(sr.toFixed(3)),
      exactAgreementRate: exactRate === null ? null : Number(exactRate.toFixed(3)),
      calibration,
      falsePositives: falsePos,
      falseNegatives: falseNeg,
      uncertain,
      spanMatch,
      confidenceCalibration,
      worstExamples,
      verdict,
    };
  });

  // Sort worst behaviours first — do not hide poor validity. Unrated rows sink below rated ones.
  perBehaviour.sort((a, b) => {
    const rankOf = (row: BehaviourValidation) => (row.compared === 0 ? -1 : row.meanAbsoluteError ?? 0);
    return rankOf(b) - rankOf(a);
  });

  const note =
    records.length < 20
      ? `Only ${records.length} comparisons — sample too small for strong validation claims.`
      : `Validated on ${records.length} behaviour comparisons. Per-behaviour breakdown below; do not rely on the overall MAE alone.`;

  return {
    compared: records.length,
    meanAbsoluteError: Number(meanAbs.toFixed(3)),
    overallPearsonR: overallPearson === null ? null : Number(overallPearson.toFixed(3)),
    overallSpearmanR: overallSpearman === null ? null : Number(overallSpearman.toFixed(3)),
    perBehaviour,
    note,
  };
}

function emptyBehaviourRow(behaviour: string): BehaviourValidation {
  return {
    behaviour,
    internalKeys: CORPUS_BEHAVIOUR_MAP[behaviour as CorpusBehaviour] ?? [],
    compared: 0,
    meanAbsoluteError: null,
    pearsonR: null,
    spearmanR: null,
    exactAgreementRate: null,
    calibration: null,
    falsePositives: 0,
    falseNegatives: 0,
    uncertain: 0,
    spanMatch: null,
    confidenceCalibration: null,
    worstExamples: [],
    verdict: "no comparisons yet — a gap to fill, not a result",
  };
}
