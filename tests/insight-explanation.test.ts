import { describe, expect, it } from "vitest";
import { insightExplanationRequest } from "@/components/insight-explanation";
import type { Insight } from "@/domain/types";
import { getSkill } from "@/domain/skills";

// ---------------------------------------------------------------------------
// The request the "explain another way" affordance sends to /api/ai.
//
// The contract is enforced server-side (src/ai/types.ts): observation <= 400
// characters, at most 6 evidence strings each <= 300, at most 6 skill names. A
// client that sends more gets a 400, and the user sees nothing happen after a
// click — so the shape has to be correct before the request leaves the page,
// not negotiated with the server.
// ---------------------------------------------------------------------------

function insight(overrides: Partial<Insight> = {}): Insight {
  return {
    id: "insight.x.1",
    userId: "u",
    observation: "Group challenges have been rated harder than one-to-one.",
    evidence: ["Group challenges: 4.0/5 across 3 attempts."],
    confidence: 0.62,
    possibleExplanation: "One explanation is timing pressure.",
    recommendedAction: "Worth a week weighted towards groups.",
    skillIds: [],
    kind: "interpretation",
    createdAt: "2026-01-01T10:00:00.000Z",
    ...overrides,
  };
}

describe("the explain-another-way request", () => {
  it("carries the task the endpoint dispatches on", () => {
    expect(insightExplanationRequest(insight()).task).toBe("explain-insight");
  });

  it("sends the observation, evidence and confidence unchanged when they already fit", () => {
    const request = insightExplanationRequest(insight());
    expect(request.observation).toBe("Group challenges have been rated harder than one-to-one.");
    expect(request.evidence).toEqual(["Group challenges: 4.0/5 across 3 attempts."]);
    expect(request.confidence).toBe(0.62);
  });

  it("truncates an observation longer than the endpoint accepts", () => {
    const long = "x".repeat(500);
    const request = insightExplanationRequest(insight({ observation: long }));
    expect(request.observation).toHaveLength(400);
  });

  it("keeps at most six evidence strings, each truncated to the accepted length", () => {
    const request = insightExplanationRequest(
      insight({
        evidence: [
          ...Array.from({ length: 8 }, (_, index) => `${index}: ${"y".repeat(400)}`),
        ],
      }),
    );
    expect(request.evidence).toHaveLength(6);
    for (const item of request.evidence) expect(item).toHaveLength(300);
  });

  it("resolves skill ids to names, dropping any that do not resolve", () => {
    const named = getSkill("conv.follow-up");
    expect(named).toBeDefined();
    const request = insightExplanationRequest(
      insight({ skillIds: ["conv.follow-up", "does.not-exist", "conv.warmth"] }),
    );
    expect(request.skillNames).toContain(named!.name);
    expect(request.skillNames).not.toContain("");
    expect(request.skillNames.length).toBeLessThanOrEqual(6);
  });

  it("never sends more than six skill names", () => {
    const many = Object.keys({ a: 1, b: 1, c: 1, d: 1, e: 1, f: 1, g: 1, h: 1 });
    const request = insightExplanationRequest(
      insight({ skillIds: many.map((id) => `conv.${id}`) }),
    );
    expect(request.skillNames.length).toBeLessThanOrEqual(6);
  });

  it("tolerates an insight with nothing to resolve", () => {
    const request = insightExplanationRequest(insight({ skillIds: [], evidence: [] }));
    expect(request.skillNames).toEqual([]);
    expect(request.evidence).toEqual([]);
  });
});
