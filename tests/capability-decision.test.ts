import { describe, expect, it } from "vitest";
import {
  ACTIVATION_MARGIN,
  decideCapabilities,
  getEvaluatorCapabilities,
  type ScoredConversation,
} from "@/domain/evaluator-capabilities";
import {
  charTrigramSimilarity,
  endsWithQuestion,
  semanticallyRelated,
} from "@/domain/semantic-relatedness";
import { scoreWithCapabilities } from "@/domain/evaluation";
import type { BehaviourKey, Simulation, SimulationTurn } from "@/domain/types";

// --- semantic-relatedness primitives ----------------------------------------

describe("semantic relatedness primitives", () => {
  it("char-trigram similarity catches inflection and phrasing variants", () => {
    expect(
      charTrigramSimilarity("second guessing yourself constantly is draining", "i keep second-guessing myself at work"),
    ).toBeGreaterThan(0.4);
    expect(charTrigramSimilarity("totally unrelated topic about weather", "i keep second-guessing myself at work")).toBeLessThan(0.3);
  });

  it("counts engagement despite a polarity flip, damped but present", () => {
    // Relevance is about engagement, not agreement: the reply DID respond to
    // the statement, so it counts — with similarity damped, not inflated.
    expect(semanticallyRelated("I don't love this plan at all", "I love this plan")).toBe(true);
  });

  it("matches paraphrase families when both sides carry the same move", () => {
    expect(semanticallyRelated("Exactly, totally agree with you", "I totally agree — exactly what I thought")).toBe(true);
    expect(semanticallyRelated("Sorry, that came out wrong", "I totally agree — exactly what I thought")).toBe(false);
  });

  it("endsWithQuestion detects a direct question", () => {
    expect(endsWithQuestion("Are you still going in May?")).toBe(true);
    expect(endsWithQuestion("I'm going in May.")).toBe(false);
  });
});

// --- capability decision over a planted corpus ------------------------------

const STATEMENT = "The relocation to Leeds has been exhausting, honestly.";
const DIRECT_QUESTION = "Are you still planning to visit in May?";
const REFERENCE_REPLY = "The relocation sounds rough — has the team been helping with how exhausting it has been?";

function conversation(id: string, turns: { speaker: "user" | "character"; text: string }[], humanScore: number): ScoredConversation {
  return { id, behaviour: "relevance", turns, humanScore };
}

function toSimulation(conversation: ScoredConversation): Simulation {
  const turns: SimulationTurn[] = conversation.turns.map((turn, index) => ({
    id: `${conversation.id}-t${index}`,
    simulationId: conversation.id,
    index,
    speaker: turn.speaker,
    characterId: turn.speaker === "character" ? "c1" : undefined,
    text: turn.text,
    createdAt: new Date(Date.UTC(2026, 0, 1, 10, index)).toISOString(),
  }));
  return {
    id: conversation.id,
    userId: "u",
    scenarioId: "sc.caps",
    scenario: {
      id: "sc.caps",
      title: "Capability test",
      context: "A conversation.",
      skillIds: ["conv.follow-up"],
      objective: "Talk.",
      difficulty: 3,
      characters: [],
      branches: [],
      evaluationCriteria: [],
    },
    mode: "text",
    startedAt: turns[0]?.createdAt ?? "",
    deliveredDifficulty: 3,
    assistLevel: "none",
    turns,
  };
}

/**
 * Corpus shape: the character engages substantively AND closes with a direct
 * personal question; the user references the substance but pointedly ignores
 * the question. Humans mark relevance down for the dodge; lexical scoring
 * alone sees plenty of reference overlap and rates it highly — the exact
 * systematic failure adjacency structure exists to catch.
 */
function dodgeCorpus(count: number, humanScore: number): ScoredConversation[] {
  return Array.from({ length: count }, (_, i) =>
    conversation(
      `dodge-${i}`,
      [
        { speaker: "character", text: "Hey — good to finally sit down together." },
        { speaker: "user", text: "You too. How have things been since the reorg?" },
        { speaker: "character", text: STATEMENT },
        { speaker: "user", text: REFERENCE_REPLY },
        { speaker: "character", text: DIRECT_QUESTION },
        { speaker: "user", text: "Anyway, the office move party is on Friday apparently." },
      ],
      humanScore,
    ),
  );
}

/** Anchored conversations where lexical scoring and humans already agree. */
function anchoredCorpus(count: number, humanScore: number): ScoredConversation[] {
  return Array.from({ length: count }, (_, i) =>
    conversation(
      `anchored-${i}`,
      [
        { speaker: "character", text: "Hey — good to finally sit down together." },
        { speaker: "user", text: "You too! What have you been working on?" },
        { speaker: "character", text: STATEMENT },
        {
          speaker: "user",
          text: "Relocating to Leeds must be exhausting — has the team helped with the move?",
        },
        { speaker: "character", text: DIRECT_QUESTION },
        { speaker: "user", text: "Yes, May is still the plan, and honestly I need the break after all that." },
      ],
      humanScore,
    ),
  );
}

describe("decideCapabilities", () => {
  it("activates discourse adjacency when ignored direct questions explain human down-scores", () => {
    // Humans punish the dodge (0.15) while lexical reference overlap keeps the
    // v4 score high (≈1.0). Adjacency severity closes the gap.
    const conversations = [...dodgeCorpus(10, 0.15), ...anchoredCorpus(4, 0.85)];

    const decision = decideCapabilities(conversations, (conversation, caps) => {
      const scores = scoreWithCapabilities(toSimulation(conversation), caps);
      return scores.find((s) => s.key === conversation.behaviour)?.score ?? null;
    });

    expect(decision.enabled.discourseAdjacency).toBe(true);
    expect(decision.improvement!).toBeGreaterThanOrEqual(ACTIVATION_MARGIN);
    expect(decision.reasons.join(" ")).toContain("activated");
  });

  it("stays lexical when no candidate beats the baseline by the margin", () => {
    // Corpus where human scores MATCH what lexical scoring already produces:
    // low-overlap replies really are off-topic, and there is no question to dodge.
    const conversations = [
      ...Array.from({ length: 8 }, (_, i) =>
        conversation(`offtopic-${i}`, [{ speaker: "user", text: "Did you see the match yesterday?" }], 0.15),
      ),
      ...anchoredCorpus(4, 0.85),
    ];

    const decision = decideCapabilities(conversations, (conversation, caps) => {
      const scores = scoreWithCapabilities(toSimulation(conversation), caps);
      return scores.find((s) => s.key === conversation.behaviour)?.score ?? null;
    });

    expect(decision.enabled.semanticLite ?? false).toBe(false);
    expect(decision.enabled.discourseAdjacency ?? false).toBe(false);
    expect(decision.chosen).toBeNull();
    expect(decision.reasons[0]).toContain("Staying on v4");
  });

  it("exposes the ambient capability set and leaves defaults dark", () => {
    expect(getEvaluatorCapabilities().semanticLite ?? false).toBe(false);
    expect(getEvaluatorCapabilities().discourseAdjacency ?? false).toBe(false);
  });
});
