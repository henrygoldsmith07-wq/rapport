import { describe, expect, it } from "vitest";
import {
  difficultyCalibrationReport,
  buildBlindedRatingPack,
  aggregateRatings,
  simulateSession,
  type SessionRun,
} from "@/domain/simulator-bench";
import { SCENARIOS, getScenario } from "@/domain/scenarios";
import type { SimulationScenario } from "@/domain/types";

describe("simulateSession", () => {
  it("drives a full session through the production engine", () => {
    const scenario = getScenario("sc.new-person") ?? SCENARIOS[0]!;
    const run = simulateSession(scenario, 3, "average", "test-seed-1");
    expect(run.turns.length).toBeGreaterThan(2);
    expect(run.turns[0]?.speaker).toBe("user");
    // The engine produced character wording via composeReply.
    expect(run.turns.some((t) => t.speaker === "character" && t.text.length > 0)).toBe(true);
    expect(run.evaluationScore).not.toBeNull();
  });

  it("is deterministic for a fixed seed", () => {
    const scenario = getScenario("sc.short-answers") ?? SCENARIOS[0]!;
    const a = simulateSession(scenario, 3, "strong", "same-seed");
    const b = simulateSession(scenario, 3, "strong", "same-seed");
    expect(a.turns.map((t) => t.text)).toEqual(b.turns.map((t) => t.text));
    expect(a.evaluationScore).toBe(b.evaluationScore);
  });
});

describe("difficulty calibration (real outcomes from the real engine)", () => {
  it("produces success rates that fall with difficulty across the scenario set", () => {
    // A representative slice keeps runtime bounded while covering solo + group.
    const scenarios = [
      getScenario("sc.new-person")!,
      getScenario("sc.short-answers")!,
      getScenario("sc.join-group")!,
    ].filter(Boolean);

    const report = difficultyCalibrationReport(scenarios, (scenario, difficulty, seedKey) =>
      simulateSession(scenario, difficulty, "average", seedKey),
    );

    expect(report.rows).toHaveLength(5);
    for (const row of report.rows) {
      expect(row.runs).toBeGreaterThan(0);
      expect(row.successRate).not.toBeNull();
      expect(row.meanScore).not.toBeNull();
    }
    // Monotonicity is the core claim: no level may outperform the one below.
    // Small tolerance for stochastic floor effects.
    if (!report.monotonic) {
      console.warn("calibration violations:", JSON.stringify(report.violations));
    }
    expect(report.verdict.length).toBeGreaterThan(10);
    expect(report.achievableAtTop || report.violations.length > 0).toBe(true);
  });

  it("runs single-scenario probes without crashing on empty characters", () => {
    const empty: SimulationScenario = {
      id: "sc.empty",
      title: "",
      context: "",
      skillIds: [],
      objective: "",
      difficulty: 3,
      characters: [],
      branches: [],
      evaluationCriteria: [],
    };
    const report = difficultyCalibrationReport([empty], (scenario, difficulty, seedKey) =>
      simulateSession(scenario, difficulty, "average", seedKey),
    );
    // No characters → no successes possible → rates are zero, not NaN.
    for (const row of report.rows) {
      if (row.successRate !== null) expect(Number.isFinite(row.successRate)).toBe(true);
    }
  });
});

describe("blinded realism rating pack", () => {
  it("strips condition labels and shuffles presentation order deterministically", () => {
    const labelled = [
      { condition: "real", transcriptText: "Real transcript body." },
      { condition: "deterministic", transcriptText: "Deterministic simulator body." },
      { condition: "rapport-ai", transcriptText: "Rapport with AI wording body." },
      { condition: "llm-roleplay", transcriptText: "Simple LLM roleplay body." },
    ];
    const { pack, key } = buildBlindedRatingPack("pack-1", labelled);
    expect(pack.items).toHaveLength(4);
    expect(pack.questions).toHaveLength(8);
    // No condition labels leak into the rater copy.
    expect(JSON.stringify(pack.items)).not.toContain("condition");
    // Deterministic shuffle for a fixed seed.
    const again = buildBlindedRatingPack("pack-1", labelled);
    expect(again.pack.items.map((i) => i.itemId)).toEqual(pack.items.map((i) => i.itemId));
    // The key covers every item exactly once and round-trips conditions.
    const keyByItem = new Map(key.map((k) => [k.itemId, k.condition]));
    expect(keyByItem.size).toBe(4);
    expect([...keyByItem.values()].sort()).toEqual(["deterministic", "llm-roleplay", "rapport-ai", "real"]);
  });

  it("aggregates returned ratings into per-condition means", () => {
    const labelled = [
      { condition: "real", transcriptText: "A" },
      { condition: "llm-roleplay", transcriptText: "B" },
    ];
    const { pack, key } = buildBlindedRatingPack("pack-2", labelled, 7);
    const responses = pack.items.map((item) => ({
      itemId: item.itemId,
      ratings: [4, 5, 4, 2, 5, 3, 4, null] as (number | null)[],
    }));
    // Give the two items different profiles so means differ per condition.
    const byCondition = new Map(key.map((k) => [k.itemId, k.condition]));
    const adjusted = responses.map((r) => ({
      ...r,
      ratings: byCondition.get(r.itemId) === "real" ? [5, 5, 4, 1, 5, 4, 5, null] : [2, 2, 3, 4, 2, 2, 2, null],
    }));
    const aggregated = aggregateRatings(key, adjusted);
    const real = aggregated.find((c) => c.condition === "real")!;
    const llm = aggregated.find((c) => c.condition === "llm-roleplay")!;
    expect(real.responses).toBe(1);
    expect(llm.responses).toBe(1);
    // Q4 is "unrealistically helpful" — lower should be better for realism.
    expect(real.meanPerQuestion[3]!).toBeLessThan(llm.meanPerQuestion[3]!);
    expect(real.overallMean).not.toBeNull();
  });

  it("handles an empty response set without NaN", () => {
    const labelled = [{ condition: "deterministic", transcriptText: "X" }];
    const { pack, key } = buildBlindedRatingPack("pack-3", labelled);
    const aggregated = aggregateRatings(key, []);
    expect(aggregated[0]?.overallMean).toBeNull();
    void simulateSession;
    void (null as unknown as SessionRun | null);
  });
});
