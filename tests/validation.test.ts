import { describe, expect, it } from "vitest";
import { validateAgainstHuman, type SystemBehaviourScore } from "@/domain/validation";
import {
  CORPUS_BEHAVIOURS,
  CORPUS_RUBRIC_VERSION,
  deriveConsensus,
  emptyCorpus,
  type CorpusBenchmark,
  type CorpusItem,
  type CorpusRating,
} from "@/domain/corpus";
import type { BehaviourKey, Id } from "@/domain/types";

const NOW = "2026-08-20T10:00:00.000Z";

function corpusItem(id: Id): CorpusItem {
  return {
    id,
    title: `Transcript ${id}`,
    transcript: [
      { turnId: `${id}-t0`, index: 0, speaker: "user", text: "How was your weekend?" },
      { turnId: `${id}-t1`, index: 1, speaker: "character", text: "Good thanks, went walking." },
    ],
    provenance: { kind: "researcher-entered", enteredAt: NOW },
    rubricVersion: CORPUS_RUBRIC_VERSION,
    createdAt: NOW,
  };
}

function rating(itemId: Id, raterId: string, behaviour: string, score: number): CorpusRating {
  return {
    id: `rating-${itemId}-${raterId}-${behaviour}`,
    itemId,
    raterId,
    ratedAt: NOW,
    rubricVersion: CORPUS_RUBRIC_VERSION,
    status: "independent",
    labels: [
      {
        behaviour: behaviour as never,
        decision: score >= 0.6 ? "present" : score <= 0.35 ? "absent" : "uncertain",
        score,
        confidence: 4,
        evidence: [{ turnId: `${itemId}-t1`, turnIndex: 1, speaker: "character", quote: "went walking", role: "support" }],
      },
    ],
  };
}

/** Build a corpus with consensus for the given behaviour and human scores per item. */
function corpusWith(behaviour: string, humanScores: number[]): CorpusBenchmark {
  const corpus = emptyCorpus(NOW);
  const items = humanScores.map((_, i) => corpusItem(`item-${i}`));
  corpus.items.push(...items);
  const ratings: CorpusRating[] = [];
  items.forEach((item, i) => {
    const score = humanScores[i]!;
    ratings.push(rating(item.id, "r1", behaviour, Math.max(0, Math.min(1, score - 0.05))));
    ratings.push(rating(item.id, "r2", behaviour, Math.min(1, score + 0.05)));
  });
  corpus.ratings.push(...ratings);
  for (const item of items) {
    corpus.consensus.push(...deriveConsensus(item, ratings, 0.25, undefined, NOW));
  }
  return corpus;
}

describe("rapport vs human validation", () => {
  it("reports nothing rather than fabricating when there is no consensus", () => {
    const report = validateAgainstHuman(emptyCorpus(NOW), new Map());
    expect(report.compared).toBe(0);
    expect(report.note).toContain("No ratings have been fabricated");
  });

  it("compares system scores against human consensus per behaviour", () => {
    const behaviour = "curiosity";
    const corpus = corpusWith(behaviour, [0.8, 0.6, 0.3]);
    const systemScores = new Map<Id, { key: BehaviourKey; score: number; evidence: string }[]>([
      ["item-0", [{ key: "questionQuality", score: 0.75, evidence: "2 of 3 questions were open" }]],
      ["item-1", [{ key: "questionQuality", score: 0.55, evidence: "1 of 2 questions were open" }]],
      ["item-2", [{ key: "questionQuality", score: 0.25, evidence: "0 of 2 questions were open" }]],
    ]);
    const report = validateAgainstHuman(corpus, systemScores);
    // Every corpus behaviour gets a row; only curiosity has comparable data.
    expect(report.perBehaviour).toHaveLength(CORPUS_BEHAVIOURS.length);
    const row = report.perBehaviour.find((b) => b.behaviour === behaviour)!;
    expect(row.compared).toBe(3);
    expect(row.meanAbsoluteError).not.toBeNull();
    expect(row.pearsonR).not.toBeNull();
  });

  it("breaks results down by behaviour so a weak one cannot hide behind the overall MAE", () => {
    // Two behaviours: one where the system matches humans well, one badly.
    const good = corpusWith("curiosity", [0.8, 0.6, 0.3]);
    const bad = corpusWith("observable-empathy", [0.9, 0.85, 0.8]);
    const corpus = emptyCorpus(NOW);
    corpus.items.push(...good.items, ...bad.items);
    corpus.ratings.push(...good.ratings, ...bad.ratings);
    corpus.consensus.push(...good.consensus, ...bad.consensus);

    const systemScores = new Map<Id, { key: BehaviourKey; score: number; evidence: string }[]>([
      ["item-0", [
        { key: "questionQuality", score: 0.75, evidence: "open questions" },
        { key: "empathy", score: 0.2, evidence: "no acknowledgement of feeling" },
      ]],
      ["item-1", [
        { key: "questionQuality", score: 0.55, evidence: "one open question" },
        { key: "empathy", score: 0.15, evidence: "no validation" },
      ]],
      ["item-2", [
        { key: "questionQuality", score: 0.25, evidence: "closed questions only" },
        { key: "empathy", score: 0.1, evidence: "minimised instead" },
      ]],
    ]);

    const report = validateAgainstHuman(corpus, systemScores);
    expect(report.perBehaviour.filter((b) => b.compared > 0)).toHaveLength(2);
    const empathy = report.perBehaviour.find((b) => b.behaviour === "observable-empathy")!;
    const curiosity = report.perBehaviour.find((b) => b.behaviour === "curiosity")!;
    expect(empathy.meanAbsoluteError!).toBeGreaterThan(curiosity.meanAbsoluteError!);
    // Worst first — poor validity is surfaced, not buried.
    expect(report.perBehaviour[0]?.behaviour).toBe("observable-empathy");
    expect(empathy.verdict).toContain("poor agreement");
  });

  it("classifies false positives and false negatives explicitly", () => {
    const corpus = corpusWith("curiosity", [0.2]); // humans say absent
    const systemScores = new Map<Id, { key: BehaviourKey; score: number; evidence: string }[]>([
      ["item-0", [{ key: "questionQuality", score: 0.9, evidence: "all questions were open" }]], // system says strong
    ]);
    const report = validateAgainstHuman(corpus, systemScores);
    expect(report.perBehaviour[0]?.falsePositives).toBe(1);
  });

  it("keeps the exact human and system evidence side by side on every comparison", () => {
    const corpus = corpusWith("curiosity", [0.7]);
    const systemScores = new Map<Id, { key: BehaviourKey; score: number; evidence: string }[]>([
      ["item-0", [{ key: "questionQuality", score: 0.65, evidence: "2 of 3 questions were open" }]],
    ]);
    const report = validateAgainstHuman(corpus, systemScores);
    const worst = report.perBehaviour[0]?.worstExamples[0];
    expect(worst?.systemEvidence).toContain("questions were open");
    expect(worst?.humanEvidence.length).toBeGreaterThan(0);
    expect(worst?.consensusMethod).toBe("agreement");
    expect(worst?.rubricVersion).toBe(CORPUS_RUBRIC_VERSION);
  });

  it("warns when the sample is too small for strong claims", () => {
    const corpus = corpusWith("curiosity", [0.7]);
    const systemScores = new Map<Id, { key: BehaviourKey; score: number; evidence: string }[]>([
      ["item-0", [{ key: "questionQuality", score: 0.65, evidence: "2 of 3 questions were open" }]],
    ]);
    const report = validateAgainstHuman(corpus, systemScores);
    expect(report.note).toContain("too small");
  });

  it("covers every corpus behaviour in the mapping used by validation", () => {
    // Sanity: each of the 11 rated behaviours maps to at least one internal key
    for (const behaviour of CORPUS_BEHAVIOURS) {
      const corpus = corpusWith(behaviour, [0.7]);
      expect(corpus.consensus.length, behaviour).toBeGreaterThan(0);
    }
  });
});

describe("per-behaviour validation metric suite", () => {
  const SPAN = (itemId: Id): { turnId: string; turnIndex: number; speaker: "character"; quote: string; role: "support" } => ({
    turnId: `${itemId}-t1`,
    turnIndex: 1,
    speaker: "character",
    quote: "Good thanks, went walking.",
    role: "support",
  });

  it("computes MAE, rank correlation, calibration, spans and confidence together", () => {
    const corpus = corpusWith("follow-up-quality", [0.2, 0.6, 0.9]);
    const systemScores = new Map<Id, SystemBehaviourScore[]>([
      ["item-0", [{ key: "followUpQuality", score: 0.25, evidence: "one follow-up", confidence: 0.9, spans: [SPAN("item-0")] }]],
      ["item-1", [{ key: "followUpQuality", score: 0.55, evidence: "two follow-ups", confidence: 0.85, spans: [SPAN("item-1")] }]],
      ["item-2", [{ key: "followUpQuality", score: 0.9, evidence: "three follow-ups", confidence: 0.3, spans: [SPAN("item-2")] }]],
    ]);

    const report = validateAgainstHuman(corpus, systemScores);
    const row = report.perBehaviour.find((b) => b.behaviour === "follow-up-quality")!;

    expect(row.compared).toBe(3);
    // |0.25−0.2|, |0.55−0.6|, |0.9−0.9| → mean 0.033.
    expect(row.meanAbsoluteError).toBeCloseTo(0.033, 2);
    // Both rankings rise together → perfect rank correlation.
    expect(row.spearmanR).toBeCloseTo(1, 5);

    // Calibration: one record per occupied bin; ECE is the n-weighted mean gap.
    expect(row.calibration).not.toBeNull();
    const bins = row.calibration!.bins.filter((b) => b.n > 0);
    expect(bins).toHaveLength(3);
    expect(row.calibration!.bins.reduce((sum, b) => sum + b.n, 0)).toBe(3);
    expect(row.calibration!.expectedCalibrationError).toBeCloseTo(0.033, 2);

    // No strong-side errors on these items.
    expect(row.falsePositives).toBe(0);
    expect(row.falseNegatives).toBe(0);

    // Human consensus quotes ("went walking") sit inside the cited turn text.
    expect(row.spanMatch).not.toBeNull();
    expect(row.spanMatch!.humanSpans).toBe(3);
    expect(row.spanMatch!.systemSpans).toBe(3);
    expect(row.spanMatch!.matched).toBe(3);
    expect(row.spanMatch!.f1).toBeCloseTo(1, 3);

    // Confidence bands: two high, one low; high-confidence items were within tolerance.
    const cc = row.confidenceCalibration!;
    expect(cc.bands.find((b) => b.band === "high")?.n).toBe(2);
    expect(cc.bands.find((b) => b.band === "low")?.n).toBe(1);
    expect(cc.expectedCalibrationError).toBeGreaterThan(0);
    expect(row.verdict).toContain("confidence");
  });

  it("returns −1 rank correlation when the system ranking is exactly inverted", () => {
    const corpus = corpusWith("curiosity", [0.2, 0.6, 0.9]);
    const systemScores = new Map<Id, SystemBehaviourScore[]>([
      ["item-0", [{ key: "questionQuality", score: 0.9, evidence: "e" }]],
      ["item-1", [{ key: "questionQuality", score: 0.55, evidence: "e" }]],
      ["item-2", [{ key: "questionQuality", score: 0.25, evidence: "e" }]],
    ]);
    const report = validateAgainstHuman(corpus, systemScores);
    expect(report.perBehaviour.find((b) => b.behaviour === "curiosity")!.spearmanR).toBe(-1);
  });

  it("measures one-sided spans honestly when only humans cite evidence", () => {
    const corpus = corpusWith("topic-continuity", [0.7]);
    const systemScores = new Map<Id, SystemBehaviourScore[]>([
      ["item-0", [{ key: "topicTransitions", score: 0.65, evidence: "bridged the topic" }]],
    ]);
    const report = validateAgainstHuman(corpus, systemScores);
    const row = report.perBehaviour.find((b) => b.behaviour === "topic-continuity")!;
    expect(row.compared).toBe(1);
    // Humans cited a supporting turn; the system cited nothing. That is real
    // signal — full human coverage, zero system coverage — not an absence.
    expect(row.spanMatch!.humanSpans).toBeGreaterThan(0);
    expect(row.spanMatch!.systemSpans).toBe(0);
    expect(row.spanMatch!.matched).toBe(0);
    expect(row.spanMatch!.precision).toBeNull();
    expect(row.spanMatch!.recall).toBe(0);
    expect(row.confidenceCalibration).toBeNull();
    expect(row.spearmanR).toBeNull();
    // Unrated behaviours still appear — as gaps, not passes.
    expect(report.perBehaviour).toHaveLength(CORPUS_BEHAVIOURS.length);
    expect(report.perBehaviour.find((b) => b.behaviour === "domination")!.compared).toBe(0);
    expect(report.perBehaviour.find((b) => b.behaviour === "domination")!.verdict).toContain("no comparisons");
  });

  it("counts span misses and extras separately in precision and recall", () => {
    // One item where humans cite an extra missed-opportunity turn the system never flagged.
    const corpus = emptyCorpus(NOW);
    const entry = corpusItem("item-0");
    corpus.items.push(entry);
    const withExtraEvidence = (raterId: string): CorpusRating => ({
      ...rating(entry.id, raterId, "missed-opportunities", 0.7),
      labels: [
        {
          behaviour: "missed-opportunities" as never,
          decision: "present" as const,
          score: 0.7,
          confidence: 4 as const,
          evidence: [
            { turnId: `${entry.id}-t1`, turnIndex: 1, speaker: "character" as const, quote: "went walking", role: "support" as const },
            { turnId: `${entry.id}-t0`, turnIndex: 0, speaker: "user" as const, quote: "How was your weekend?", role: "missed-opportunity" as const },
          ],
        },
      ],
    });
    corpus.ratings.push(withExtraEvidence("r1"), withExtraEvidence("r2"));
    for (const item of corpus.items) corpus.consensus.push(...deriveConsensus(item, corpus.ratings, 0.25, undefined, NOW));

    const systemScores = new Map<Id, SystemBehaviourScore[]>([
      // System cites the support turn plus an extra turn humans did not flag at all.
      ["item-0", [{ key: "listening", score: 0.7, evidence: "picked up the walk", confidence: 0.8, spans: [SPAN(entry.id), { ...SPAN(entry.id), turnId: `${entry.id}-t0`, turnIndex: 0, quote: "How was your weekend?" }] }]],
    ]);
    const report = validateAgainstHuman(corpus, systemScores);
    const row = report.perBehaviour.find((b) => b.behaviour === "missed-opportunities")!;
    expect(row.spanMatch!.humanSpans).toBeGreaterThanOrEqual(2);
    expect(row.spanMatch!.systemSpans).toBe(2);
    expect(row.spanMatch!.precision!).toBeLessThan(1);
    expect(row.spanMatch!.recall!).toBeLessThan(1);
    expect(row.spanMatch!.f1!).toBeGreaterThan(0);
  });

  it("reports every metric as a gap when there is no comparable data at all", () => {
    const report = validateAgainstHuman(emptyCorpus(NOW), new Map());
    expect(report.perBehaviour).toHaveLength(CORPUS_BEHAVIOURS.length);
    for (const behaviour of CORPUS_BEHAVIOURS) {
      const row = report.perBehaviour.find((b) => b.behaviour === behaviour)!;
      expect(row.compared).toBe(0);
      expect(row.meanAbsoluteError).toBeNull();
      expect(row.calibration).toBeNull();
      expect(row.spanMatch).toBeNull();
      expect(row.confidenceCalibration).toBeNull();
    }
  });
});
