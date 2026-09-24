import { describe, expect, it } from "vitest";
import { parseOnboardingDraft, type OnboardingDraftQuestion } from "@/data/local-drafts";

const QUESTIONS: OnboardingDraftQuestion[] = [
  { id: "goals", kind: "multi", maxSelections: 2, options: [{ value: "conversation" }, { value: "group" }] },
  { id: "context", kind: "single", options: [{ value: "work" }, { value: "study" }] },
  { id: "goal-statement", kind: "text" },
];

describe("onboarding draft recovery", () => {
  it("restores a valid draft", () => {
    expect(
      parseOnboardingDraft(
        JSON.stringify({ index: 2, answers: { context: ["work"] }, statement: "Speak up more clearly" }),
        QUESTIONS,
      ),
    ).toEqual({ index: 2, answers: { context: ["work"] }, statement: "Speak up more clearly" });
  });

  it.each([
    "not json",
    JSON.stringify(null),
    JSON.stringify({ index: -1, answers: {}, statement: "" }),
    JSON.stringify({ index: 3, answers: {}, statement: "" }),
    JSON.stringify({ index: 1.5, answers: {}, statement: "" }),
    JSON.stringify({ index: 1, answers: { context: "work" }, statement: "" }),
    JSON.stringify({ index: 1, answers: { context: ["work", 3] }, statement: "" }),
    JSON.stringify({ index: 1, answers: {}, statement: 42 }),
    JSON.stringify({ index: 1, answers: { removedQuestion: ["old-value"] }, statement: "" }),
    JSON.stringify({ index: 1, answers: { context: ["removed-option"] }, statement: "" }),
    JSON.stringify({ index: 1, answers: { context: ["work", "study"] }, statement: "" }),
    JSON.stringify({ index: 1, answers: { goals: ["conversation", "group", "conversation"] }, statement: "" }),
    JSON.stringify({ index: 1, answers: { "goal-statement": ["not stored here"] }, statement: "" }),
  ])("rejects corrupt, stale, or schema-incompatible drafts without throwing", (raw) => {
    expect(() => parseOnboardingDraft(raw, QUESTIONS)).not.toThrow();
    expect(parseOnboardingDraft(raw, QUESTIONS)).toBeNull();
  });

  it("rejects recovery when no current question schema is available", () => {
    expect(parseOnboardingDraft(JSON.stringify({ index: 0, answers: {}, statement: "" }), [])).toBeNull();
  });
});
