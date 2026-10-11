import { describe, expect, it } from "vitest";
import {
  evaluateSimulation,
  extractFeatures,
  performanceFrom,
  replayFor,
  scoreTranscript,
  selectImprovement,
} from "@/domain/evaluation";
import type { BehaviourKey, Simulation, SimulationScenario, SimulationTurn } from "@/domain/types";

const scenario: SimulationScenario = {
  id: "sc.test",
  title: "Test",
  context: "A test conversation.",
  skillIds: ["conv.follow-up"],
  objective: "Keep it going.",
  difficulty: 3,
  characters: [
    {
      id: "c1",
      name: "Sam",
      style: "quiet",
      role: "a colleague",
      background: ["I moved here last year."],
      interests: ["running"],
      openness: 0.2,
      reciprocity: 0.2,
    },
  ],
  branches: [],
  evaluationCriteria: [],
};

function build(lines: [speaker: "user" | "character", text: string][]): Simulation {
  const turns: SimulationTurn[] = lines.map(([speaker, text], index) => ({
    id: `t${index}`,
    simulationId: "sim",
    index,
    speaker,
    characterId: speaker === "character" ? "c1" : undefined,
    text,
    createdAt: new Date(Date.UTC(2026, 0, 1, 10, index)).toISOString(),
  }));
  return {
    id: "sim",
    userId: "u",
    scenarioId: scenario.id,
    scenario,
    mode: "text",
    startedAt: "2026-01-01T10:00:00.000Z",
    deliveredDifficulty: 3,
    assistLevel: "none",
    turns,
  };
}

const GOOD_FOLLOW_UP = build([
  ["user", "How's the week been treating you?"],
  ["character", "Busy. We moved office on Tuesday."],
  ["user", "What made them move the office?"],
  ["character", "Ran out of space, mostly. New place is near the river."],
  ["user", "So you've gone from cramped to somewhere with a view. Mine's the opposite — we lost our windows in the last move."],
  ["character", "That sounds grim."],
  ["user", "It is. Which part of the new place do you like most?"],
  ["character", "The light, honestly."],
]);

const TOPIC_HOPPING = build([
  ["user", "Hi."],
  ["character", "Busy. We moved office on Tuesday."],
  ["user", "I watched a documentary about deep sea creatures last night, it was incredible."],
  ["character", "Right."],
  ["user", "Do you think the trains will be running properly this weekend at all?"],
  ["character", "No idea."],
  ["user", "My brother is buying a house in Leeds which is completely unrelated but there we go."],
  ["character", "Mm."],
]);

const INTERVIEW = build([
  ["user", "What do you do here?"],
  ["character", "Reporting side, mostly."],
  ["user", "How long have you been doing that?"],
  ["character", "Two years."],
  ["user", "What did you do before?"],
  ["character", "Manchester."],
  ["user", "Which part of Manchester?"],
  ["character", "North."],
]);

describe("transcript features", () => {
  it("counts replies that pick up the previous turn", () => {
    const features = extractFeatures(GOOD_FOLLOW_UP);
    expect(features.referencingReplies).toBeGreaterThanOrEqual(2);
    expect(features.userTurns.length).toBe(4);
  });

  it("counts open questions separately from closed ones", () => {
    const features = extractFeatures(INTERVIEW);
    expect(features.openQuestions).toBeGreaterThan(0);
    expect(features.openQuestions + features.closedQuestions).toBe(4);
  });

  it("does not treat a substring as a question opener or filler", () => {
    const text = build([
      ["user", "Whatsoever happens, likely outcomes are manageable."],
      ["character", "That is one way to see it."],
      ["user", "Likely outcomes are manageable."],
    ]);
    const features = extractFeatures(text);
    expect(features.openQuestions).toBe(0);
    expect(features.fillers).toBe(0);
  });

  it("recognises plain acknowledgement as listening evidence", () => {
    const text = build([
      ["user", "How was the week?"],
      ["character", "It was stressful and I am exhausted."],
      ["user", "I hear you — that sounds like a hard week."],
      ["character", "It really was."],
      ["user", "What made it so tiring?"],
    ]);
    const features = extractFeatures(text);
    expect(features.acknowledgements).toBeGreaterThan(0);
  });

  it("notices a run of questions with nothing offered back", () => {
    const features = extractFeatures(INTERVIEW);
    expect(features.questionRuns).toBeGreaterThan(0);
    expect(features.disclosures).toBe(0);
  });

  it("notices unsignalled topic changes", () => {
    const features = extractFeatures(TOPIC_HOPPING);
    expect(features.unsignalledTransitions).toBeGreaterThan(0);
  });
});

describe("behaviour scoring", () => {
  const scoreOf = (simulation: Simulation, key: BehaviourKey) =>
    scoreTranscript(simulation).find((score) => score.key === key)?.score ?? 0;

  it("scores relevance higher for a conversation that stays with the other person", () => {
    expect(scoreOf(GOOD_FOLLOW_UP, "relevance")).toBeGreaterThan(scoreOf(TOPIC_HOPPING, "relevance"));
  });

  it("scores follow-up quality higher when questions build on a detail", () => {
    expect(scoreOf(GOOD_FOLLOW_UP, "followUpQuality")).toBeGreaterThan(scoreOf(TOPIC_HOPPING, "followUpQuality"));
  });

  it("penalises pure questioning on reciprocity", () => {
    expect(scoreOf(INTERVIEW, "reciprocity")).toBeLessThan(scoreOf(GOOD_FOLLOW_UP, "reciprocity"));
  });

  it("attaches countable evidence to every score", () => {
    for (const score of scoreTranscript(GOOD_FOLLOW_UP)) {
      expect(score.evidence.length, score.key).toBeGreaterThan(5);
      expect(score.score).toBeGreaterThanOrEqual(0);
      expect(score.score).toBeLessThanOrEqual(1);
    }
  });

  it("never invents evidence: every span quote is a verbatim transcript turn", () => {
    // Regression for the promise feedback.ts used to pin and then lost when that
    // orphaned duplicate was removed: the spans the evaluator attaches to scores
    // must quote real turns verbatim, so feedback never shows text the user did
    // not say. Checked directly on the live evaluateSimulation path rather than
    // on the deleted buildDeterministicFeedback wrapper.
    for (const simulation of [GOOD_FOLLOW_UP, TOPIC_HOPPING, INTERVIEW]) {
      const evaluation = evaluateSimulation(simulation, `eval.${simulation.id}`, "2026-01-01T11:00:00.000Z");
      const turns = new Set(simulation.turns.map((t) => t.text.trim()));
      for (const score of evaluation.scores) {
        for (const span of score.evidenceSpans ?? []) {
          expect(turns.has(span.quote.trim()), `${score.key}: span quote not a verbatim turn: ${span.quote}`).toBe(true);
        }
      }
    }
  });

  it("attaches exact transcript spans for replay", () => {
    const evaluation = evaluateSimulation(TOPIC_HOPPING, "eval.replay", "2026-01-01T11:00:00.000Z");
    const replay = replayFor(evaluation);
    expect(replay.length).toBeGreaterThan(0);
    expect(replay.some((item) => item.role === "missed-opportunity")).toBe(true);
    expect(replay.every((item) => item.quote.length > 0 && item.possibleStrategy.length > 20)).toBe(true);
    expect(replay.map((item) => item.quote)).toContain("I watched a documentary about deep sea creatures last night, it was incredible.");
  });

  it("marks scores unreliable when the transcript is too short", () => {
    const short = build([
      ["user", "Hello."],
      ["character", "Hi."],
    ]);
    const scores = scoreTranscript(short);
    expect(scores.filter((score) => score.reliable && score.key === "reciprocity")).toHaveLength(0);
  });

  it("excludes unreliable scores from the mastery signal", () => {
    const short = build([["user", "Hi."]]);
    const result = performanceFrom(scoreTranscript(short));
    // Either nothing usable, or only the small number of turn-independent scores.
    if (result) expect(result.reliability).toBeLessThan(1);
  });

  it("is deterministic — the same transcript scores identically twice", () => {
    expect(scoreTranscript(GOOD_FOLLOW_UP)).toEqual(scoreTranscript(GOOD_FOLLOW_UP));
  });
});

describe("feedback selection", () => {
  it("names exactly one improvement", () => {
    const evaluation = evaluateSimulation(TOPIC_HOPPING, "eval.1", "2026-01-01T11:00:00.000Z");
    expect(evaluation.highestImpactImprovement.behaviour).toBeTruthy();
    expect(evaluation.highestImpactImprovement.principle.length).toBeGreaterThan(20);
    expect(Object.keys(evaluation.highestImpactImprovement)).toHaveLength(4);
  });

  it("picks the weakest reliable behaviour as the improvement", () => {
    const scores = scoreTranscript(INTERVIEW);
    const improvement = selectImprovement(scores);
    const reliable = scores.filter((score) => score.reliable);
    const min = Math.min(...reliable.map((score) => score.score));
    expect(improvement?.score).toBe(min);
  });

  it("generates a targeted exercise from the weakness", () => {
    const evaluation = evaluateSimulation(INTERVIEW, "eval.2", "2026-01-01T11:00:00.000Z");
    expect(evaluation.nextExercise.generatedFrom?.behaviour).toBe(evaluation.highestImpactImprovement.behaviour);
    expect(evaluation.nextExercise.criteria.length).toBeGreaterThan(1);
    expect(evaluation.nextExercise.prompt.length).toBeGreaterThan(20);
  });

  it("never frames the example as the correct answer", () => {
    const evaluation = evaluateSimulation(GOOD_FOLLOW_UP, "eval.3", "2026-01-01T11:00:00.000Z");
    const text = evaluation.highestImpactImprovement.exampleAlternative.toLowerCase();
    expect(text).not.toMatch(/you should have said|the correct (answer|response)|the right thing to say/);
  });

  it("finds something that worked in a competent conversation", () => {
    const evaluation = evaluateSimulation(GOOD_FOLLOW_UP, "eval.4", "2026-01-01T11:00:00.000Z");
    expect(evaluation.whatWorked.length).toBeGreaterThan(0);
  });

  it("labels itself deterministic when no model was involved", () => {
    const evaluation = evaluateSimulation(GOOD_FOLLOW_UP, "eval.5", "2026-01-01T11:00:00.000Z");
    expect(evaluation.source).toBe("deterministic");
  });
});


describe("evaluator strengthening", () => {
  const scoreOf = (simulation: Simulation, key: string) =>
    scoreTranscript(simulation).find((s) => s.key === key)?.score ?? 0;
  const rowOf = (simulation: Simulation, key: string) => scoreTranscript(simulation).find((s) => s.key === key)!;

  it("scores conversational repair when a misread is followed by a rephrase", () => {
    const repaired = build([
      ["user", "So the launch basically depends on Sam finishing it."],
      ["character", "I'm confused — I thought you said Sam was blocking you, not that it depends on him."],
      ["user", "What I meant was: if Sam finishes by Friday, we launch. He isn't blocking anything."],
      ["character", "Got it, that makes more sense."],
    ]);
    const unrepaired = build([
      ["user", "So the launch basically depends on Sam finishing it."],
      ["character", "I'm confused — I thought you said Sam was blocking you, not that it depends on him."],
      ["user", "Anyway, what's next on the agenda?"],
      ["character", "Right."],
    ]);
    expect(scoreOf(repaired, "conversationalRepair")).toBeGreaterThan(scoreOf(unrepaired, "conversationalRepair"));
    const row = rowOf(repaired, "conversationalRepair");
    expect(row.evidence).toContain("1 of 1");
  });

  it("distinguishes assertive from aggressive on identical positions", () => {
    const assertive = build([
      ["user", "I think this deadline is unrealistic, and I can't commit my team to it as-is."],
      ["character", "Everyone else has accepted it."],
      ["user", "I want us to look at the scope before anyone signs up to dates."],
      ["character", "That could take days."],
    ]);
    const aggressive = build([
      ["user", "This deadline is ridiculous and obviously you know your team can't deliver it."],
      ["character", "Everyone else has accepted it."],
      ["user", "You never scope anything properly. Typical."],
      ["character", "That could take days."],
    ]);
    expect(rowOf(assertive, "assertiveness").score).toBeGreaterThan(rowOf(aggressive, "assertiveness").score);
    expect(rowOf(aggressive, "assertiveness").evidence).toContain("blame");
    expect(rowOf(aggressive, "assertiveness").severity ?? 0).toBeGreaterThan(0);
  });

  it("penalises near-identical repeated replies in clarity", () => {
    const repeated = build([
      ["user", "I really think we should postpone the launch until the data is ready and checked."],
      ["character", "The client expects it on Friday though."],
      ["user", "I really think we should postpone the launch until the data is ready and checked."],
      ["character", "They will be annoyed either way."],
      ["user", "I really think we should postpone the launch until the data is ready and checked."],
    ]);
    const varied = build([
      ["user", "I think we should postpone until the data is checked; shipping unvalidated numbers hurts us later."],
      ["character", "The client expects it on Friday though."],
      ["user", "What if we ship a flagged preview on Friday and full numbers Monday? It keeps the date without pretending."],
      ["character", "They might accept a preview."],
      ["user", "Exactly — and I would own the client conversation about the delay myself."],
    ]);
    expect(scoreOf(repeated, "clarity")).toBeLessThan(scoreOf(varied, "clarity"));
    expect(rowOf(repeated, "clarity").severity ?? 0).toBeGreaterThan(0);
  });

  it("attaches behaviour-specific confidence that grows with material and stays capped", () => {
    const short = build([
      ["user", "What do you do?"],
      ["character", "Reporting."],
    ]);
    const longer = build([
      ["user", "How did the handover go? You mentioned it was messy last week."],
      ["character", "Better than expected — Priya documented most of it before leaving."],
      ["user", "That was lucky. What is still missing from her notes?"],
      ["character", "The import job credentials, mostly."],
      ["user", "Who owns that now, and have you tested them since she left?"],
      ["character", "I have, actually. They work."],
    ]);
    const shortRow = rowOf(short, "followUpQuality");
    const longRow = rowOf(longer, "followUpQuality");
    expect(shortRow.confidence).toBeDefined();
    expect(longRow.confidence!).toBeGreaterThan(shortRow.confidence!);
    // A single conversation can never make a behaviour certain.
    for (const row of [shortRow, longRow]) expect(row.confidence!).toBeLessThan(0.95);
  });
});
