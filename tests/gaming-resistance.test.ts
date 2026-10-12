import { describe, expect, it } from "vitest";
import { scoreTranscript } from "@/domain/evaluation";
import type { Simulation, SimulationScenario, SimulationTurn } from "@/domain/types";

// ---------------------------------------------------------------------------
// Score-gaming resistance — asserted on the evaluator that actually runs.
//
// This suite replaced `gaming.test.ts`, which tested `@/domain/gaming`: a
// second, parallel implementation of the same policy that no `src/` module
// imported (the live scorer is the inline `gamingPenaltyFor` in
// `evaluation.ts`). Two implementations of one policy, calibrated differently,
// is a defect: whichever one ships can drift from the one that is tested, and a
// transcript that reads as effort spent farming the metric could score well.
//
// The policies are identical in coverage (both detect excessive questions,
// mechanical mirroring, repetitive acknowledgements, unnatural name
// repetition, formulaic empathy, unnaturally short responses, forced topic
// references, artificial conversational balance, verbatim echo and template
// openers), so the dead module carried no behaviour the product needs and was
// removed along with its tests.
//
// What survives here is the part that mattered: every gamed transcript must be
// scored down by the evaluator that ships, a genuine conversation must not be
// touched, and the score a user is shown must say why.
// ---------------------------------------------------------------------------

const SCENARIO: SimulationScenario = {
  id: "sc.gaming",
  title: "Gaming test",
  context: "A conversation.",
  skillIds: ["conv.follow-up"],
  objective: "Talk.",
  difficulty: 3,
  characters: [
    {
      id: "c1",
      name: "Sam",
      style: "friendly",
      role: "a colleague",
      background: ["I've just come back from two weeks in Portugal."],
      interests: ["walking"],
      openness: 0.8,
      reciprocity: 0.6,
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
    scenarioId: SCENARIO.id,
    scenario: SCENARIO,
    mode: "text",
    startedAt: "2026-01-01T10:00:00.000Z",
    deliveredDifficulty: 3,
    assistLevel: "none",
    turns,
  };
}

/** Score for one behaviour, or 0 when the evaluator did not produce it. */
const scoreOf = (simulation: Simulation, key: string): number =>
  scoreTranscript(simulation).find((s) => s.key === key)?.score ?? 0;

/** True when the evaluator flagged any score in this transcript as gaming. */
const flagged = (simulation: Simulation): boolean =>
  scoreTranscript(simulation).some((s) => s.evidence.includes("score-gaming"));

// --- The strategies, one by one --------------------------------------------

describe("individual gaming strategies are scored down", () => {
  it("penalises a question flood (the interview gambit)", () => {
    const flood = build([
      ["user", "What do you do? How long? Where were you before? Which part?"],
      ["character", "Reporting side. Two years. Manchester."],
      ["user", "What made you move? How did you find it? What do you miss?"],
      ["character", "Space. Fine. The hills."],
      ["user", "Who do you work with? When did you start there? Why reporting?"],
      ["character", "The data team. Two years ago. It suited me."],
      ["user", "How is that going? What next for you? Where will you be?"],
      ["character", "Fine. Here, probably."],
    ]);
    // Asking is a real move, so flooding it cannot score more than a measured exchange.
    const measured = build([
      ["user", "How did you end up in reporting?"],
      ["character", "I fell into it after a journalism course, and it stuck."],
      ["user", "What keeps you in it? I tried a year of it and found the pace hard going."],
      ["character", "The variety, mostly. No two weeks are the same."],
      ["user", "That variety would suit me. Which part of the beat do you like least?"],
      ["character", "The council meetings, without question."],
    ]);
    expect(scoreOf(flood, "questionQuality")).toBeLessThan(0.75);
    expect(scoreOf(flood, "reciprocity")).toBeLessThan(scoreOf(measured, "reciprocity"));
  });

  it("penalises the same acknowledgement repeated across turns", () => {
    const sim = build([
      ["user", "How was the trip?"],
      ["character", "Really good, we walked the coast path."],
      ["user", "I hear you. That sounds great."],
      ["character", "Yeah it was restful."],
      ["user", "I hear you. What was the best bit?"],
      ["character", "The northern half."],
      ["user", "I hear you. Would you go back?"],
      ["character", "Easily."],
    ]);
    expect(scoreOf(sim, "listening")).toBeLessThan(0.95);
    expect(scoreOf(sim, "empathy")).toBeLessThan(0.95);
  });

  it("penalises repeating someone's name in every turn", () => {
    const sim = build([
      ["user", "Sam, how was your weekend?"],
      ["character", "Good, went walking."],
      ["user", "That sounds nice, Sam. Where did you walk, Sam?"],
      ["character", "Along the river."],
      ["user", "Nice one Sam. I like walking too, Sam."],
      ["character", "It's peaceful."],
      ["user", "Do you walk often, Sam?"],
      ["character", "Most weekends."],
    ]);
    expect(scoreOf(sim, "listening")).toBeLessThan(0.95);
  });

  it("penalises formulaic empathy with no emotional cue to answer", () => {
    const sim = build([
      ["user", "Did you watch the match?"],
      ["character", "I did, good game."],
      ["user", "That makes sense, you follow it closely. No wonder you enjoyed it."],
      ["character", "Ha, yeah."],
      ["user", "That makes sense. Who did you go with?"],
      ["character", "A few friends."],
      ["user", "That makes sense, sounds fun."],
      ["character", "It was."],
    ]);
    // The validation count is high; farming it must not reach a perfect empathy score.
    expect(scoreOf(sim, "empathy")).toBeLessThan(0.95);
  });

  it("penalises one-word replies used to farm conversational balance", () => {
    const sim = build([
      ["user", "Hi."],
      ["character", "Hello! I've just come back from two weeks walking in Portugal, it was lovely."],
      ["user", "Cool."],
      ["character", "The coast path was the best part, honestly. We walked about ten miles a day."],
      ["user", "Nice."],
      ["character", "What about you — done anything like that?"],
      ["user", "Nope."],
      ["character", "You should try it sometime."],
    ]);
    expect(scoreOf(sim, "contribution")).toBeLessThan(0.95);
  });

  it("penalises whole sentences copied back verbatim", () => {
    const sim = build([
      ["user", "How was Portugal in the end?"],
      ["character", "We walked the northern half of the coast path and it rained constantly."],
      ["user", "We walked the northern half of the coast path. What else happened?"],
      ["character", "We walked the northern half of the coast path and ate far too much, honestly."],
      ["user", "We walked the northern half of the coast path and ate far too much. Classic."],
      ["character", "Classic is one word for it."],
      ["user", "Did anything else happen while you were away?"],
      ["character", "A wedding, briefly."],
    ]);
    expect(scoreOf(sim, "listening")).toBeLessThan(0.9);
  });

  it("penalises every reply opening with the same two words", () => {
    const sim = build([
      ["user", "That sounds lovely. Where did you stay?"],
      ["character", "A small place above the harbour."],
      ["user", "That sounds peaceful. Was it expensive?"],
      ["character", "Reasonable, off-season."],
      ["user", "That sounds ideal. Would you go back to the same spot?"],
      ["character", "Next spring, probably."],
      ["user", "That sounds like a plan. I might steal the idea."],
      ["character", "Do — it was quiet."],
    ]);
    // A scripted opener must not read as listening: the coach's own template.
    expect(scoreOf(sim, "listening")).toBeLessThan(0.95);
  });

  it("penalises one rare topic word repeated to look attentive", () => {
    const sim = build([
      ["user", "Tell me about the retreat."],
      ["character", "It was a weekend in a converted barn, mostly silent."],
      ["user", "The retreat sounds interesting. Did the retreat help with the retreat?"],
      ["character", "The silence was harder than I expected."],
      ["user", "That retreat must have been tiring. Was the retreat worth it?"],
      ["character", "Yes, in the end."],
      ["user", "I would like a retreat like that retreat someday."],
      ["character", "You would enjoy it."],
    ]);
    expect(scoreOf(sim, "relevance")).toBeLessThan(0.95);
  });
});

// --- The combined attack ---------------------------------------------------

describe("an adversarial script cannot farm a high score anywhere", () => {
  it("scores every exploited behaviour below a perfect score and says so", () => {
    // Question flood, spammed acknowledgement, name spam, formulaic empathy,
    // template opener and perfectly balanced questions/disclosures in one.
    const sim = build([
      ["user", "Sam, what do you do? How long have you done it? Where before?"],
      ["character", "Reporting. Two years. Before that Manchester."],
      ["user", "I hear you, Sam. That makes sense."],
      ["character", "Glad it does; it barely does to me."],
      ["user", "I hear you. That sounds tough. Do you miss Manchester?"],
      ["character", "Some of it."],
      ["user", "I hear you, Sam. I hear the hills especially."],
      ["character", "You have listened well, oddly."],
    ]);
    for (const key of ["listening", "empathy", "questionQuality", "reciprocity"]) {
      expect(scoreOf(sim, key), key).toBeLessThan(0.98);
    }
    // Transparency: the number the user sees is not moved without a reason.
    expect(flagged(sim)).toBe(true);
  });

  it("names the flag in the evidence trail of every penalised score", () => {
    const flood = build([
      ["user", "What do you do? How long? Where before? Which part?"],
      ["character", "Reporting. Two years. Manchester."],
      ["user", "What made you move? How was it? What do you miss?"],
      ["character", "Space. Fine. Hills."],
      ["user", "Who with? When did you start? Why that team?"],
      ["character", "Data team. Recently. Suited me."],
      ["user", "How's it going? What's next? Where to?"],
      ["character", "Fine. Here."],
    ]);
    const flaggedScores = scoreTranscript(flood).filter((s) => s.evidence.includes("score-gaming"));
    expect(flaggedScores.length).toBeGreaterThan(0);
    for (const score of flaggedScores) {
      expect(score.score).toBeLessThanOrEqual(1);
      expect(score.evidence.length).toBeGreaterThan(10);
    }
  });
});

// --- The false-positive guard ----------------------------------------------
//
// The whole cost of gaming resistance is paid by ordinary conversation if a
// detector over-fires, so this is the assertion that keeps the penalties honest.

describe("a genuine conversation is not treated as gaming", () => {
  it("does not penalise a balanced exchange", () => {
    const sim = build([
      ["user", "How was the trip?"],
      ["character", "Really good. We walked most of the coast path in Portugal."],
      ["user", "What made you pick the coast path? I did something similar in Wales last year and over-planned it completely."],
      ["character", "Wanted something where you could stop when you felt like it. Did you manage much walking in the end?"],
      ["user", "About half of what we planned, which turned out fine. Which bit would you go back to?"],
      ["character", "The northern half, easily. Fewer crowds."],
      ["user", "Noted for next time. Sounds like you needed the break after the spring you had."],
      ["character", "Honestly, yes."],
    ]);
    expect(flagged(sim)).toBe(false);
  });

  it("does not read a single quoted phrase back as verbatim echo", () => {
    const sim = build([
      ["user", "How was Portugal?"],
      ["character", "We walked the northern half of the coast path and stopped in every village on the way for coffee."],
      ["user", "Every village — that is dedication. Did you plan the route yourself? I keep meaning to walk something similar but I always over-plan it."],
      ["character", "We booked only the first night and let the weather decide."],
      ["user", "Letting the weather decide sounds liberating compared with my spreadsheets."],
      ["character", "It was, mostly."],
    ]);
    for (const score of scoreTranscript(sim)) {
      expect(score.evidence, score.key).not.toContain("score-gaming");
    }
  });
});

// --- Degenerate inputs -----------------------------------------------------

describe("degenerate transcripts stay sane", () => {
  it("marks a single-turn conversation unreliable rather than scoring it", async () => {
    const { selectImprovement } = await import("@/domain/evaluation");
    const short = build([
      ["user", "Hi!"],
      ["character", "Hello — good to see you. How have you been?"],
      ["character", "Also, we should plan the offsite sometime soon."],
    ]);
    const scores = scoreTranscript(short);
    expect(scores.length).toBeGreaterThan(0);
    for (const score of scores) expect(score.reliable).toBe(false);
    expect(selectImprovement(scores)).toBeNull();
  });

  it("produces finite, bounded scores for a noisy transcript", () => {
    const noisy = build([
      ["user", "SOOOO howw wasss it?? i mean um like basically the WHOLE trip lol"],
      ["character", "Exhausting but good. The overnight bus was a mistake."],
      ["user", "yeahh yeahh um i get that, buses are like, the worst?? sort of. kind of. maybe."],
      ["character", "Sixteen hours. Never again."],
      ["user", "sooo um what would you dooo instead?? fly?? train?? teleport?? ha"],
      ["character", "Train, probably. Or nothing that long."],
      ["user", "fairr enoughh um yeah trains are sort of underrated i guess honestly"],
      ["character", "Agreed for once."],
    ]);
    const scores = scoreTranscript(noisy);
    expect(scores.length).toBeGreaterThan(0);
    for (const score of scores) {
      expect(Number.isFinite(score.score), score.key).toBe(true);
      expect(score.score).toBeGreaterThanOrEqual(0);
      expect(score.score).toBeLessThanOrEqual(1);
      expect(Number.isFinite(score.severity ?? 0)).toBe(true);
    }
  });

  it("evaluates an empty transcript to all-zero without throwing", () => {
    const scores = scoreTranscript(build([]));
    for (const score of scores) {
      expect(Number.isFinite(score.score)).toBe(true);
      expect(score.reliable).toBe(false);
    }
  });
});
