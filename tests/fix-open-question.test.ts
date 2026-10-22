import { describe, expect, it } from "vitest";
import { extractFeatures, scoreTranscript, selectImprovement } from "@/domain/evaluation";
import type { BehaviourKey, Simulation, SimulationScenario, SimulationTurn } from "@/domain/types";

// ---------------------------------------------------------------------------
// Open questions were only recognised when the interrogative was the FIRST
// token of the turn. "So what made you decide to do that?" and "Hi Sam, what
// do you actually work on?" are plainly open questions, and the evaluator
// counted them as closed — so the app told someone who asked four open
// questions that "0 of 4 questions were open", rated their question quality
// zero, and then named their follow-up quality as the thing to fix. The
// strength was the fault.
//
// The guard that stops a two-word "Mm." from being treated as material to
// judge a reply against is checked here too: this fix must not weaken it.
// ---------------------------------------------------------------------------

const SCENARIO: SimulationScenario = {
  id: "sc.fix-open-question",
  title: "Open question test",
  context: "A test conversation.",
  skillIds: ["conv.follow-up"],
  objective: "Keep it going.",
  difficulty: 3,
  characters: [
    {
      id: "c1",
      name: "Sam",
      style: "friendly",
      role: "a colleague",
      background: ["I work on the reporting side."],
      interests: ["running"],
      openness: 0.6,
      reciprocity: 0.5,
    },
  ],
  branches: [],
  evaluationCriteria: [],
};

/** Mirrors sc.interview-behavioural: follow-up quality is scored, question quality is not. */
const FOLLOWS_UP_FOCUS: BehaviourKey[] = ["clarity", "topicTransitions", "contribution", "followUpQuality"];

function build(
  lines: [speaker: "user" | "character", text: string][],
  criteria: BehaviourKey[] = [],
): Simulation {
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
    scenario: { ...SCENARIO, evaluationCriteria: criteria },
    mode: "text",
    startedAt: "2026-01-01T10:00:00.000Z",
    deliveredDifficulty: 3,
    assistLevel: "none",
    turns,
  };
}

/** One user turn, so only the question classification is under test. */
function asked(text: string): Simulation {
  return build([
    ["user", text],
    ["character", "Right, that makes sense."],
  ]);
}

/**
 * Four open questions, each one following a detail the other person had
 * just mentioned, plus one reply that offers something of the speaker's own.
 */
const FOUR_OPEN_QUESTION_LINES: [speaker: "user" | "character", text: string][] = [
  ["user", "So what made you decide to do that?"],
  ["character", "Honestly, the reporting work was what pulled me in — the spreadsheets made sense to me."],
  ["user", "Hi Sam, what do you actually work on?"],
  ["character", "I lead the reporting side now. The council asked me to run the whole spreadsheet lot."],
  ["user", "Yeah, how did you get into it?"],
  ["character", "I fell into it after a journalism course, and the council job came along later."],
  ["user", "And what did you make of it?"],
  ["character", "Mixed. The variety is great, the politics are less so."],
  ["user", "I think I know the politics from a similar job."],
];

const FOUR_OPEN_QUESTIONS = build(FOUR_OPEN_QUESTION_LINES);
const FOUR_OPEN_QUESTIONS_FOCUSED = build(FOUR_OPEN_QUESTION_LINES, FOLLOWS_UP_FOCUS);

describe("open questions are recognised wherever the interrogative appears", () => {
  it("counts a question that opens with a connector as open", () => {
    const features = extractFeatures(asked("So what made you decide to do that?"));
    expect(features.openQuestions).toBe(1);
    expect(features.closedQuestions).toBe(0);
  });

  it("counts a question after a greeting as open", () => {
    const features = extractFeatures(asked("Hi Sam, what do you actually work on?"));
    expect(features.openQuestions).toBe(1);
    expect(features.closedQuestions).toBe(0);
  });

  it("still counts a yes/no question as closed", () => {
    const features = extractFeatures(asked("Can you pass the salt?"));
    expect(features.openQuestions).toBe(0);
    expect(features.closedQuestions).toBe(1);
  });
});

describe("the report the user reads", () => {
  it("does not report zero open questions for a conversation of four open questions", () => {
    const score = scoreTranscript(FOUR_OPEN_QUESTIONS).find((row) => row.key === "questionQuality")!;
    expect(score.evidence).toBe("4 of 4 questions were open");
    expect(score.score).toBe(1);
    expect(score.reliable).toBe(true);
  });

  it("does not report zero follow-ups when every question followed a detail", () => {
    const score = scoreTranscript(FOUR_OPEN_QUESTIONS).find((row) => row.key === "followUpQuality")!;
    expect(score.evidence).toBe("4 questions followed a detail they had just mentioned");
    expect(score.score).toBe(1);
  });

  it("does not name follow-up quality as the user's problem when it was their strength", () => {
    const scores = scoreTranscript(FOUR_OPEN_QUESTIONS_FOCUSED);
    expect(selectImprovement(scores)?.key).not.toBe("followUpQuality");
  });
});

describe("the guard against thin evidence still holds", () => {
  it("does not treat a two-word reply as material to judge a reply against", () => {
    const features = extractFeatures(
      build([
        ["user", "What made you leave the last job?"],
        ["character", "Mm."],
        ["user", "I had enough of the commute, honestly."],
      ]),
    );
    expect(features.judgeableReplies).toBe(0);
  });

  it("still treats a run of very short replies as a score-gaming signal", () => {
    const score = scoreTranscript(
      build([
        ["user", "Not much."],
        ["character", "We walked most of the coast path in Portugal and it rained the whole time."],
        ["user", "Yeah, not much."],
        ["character", "The northern half was the best stretch by far."],
        ["user", "Cool."],
        ["character", "Fewer crowds up there than anywhere else we went."],
      ]),
    ).find((row) => row.key === "clarity")!;
    expect(score.evidence).toContain("score-gaming");
  });
});
