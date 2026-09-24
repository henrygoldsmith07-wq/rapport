import { describe, expect, it } from "vitest";
import { parseOnboardingDraft } from "@/data/local-drafts";

describe("onboarding draft recovery", () => {
  it("restores a valid draft", () => {
    expect(
      parseOnboardingDraft(
        JSON.stringify({
          index: 2,
          answers: { context: ["work", "groups"] },
          statement: "Speak up more clearly",
        }),
        7,
      ),
    ).toEqual({
      index: 2,
      answers: { context: ["work", "groups"] },
      statement: "Speak up more clearly",
    });
  });

  it.each([
    "not json",
    JSON.stringify(null),
    JSON.stringify({ index: -1, answers: {}, statement: "" }),
    JSON.stringify({ index: 7, answers: {}, statement: "" }),
    JSON.stringify({ index: 1.5, answers: {}, statement: "" }),
    JSON.stringify({ index: 1, answers: { context: "work" }, statement: "" }),
    JSON.stringify({ index: 1, answers: { context: ["work", 3] }, statement: "" }),
    JSON.stringify({ index: 1, answers: {}, statement: 42 }),
  ])("rejects corrupt or incompatible drafts without throwing", (raw) => {
    expect(() => parseOnboardingDraft(raw, 7)).not.toThrow();
    expect(parseOnboardingDraft(raw, 7)).toBeNull();
  });
});
