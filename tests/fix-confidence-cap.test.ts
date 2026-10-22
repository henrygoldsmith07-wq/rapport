import { describe, expect, it } from "vitest";
import { confidenceFor, type ConfidenceInput } from "@/domain/confidence";
import type { BehaviourReliability } from "@/domain/agreement";

/**
 * The evidence ledger printed a "Well supported" badge next to the reason
 * "Human agreement on empathy is weak — treat scores as tentative."
 *
 * The weak-agreement block in confidenceFor only pushed a reason; it never
 * touched the level. The rubricReliability cap could not cover it either,
 * because the collapsed rubric figure prefers cohenKappa — so a row with
 * cohenKappa null and a large meanAbsDisagreement never reached any cap.
 */

function reliability(overrides: Partial<BehaviourReliability> = {}): BehaviourReliability {
  return {
    behaviour: "empathy",
    items: 8,
    exactAgreement: null,
    weightedAgreement: 0.9,
    cohenKappa: null,
    meanAbsDisagreement: 0.3,
    pearsonR: null,
    verdict: "score agreement large — not reliable",
    ...overrides,
  };
}

/** Numbers that are good in every respect, so only agreement can cap them. */
function strongInput(overrides: Partial<ConfidenceInput> = {}): ConfidenceInput {
  return {
    behaviour: "empathy",
    amountOfEvidence: 8,
    consistency: 0.95,
    transcriptQuality: 0.9,
    rubricReliability: 0.9,
    extractionUncertainty: 0.05,
    reliable: true,
    ...overrides,
  };
}

describe("weak human agreement caps the confidence level", () => {
  it("does not return high when kappa is null and raters disagree", () => {
    const result = confidenceFor(
      strongInput({ behaviourReliability: reliability({ cohenKappa: null, meanAbsDisagreement: 0.3 }) }),
    );
    // The lie: level "high" (badge "Well supported") beside a reason that says
    // human agreement is weak.
    expect(result.level).toBe("moderate");
    expect(result.level).not.toBe("high");
  });

  it("keeps the weak-agreement reason next to the capped level", () => {
    const result = confidenceFor(strongInput({ behaviourReliability: reliability() }));
    expect(result.reasons.some((r) => r.includes("agreement on empathy is weak"))).toBe(true);
    expect(result.reasons.some((r) => r.includes("Capped at moderate"))).toBe(true);
  });

  it("caps when kappa is weak even if mean disagreement looks small", () => {
    const result = confidenceFor(
      strongInput({
        // rubricReliability prefers kappa, so this alone cannot cap the level.
        rubricReliability: 0.9,
        behaviourReliability: reliability({ cohenKappa: 0.2, meanAbsDisagreement: 0.05, weightedAgreement: 0.9 }),
      }),
    );
    expect(result.level).toBe("moderate");
  });

  it("does not fall further than moderate — the cap is a ceiling, not a downgrade", () => {
    const result = confidenceFor(strongInput({ behaviourReliability: reliability() }));
    expect(result.level).not.toBe("low");
    expect(result.level).not.toBe("insufficient evidence");
  });
});

describe("strong human agreement still allows high confidence", () => {
  it("returns high when raters agree on the behaviour", () => {
    const result = confidenceFor(
      strongInput({
        behaviourReliability: reliability({
          cohenKappa: 0.75,
          exactAgreement: 0.88,
          weightedAgreement: 0.92,
          meanAbsDisagreement: 0.08,
          verdict: "reliable — use as reference",
        }),
      }),
    );
    expect(result.level).toBe("high");
    expect(result.reasons.some((r) => r.includes("agreement on empathy is weak"))).toBe(false);
  });

  it("returns high when no behaviour reliability has been measured", () => {
    const result = confidenceFor(strongInput({ behaviourReliability: null }));
    expect(result.level).toBe("high");
  });
});
