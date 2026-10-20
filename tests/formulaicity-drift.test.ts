import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { overFormulaicTrend } from "@/domain/transfer";
import type { Id, Simulation, SimulationScenario, SimulationTurn } from "@/domain/types";

// ---------------------------------------------------------------------------
// The last unwired guard in transfer.ts, now surfaced.
//
// `overFormulaicTrend` detects the failure mode this product is most exposed to
// and least protected against: rehearsing a small set of coached phrases until
// they come out fluently. That produces a good score here and changes nothing
// about a conversation in the real world.
//
// The guard has been unit-tested since before this commit. What was never
// asserted is the boundary between the guard's verdict and what the user sees,
// because the component that renders it did not exist. These tests pin that
// boundary: a heuristic must render only when it has something to say, and what
// it says must never read as a judgement of the person.
// ---------------------------------------------------------------------------

const SCENARIO: SimulationScenario = {
  id: "sc.a",
  title: "Office chat",
  context: "A colleague.",
  skillIds: ["conv.follow-up"],
  objective: "Keep it going.",
  difficulty: 3,
  characters: [],
  branches: [],
  evaluationCriteria: ["followUpQuality"],
};

function sim(id: Id, at: string, userTexts: string[]): Simulation {
  const turns: SimulationTurn[] = [];
  let index = 0;
  for (const text of userTexts) {
    turns.push({
      id: `t-${id}-${index}`,
      simulationId: id,
      index,
      speaker: index % 2 === 0 ? "user" : "character",
      characterId: index % 2 === 0 ? undefined : "c1",
      text,
      createdAt: at,
    });
    index += 1;
  }
  return {
    id,
    userId: "u",
    scenarioId: "sc.a",
    scenario: SCENARIO,
    mode: "text",
    startedAt: at,
    deliveredDifficulty: 3,
    assistLevel: "none",
    turns,
  };
}

const TEMPLATED = [
  "That sounds great, how did it start?",
  "That sounds like a lot. What happened next?",
  "That sounds tricky. How did you handle it?",
  "That sounds worth trying. Would you do it again?",
  "That sounds fair. What would you change?",
  "That sounds settled then. Thanks for explaining.",
];

const VARIED = [
  "How did the whole thing kick off in the first place?",
  "Sixteen hours on a bus is grim — I flew once at 4am and swore off red-eyes forever.",
  "So the plan fell apart halfway? What did you actually do then?",
  "Honestly I would have panicked. You seem calmer about chaos than me.",
  "Next time, take the train and leave the spreadsheet at home.",
  "Deal — but you are planning the next one.",
];

/** The history that should make the card appear: varied, then templated. */
const driftingHistory = [
  sim("v1", "2026-07-01T09:00:00.000Z", VARIED),
  sim("v2", "2026-07-02T09:00:00.000Z", VARIED),
  sim("f1", "2026-07-03T09:00:00.000Z", TEMPLATED),
  sim("f2", "2026-07-04T09:00:00.000Z", TEMPLATED),
];

describe("formulaicity drift reaches the user only when it has something to say", () => {
  it("stays silent for a short history, where any verdict would be noise", () => {
    // The component renders nothing at `direction === "unknown"`. Without this
    // gate every new user would see a card about a pattern measured from three
    // replies.
    const trend = overFormulaicTrend([sim("v1", "2026-07-01T09:00:00.000Z", VARIED)]);
    expect(trend.direction).toBe("unknown");
  });

  it("stays silent when replies show no drift, even across many conversations", () => {
    // `stable` is the common case and must not produce a card — otherwise the
    // screen teaches people to ignore it.
    const trend = overFormulaicTrend([
      sim("v1", "2026-07-01T09:00:00.000Z", VARIED),
      sim("v2", "2026-07-02T09:00:00.000Z", VARIED),
      sim("v3", "2026-07-03T09:00:00.000Z", VARIED),
      sim("v4", "2026-07-04T09:00:00.000Z", VARIED),
    ]);
    expect(trend.direction).toBe("stable");
    expect(trend.flagged).toBe(false);
  });

  it("speaks up when replies have genuinely become templated", () => {
    const trend = overFormulaicTrend(driftingHistory);
    expect(trend.flagged).toBe(true);
    // The copy must describe the transcripts and offer a next step. A number
    // on its own is exactly what this product refuses to ship elsewhere.
    expect(trend.note).toMatch(/templated/);
    expect(trend.note).toMatch(/varying how you open and respond/);
  });
});

describe("the formulaicity copy is a prompt, not a verdict", () => {
  // Normalised because the checkout is CRLF on Windows; asserting on the
  // whitespace-sensitive exact string would make this pass or fail on the
  // platform rather than on the copy.
  const source = readFileSync(
    join(process.cwd(), "src", "app", "progress", "page.tsx"),
    "utf8",
  ).replace(/\r\n/g, "\n");

  it("labels the number as the heuristic it is", () => {
    // A score derived from opener repetition and stock-phrase density must
    // never be presented as a judgement of the person. Asserted as the two
    // fragments either side of the JSX line break, so a copy edit that keeps
    // the meaning still passes.
    expect(source).toContain("Transcript heuristic");
    expect(source).toContain("It describes the");
    expect(source).toContain("transcripts, not you");
    expect(source).toContain("rather than a score");
  });

  it("is wired to the guard rather than to a literal", () => {
    expect(source).toContain("overFormulaicTrend(simulations)");
  });
});
