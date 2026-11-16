import { describe, expect, it } from "vitest";
import { applyEnrichment } from "@/components/scenario-enrichment";
import type { SimulationScenario } from "@/domain/types";

// ---------------------------------------------------------------------------
// Merging a model's personalisation onto an authored scenario.
//
// The whole risk of this feature is a model reply quietly changing the practice
// into an easier one, or restructuring the scene. The authored scenario owns
// the skills, the objective, the criteria, the communication styles and the
// openness/reciprocity numbers; the reply owns names, roles and facts. These
// tests pin that split, because a regression here changes what the user
// practises rather than what they read.
// ---------------------------------------------------------------------------

function scenario(overrides: Partial<SimulationScenario> = {}): SimulationScenario {
  return {
    id: "sc.user.abc",
    title: "A hard conversation with my sister",
    context: "A hard conversation with my sister. A colleague asks you to take on a piece of work.",
    skillIds: ["asrt.no"],
    objective: "Practise declining: say no once, plainly.",
    difficulty: 4,
    characters: [
      {
        id: "ch.jo",
        name: "Jo",
        style: "direct",
        role: "a colleague",
        background: ["I've been here two years."],
        interests: ["cycling"],
        openness: 0.35,
        reciprocity: 0.4,
      },
      {
        id: "ch.sam",
        name: "Sam",
        style: "quiet",
        role: "someone on the team",
        background: ["I moved from Bristol."],
        interests: ["running"],
        openness: 0.2,
        reciprocity: 0.55,
      },
    ],
    branches: ["the request", "the push-back"],
    evaluationCriteria: ["assertiveness", "clarity", "empathy"],
    authoredBy: "user",
    ...overrides,
  };
}

const reply = {
  title: "Telling your sister you can't help this weekend",
  context: "Your sister has asked for help moving house for the third weekend running.",
  characters: [
    { name: "Ruth", role: "your sister", background: ["I've just split up with my partner."], interests: ["gardening"] },
    { name: "Tom", role: "your brother-in-law", background: ["I drive a van for work."], interests: [] },
  ],
};

describe("applying a model's personalisation", () => {
  it("takes the names, roles and facts from the reply", () => {
    const next = applyEnrichment(scenario(), reply);
    expect(next.title).toBe("Telling your sister you can't help this weekend");
    expect(next.context).toContain("moving house");
    expect(next.characters.map((c) => c.name)).toEqual(["Ruth", "Tom"]);
    expect(next.characters[0]!.role).toBe("your sister");
    expect(next.characters[0]!.background).toEqual(["I've just split up with my partner."]);
  });

  it("keeps the communication styles the builder chose", () => {
    const next = applyEnrichment(scenario(), reply);
    expect(next.characters.map((c) => c.style)).toEqual(["direct", "quiet"]);
  });

  it("keeps the authored openness and reciprocity, so the practice cannot be made easier", () => {
    const next = applyEnrichment(scenario(), reply);
    expect(next.characters[0]!.openness).toBe(0.35);
    expect(next.characters[0]!.reciprocity).toBe(0.4);
    expect(next.characters[1]!.openness).toBe(0.2);
    expect(next.characters[1]!.reciprocity).toBe(0.55);
  });

  it("never changes the skills, objective, criteria or difficulty", () => {
    const before = scenario();
    const next = applyEnrichment(before, reply);
    expect(next.skillIds).toEqual(before.skillIds);
    expect(next.objective).toBe(before.objective);
    expect(next.evaluationCriteria).toEqual(before.evaluationCriteria);
    expect(next.difficulty).toBe(before.difficulty);
    expect(next.id).toBe(before.id);
  });

  it("keeps the scenario in the user's library rather than reattributing it", () => {
    // The badge and the delete button both key off this. A scenario the user
    // described must not stop being theirs because a model typed a sentence.
    expect(applyEnrichment(scenario(), reply).authoredBy).toBe("user");
  });

  it("cannot grow or shrink the scene: the authored character count wins", () => {
    const three = { ...reply, characters: [...reply.characters, { name: "Ali", role: "a neighbour", background: ["I live next door."], interests: [] }] };
    expect(applyEnrichment(scenario(), three).characters).toHaveLength(2);

    const one = { ...reply, characters: [reply.characters[0]!] };
    const shrunk = applyEnrichment(scenario(), one);
    expect(shrunk.characters).toHaveLength(2);
    // The character the reply omitted keeps its authored fields, so the scene
    // structure and the difficulty that comes from it are unchanged.
    expect(shrunk.characters[1]).toEqual(scenario().characters[1]);
  });

  it("falls back to the authored interests when the reply offers none", () => {
    const next = applyEnrichment(scenario(), reply);
    // Tom's interests are empty in the reply, so his template's are kept.
    expect(next.characters[1]!.interests).toEqual(["running"]);
    // Ruth's are supplied, so they win.
    expect(next.characters[0]!.interests).toEqual(["gardening"]);
  });

  it("keeps facts about a character tied to that character's own slot", () => {
    // Enrichment replaces people one-for-one in order. If that ever changed, a
    // background fact would attach to the wrong person mid-conversation.
    const next = applyEnrichment(scenario(), reply);
    expect(next.characters[1]!.name).toBe("Tom");
    expect(next.characters[1]!.background).toEqual(["I drive a van for work."]);
  });

  it("keeps the authored characters if a reply somehow carries none", () => {
    const before = scenario();
    const next = applyEnrichment(before, { ...reply, characters: [] });
    expect(next.characters).toEqual(before.characters);
  });

  it("does not mutate the scenario it was given", () => {
    const before = scenario();
    const snapshot = JSON.stringify(before);
    applyEnrichment(before, reply);
    expect(JSON.stringify(before)).toBe(snapshot);
  });
});