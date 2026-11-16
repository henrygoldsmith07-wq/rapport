import { describe, expect, it } from "vitest";
import { assessSufficiency, SUFFICIENCY_MIN_ITEMS, SUFFICIENCY_MIN_RATERS } from "@/domain/evidence-sufficiency";
import { emptyHumanEvidence } from "@/domain/human-evidence";
import type {
  HumanBehaviourLabel,
  HumanEvidenceItem,
  HumanEvidenceState,
  HumanRating,
  HumanRater,
} from "@/domain/human-evidence";
import { BEHAVIOUR_KEYS, type BehaviourKey } from "@/domain/types";

// ---------------------------------------------------------------------------
// The sufficiency gate.
//
// The product's most dangerous failure mode is not a wrong number — it is a
// number that looks like evidence while every label behind it came from the
// same software being evaluated. These tests pin that down from both sides:
// the corpus cannot be made to look sufficient by inflating things that are not
// real evidence, and it does become sufficient when real evidence arrives.
// ---------------------------------------------------------------------------

const NOW = "2026-06-01T12:00:00.000Z";

function rater(id: string): HumanRater {
  return { id, displayName: id, role: "rater" as const, createdAt: NOW, active: true };
}

function label(behaviour: BehaviourKey): HumanBehaviourLabel {
  return { key: behaviour, decision: "present", score: 0.6, confidence: 3, evidence: ["observed once"] };
}

function item(id: string, overrides: Partial<HumanEvidenceItem> = {}): HumanEvidenceItem {
  return {
    id,
    title: id,
    kind: "real-world-challenge",
    source: "researcher-entered",
    occurredAt: NOW,
    skillIds: [],
    systemScores: [],
    ...overrides,
  };
}

function rating(id: string, itemId: string, raterId: string, behaviours: BehaviourKey[]): HumanRating {
  return {
    id,
    itemId,
    raterId,
    ratedAt: NOW,
    labels: behaviours.map(label),
    status: "independent",
  };
}

function state(overrides: Partial<HumanEvidenceState>): HumanEvidenceState {
  return { ...emptyHumanEvidence(), ...overrides };
}

/** A corpus that clears every floor: 50 real conversations, two raters each. */
function sufficientState(): HumanEvidenceState {
  const behaviours: BehaviourKey[] = [...BEHAVIOUR_KEYS];
  const items = Array.from({ length: SUFFICIENCY_MIN_ITEMS }, (_, i) => item("item." + String(i)));
  const ratings = items.flatMap((entry, i) => [
    rating("r.a" + String(i), entry.id, "rater.a", behaviours),
    rating("r.b" + String(i), entry.id, "rater.b", behaviours),
  ]);
  return state({ raters: [rater("rater.a"), rater("rater.b")], items, ratings });
}

describe("evidence sufficiency", () => {
  it("reports no corpus when nothing real exists", () => {
    const result = assessSufficiency(state({}));
    expect(result.verdict).toBe("no-corpus");
    expect(result.headline).toMatch(/no real human evidence/i);
    expect(result.forbidden).toMatch(/may not describe its scores as accurate/i);
  });

  it("does not count simulation evaluations towards the real corpus floor", () => {
    // The app grading its own output is not a person checking its work.
    const items = Array.from({ length: SUFFICIENCY_MIN_ITEMS + 10 }, (_, i) =>
      item("sim." + String(i), { kind: "simulation-evaluation", source: "local-evaluation" }),
    );
    const result = assessSufficiency(state({ items }));
    expect(result.items).toBe(0);
    expect(result.verdict).toBe("no-corpus");
  });

  it("does not let ratings on simulation items supply human evidence", () => {
    const items = Array.from({ length: SUFFICIENCY_MIN_ITEMS }, (_, i) =>
      item("sim." + String(i), { kind: "simulation-evaluation", source: "local-evaluation" }),
    );
    const ratings = items.flatMap((entry, i) => [
      rating("r.a" + String(i), entry.id, "rater.a", [...BEHAVIOUR_KEYS]),
      rating("r.b" + String(i), entry.id, "rater.b", [...BEHAVIOUR_KEYS]),
    ]);
    const result = assessSufficiency(state({ raters: [rater("rater.a"), rater("rater.b")], items, ratings }));
    expect(result.items).toBe(0);
    expect(result.raters).toBe(0);
    expect(result.behavioursWithEvidence).toBe(0);
    expect(result.perBehaviour.every((row) => !row.adequate)).toBe(true);
    expect(result.permitted).not.toMatch(/may quote per-behaviour agreement/);
  });

  it("reads the progress meter from the bottleneck, not the strongest dimension", () => {
    const items = Array.from({ length: SUFFICIENCY_MIN_ITEMS }, (_, i) => item("real." + String(i)));
    const unrated = assessSufficiency(state({ items }));
    expect(unrated.verdict).toBe("unrated");
    expect(unrated.progress).toBe(0);
    expect(assessSufficiency(sufficientState()).progress).toBe(1);
  });

  it("counts donated transcripts as real conversations", () => {
    const items = Array.from({ length: SUFFICIENCY_MIN_ITEMS }, (_, i) =>
      item("d." + String(i), { kind: "simulation-evaluation", source: "donated-transcript" }),
    );
    expect(assessSufficiency(state({ items })).items).toBe(SUFFICIENCY_MIN_ITEMS);
  });

  it("reports unrated when items exist but nobody has judged them", () => {
    const result = assessSufficiency(state({ items: [item("item.0")] }));
    expect(result.verdict).toBe("unrated");
    expect(result.ratings).toBe(0);
    expect(result.forbidden).toMatch(/at least 2 independent raters/);
  });

  it("names the shortfalls instead of collapsing to a disclaimer", () => {
    const result = assessSufficiency(
      state({ items: [item("item.0")], raters: [rater("rater.a")], ratings: [rating("r.1", "item.0", "rater.a", ["assertiveness"])] }),
    );
    expect(result.verdict).toBe("insufficient");
    expect(result.gaps.length).toBeGreaterThan(0);
    expect(result.gaps.some((gap) => gap.label === "Real conversations")).toBe(true);
    expect(result.gaps.some((gap) => gap.label === "Independent raters")).toBe(true);
    expect(result.gaps.every((gap) => gap.need > gap.have)).toBe(true);
  });

  it("is not satisfied by one rater rating many items", () => {
    const items = Array.from({ length: SUFFICIENCY_MIN_ITEMS + 10 }, (_, i) => item("item." + String(i)));
    const ratings = items.map((entry, i) => rating("r." + String(i), entry.id, "rater.a", ["assertiveness"]));
    const result = assessSufficiency(state({ items, ratings, raters: [rater("rater.a")] }));
    expect(result.raters).toBe(1);
    expect(result.verdict).toBe("insufficient");
    expect(result.gaps.some((gap) => gap.label === "Independent raters")).toBe(true);
  });

  it("is not satisfied by one rater rating the same item repeatedly", () => {
    const items = Array.from({ length: SUFFICIENCY_MIN_ITEMS }, (_, i) => item("item." + String(i)));
    const ratings = items.flatMap((entry, i) => [
      rating("r.a" + String(i), entry.id, "rater.a", ["assertiveness"]),
      rating("r.b" + String(i), entry.id, "rater.a", ["assertiveness"]),
    ]);
    const result = assessSufficiency(state({ items, ratings, raters: [rater("rater.a")] }));
    const row = result.perBehaviour.find((entry) => entry.behaviour === "assertiveness");
    expect(row?.ratings).toBeGreaterThan(SUFFICIENCY_MIN_ITEMS);
    expect(row?.raters).toBe(1);
    expect(row?.adequate).toBe(false);
  });

  it("ignores excluded ratings", () => {
    const items = Array.from({ length: SUFFICIENCY_MIN_ITEMS }, (_, i) => item("item." + String(i)));
    const ratings = items.map(
      (entry, i) => ({ ...rating("r." + String(i), entry.id, "rater.a", ["assertiveness"]), status: "excluded" as const }),
    );
    const result = assessSufficiency(state({ items, ratings, raters: [rater("rater.a")] }));
    expect(result.ratings).toBe(0);
    expect(result.verdict).toBe("unrated");
  });

  it("becomes sufficient once real independent evidence exists", () => {
    const result = assessSufficiency(sufficientState());
    expect(result.items).toBe(SUFFICIENCY_MIN_ITEMS);
    expect(result.raters).toBe(SUFFICIENCY_MIN_RATERS);
    expect(result.behavioursWithEvidence).toBe(BEHAVIOUR_KEYS.length);
    expect(result.verdict).toBe("sufficient");
  });

  it("still refuses to call agreement validity when sufficient", () => {
    const result = assessSufficiency(sufficientState());
    expect(result.forbidden).toMatch(/agreement still is not proof of validity/i);
  });

  it("lists behaviours nobody has judged", () => {
    const partial = assessSufficiency(state({
      items: Array.from({ length: SUFFICIENCY_MIN_ITEMS }, (_, i) => item("i." + String(i))),
      raters: [rater("rater.a"), rater("rater.b")],
      ratings: Array.from({ length: SUFFICIENCY_MIN_ITEMS }, (_, i) => [
        rating("a." + String(i), "i." + String(i), "rater.a", ["assertiveness"]),
        rating("b." + String(i), "i." + String(i), "rater.b", ["assertiveness"]),
      ]).flat(),
    }));
    expect(partial.unratedBehaviours).toContain("listening");
    expect(partial.unratedBehaviours).not.toContain("assertiveness");
    // Whole rubric is required before "sufficient", so partial coverage is not.
    expect(partial.verdict).toBe("insufficient");
  });

  it("keeps progress inside its bounds", () => {
    for (const input of [state({}), sufficientState()]) {
      const result = assessSufficiency(input);
      expect(result.progress).toBeGreaterThanOrEqual(0);
      expect(result.progress).toBeLessThanOrEqual(1);
    }
  });

  it("states what would make each inadequate behaviour adequate", () => {
    const result = assessSufficiency(sufficientState());
    const inadequate = result.perBehaviour.filter((row) => !row.adequate);
    // With full coverage every behaviour is adequate and needs no next step.
    expect(inadequate).toHaveLength(0);
    for (const row of result.perBehaviour) {
      expect(row.next, row.behaviour).toBe("");
    }
    // When a behaviour is short, it must say what is short.
    const short = assessSufficiency(state({ items: [item("i.0")], raters: [rater("r.a")], ratings: [rating("x", "i.0", "r.a", ["listening"])] }));
    for (const row of short.perBehaviour.filter((entry) => !entry.adequate)) {
      expect(row.next.length, row.behaviour).toBeGreaterThan(0);
    }
  });

  it("honours caller-supplied floors without changing the verdict shape", () => {
    const result = assessSufficiency(sufficientState(), { minItems: 5, minRaters: 1, minRatingsPerBehaviour: 1 });
    expect(result.verdict).toBe("sufficient");
    expect(result.gaps).toEqual([]);
  });
});
