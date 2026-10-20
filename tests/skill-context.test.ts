import { describe, expect, it } from "vitest";
import { skillContextMap, skillContextRow } from "@/domain/skill-context";
import type { UpcomingSituation } from "@/domain/preparation";
import type { TrainingContext } from "@/domain/types";

// ---------------------------------------------------------------------------
// Skill x Context: the question a single mastery number cannot answer.
//
// The load-bearing property of this module is that it refuses to claim more than
// the data supports. `Challenge.contexts` is a permission list — most challenges
// carry every room, because "ask one open question" is valid anywhere — so
// reading it as evidence would credit six rooms from one attempt. These tests
// pin the narrow, honest source: prepared situations, which name one definite
// room, resolve to an outcome, and are the only real-world records that carry
// their context.
// ---------------------------------------------------------------------------

function situation(overrides: Partial<UpcomingSituation> & { id: string }): UpcomingSituation {
  return {
    userId: "u",
    description: "a presentation",
    happensOn: "2026-03-02",
    context: "work" as TrainingContext,
    skillIds: ["conf.groups"],
    createdAt: "2026-03-01T09:00:00.000Z",
    resolvedAt: "2026-03-02T18:00:00.000Z",
    outcome: { usedTheSkills: "yes", difficulty: 2, notes: "", recordedAt: "2026-03-02T18:00:00.000Z" },
    ...overrides,
  };
}

describe("skill x context evidence", () => {
  it("reports a room as untested when nothing has been recorded there", () => {
    const row = skillContextRow("conf.groups", [], ["work"]);
    // Nothing recorded at all means no row: an empty map must not invent a row
    // of "not tested" for a skill the user has never taken anywhere.
    expect(row).toBeNull();
  });

  it("treats one landing as a first signal, not as holding", () => {
    // A behaviour seen once has been shown to be possible, not to hold. This is
    // the same bar `mapStatus` uses, so "holding" means one thing product-wide.
    const rows = skillContextMap([situation({ id: "s1" })], ["work"]);
    const row = rows.find((item) => item.skillId === "conf.groups");
    const work = row?.contexts.find((item) => item.context === "work");
    expect(work?.status).toBe("first-signal");
    expect(work?.held).toBe(1);
    expect(row?.holdingIn).toEqual([]);
  });

  it("calls a room holding after two landings out of two", () => {
    const rows = skillContextMap(
      [situation({ id: "s1" }), situation({ id: "s2", happensOn: "2026-03-09" })],
      ["work"],
    );
    const work = rows[0]?.contexts.find((item) => item.context === "work");
    expect(work?.status).toBe("holding");
    expect(work?.opportunities).toBe(2);
    expect(rows[0]?.holdingIn).toEqual(["Work"]);
  });

  it("calls a room mixed when it landed only sometimes", () => {
    const rows = skillContextMap(
      [
        situation({ id: "s1" }),
        situation({
          id: "s2",
          happensOn: "2026-03-09",
          outcome: { usedTheSkills: "no", difficulty: 4, notes: "", recordedAt: "2026-03-09T18:00:00.000Z" },
        }),
      ],
      ["work"],
    );
    const work = rows[0]?.contexts.find((item) => item.context === "work");
    expect(work?.status).toBe("mixed");
    expect(work?.detail).toMatch(/mixed/i);
  });

  it("never counts a situation that has not been resolved", () => {
    // A plan is not evidence. Without this, describing a situation in advance
    // would credit the user with having done it.
    const rows = skillContextMap(
      [situation({ id: "s1", resolvedAt: undefined, outcome: undefined })],
      ["work"],
    );
    expect(rows).toEqual([]);
  });

  it("never counts a report that the moment never came up as a landing", () => {
    // Same rule as everywhere else: "no opportunity" is silence about the world,
    // not success. It shows as tested-but-not-held, which is the honest reading.
    const rows = skillContextMap(
      [
        situation({
          id: "s1",
          outcome: { usedTheSkills: "no", difficulty: 2, notes: "", recordedAt: "2026-03-02T18:00:00.000Z" },
        }),
      ],
      ["work"],
    );
    const work = rows[0]?.contexts.find((item) => item.context === "work");
    expect(work?.held).toBe(0);
    expect(work?.status).toBe("mixed");
  });

  it("requires a difficulty rating before crediting a landing", () => {
    // A one-tap "I did it" cannot distinguish a moment that landed from one the
    // user got through by the skin of their teeth, so it is not a landing.
    const rows = skillContextMap(
      [
        situation({
          id: "s1",
          outcome: { usedTheSkills: "yes", notes: "", recordedAt: "2026-03-02T18:00:00.000Z" },
        }),
      ],
      ["work"],
    );
    expect(rows[0]?.contexts.find((item) => item.context === "work")?.held).toBe(0);
  });

  it("shows the rooms the user said matter even with no evidence there", () => {
    // This is the whole value of the map: "holding in Work, never tried in
    // Family" is the actionable sentence, and it only exists because an
    // untested room the user named is reported as untested.
    const rows = skillContextMap([situation({ id: "s1" })], ["work", "family"]);
    const row = rows[0];
    expect(row?.holdingIn).toEqual([]);
    expect(row?.untestedWhereItMatters).toEqual(["Family"]);
    expect(row?.summary).toContain("never tried in Family");
  });

  it("does not pad the map with rooms the user never mentioned", () => {
    const rows = skillContextMap([situation({ id: "s1" })], ["work"]);
    const contexts = rows[0]?.contexts.map((item) => item.context) ?? [];
    expect(contexts).toEqual(["work"]);
  });

  it("lists tested rooms before untested ones", () => {
    const rows = skillContextMap([situation({ id: "s1", context: "family" })], ["work", "family"]);
    const contexts = rows[0]?.contexts.map((item) => item.context) ?? [];
    expect(contexts[0]).toBe("family");
    expect(contexts).toContain("work");
  });

  it("attributes a situation to every skill its description named", () => {
    const rows = skillContextMap([situation({ id: "s1", skillIds: ["conf.groups", "conv.start"] })], ["work"]);
    const ids = rows.map((row) => row.skillId).sort();
    expect(ids).toEqual(["conf.groups", "conv.start"]);
  });

  it("keeps each skill's rooms separate", () => {
    const rows = skillContextMap(
      [
        situation({ id: "s1", skillIds: ["conf.groups"], context: "work" }),
        situation({ id: "s2", skillIds: ["conv.start"], context: "social", happensOn: "2026-03-09" }),
      ],
      [],
    );
    const groups = rows.find((row) => row.skillId === "conf.groups");
    const start = rows.find((row) => row.skillId === "conv.start");
    expect(groups?.contexts.map((item) => item.context)).toEqual(["work"]);
    expect(start?.contexts.map((item) => item.context)).toEqual(["social"]);
  });
});
