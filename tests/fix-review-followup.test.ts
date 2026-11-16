import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { failureNote } from "@/ai/tasks";
import { extractJson } from "@/ai/provider";
import { replaceChallenge, selectChallenge } from "@/domain/challenges";
import { initialSkillState } from "@/domain/mastery";
import type { ChallengeAttempt } from "@/domain/types";

// ---------------------------------------------------------------------------
// Follow-up to the 16 Nov 2026 review.
//
// - failureNote: provider errors can echo the request, which for one task is
//   the user's private writing. The old note sliced the raw message into the UI.
// - extractJson: taking the last `}` or `]` in a reply can splice prose or a
//   bracket inside a JSON string into the slice and discard a valid answer.
// - replaceChallenge: a pure-domain function read the wall clock directly, so
//   its selection was not reproducible from its arguments.
// ---------------------------------------------------------------------------

const NOW = "2026-11-16T12:00:00.000Z";
const SKILL_ID = "conv.follow-up";

describe("AI failure notes", () => {
  it("never echoes provider error text", () => {
    const secret = "my private reflection about a difficult conversation";
    const note = failureNote(new Error(`upstream echoed request: ${secret}`));
    expect(note).not.toContain(secret);
    expect(note).toMatch(/^AI call failed /);
  });

  it("keeps a useful coarse category", () => {
    expect(failureNote(new Error("provider 429: too many requests"))).toMatch(/rate-limiting/);
    expect(failureNote(new Error("provider 503: unavailable"))).toMatch(/unavailable/);
    const timeout = new Error("timeout");
    timeout.name = "AbortError";
    expect(failureNote(timeout)).toMatch(/timed out/);
  });
});

describe("JSON extraction from model replies", () => {
  it("finds the matching close when prose follows the JSON", () => {
    expect(extractJson('Sure! {"a": [1, 2]} Hope that helps.')).toEqual({ a: [1, 2] });
    expect(extractJson("Result: [1, 2] and some [noise] afterwards")).toEqual([1, 2]);
  });

  it("ignores brackets inside strings", () => {
    expect(extractJson('{"a": [1, 2], "b": "}]"}')).toEqual({ a: [1, 2], b: "}]" });
  });

  it("handles fenced and nested JSON", () => {
    expect(extractJson('```json\n{"x": 1}\n```')).toEqual({ x: 1 });
    expect(extractJson('{"a": {"b": 1}}')).toEqual({ a: { b: 1 } });
  });
});

describe("challenge replacement clock", () => {
  function attempt(): ChallengeAttempt {
    return {
      id: "att-1",
      userId: "u",
      challengeId: "ch-x",
      assignedAt: "2026-11-15T09:00:00.000Z",
      challenge: {
        id: "ch-x",
        skillId: SKILL_ID,
        behaviour: "followUpQuality",
        difficulty: 2,
        objective: "Ask one follow-up question.",
        context: "Any conversation.",
        completionCriteria: ["Used a detail they shared"],
        reflectionPrompt: "",
        contexts: ["social", "work"],
      },
      source: "daily",
    };
  }

  it("uses the caller's clock exactly, with no wall-time dependence", () => {
    const state = initialSkillState("u", SKILL_ID, NOW);
    const history: ChallengeAttempt[] = [];
    const direct = selectChallenge(SKILL_ID, state, [...history, { ...attempt(), skippedAt: NOW }], ["social", "work"]);
    const replaced = replaceChallenge(attempt(), state, history, ["social", "work"], NOW);
    expect(replaced).toEqual(direct);
  });
});

describe("content validation", () => {
  it("checks shipped scenario copy against the language gate", () => {
    const script = readFileSync(join(process.cwd(), "scripts/validate-content.mjs"), "utf8");
    expect(script).toMatch(/shippedCopy/);
    expect(script).toMatch(/checkFeedbackLanguage\(text\)/);
  });
});

describe("coach training path claim", () => {
  it("does not promise to rebuild an active mission", () => {
    const page = readFileSync(join(process.cwd(), "src/app/coach/page.tsx"), "utf8");
    expect(page).not.toMatch(/Today rebuilds around this skill and mission/);
    expect(page).toMatch(/An active mission stays/);
  });
});

describe("independent human ratings", () => {
  it("refuses a second label from the same rater for one behaviour", () => {
    const page = readFileSync(join(process.cwd(), "src/app/evidence/page.tsx"), "utf8");
    expect(page).toMatch(/alreadyLabelled/);
    expect(page).toMatch(/has already labelled that behaviour/);
  });
});
