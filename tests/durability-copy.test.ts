import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DURABILITY_GAP_DAYS } from "../src/domain/independence";

// ---------------------------------------------------------------------------
// The durability window is a policy decision, not a copy decision.
//
// `DURABILITY_GAP_DAYS` decides when a skill stops counting as self-sustaining
// (independence.ts:385) and when the retention check comes due (independence.ts
// :353). The Progress page told the user how long that was — in words, to a
// person deciding whether to trust the claim.
//
// It had its own copy of the number: a literal 56 in a template string. The two
// could drift, and if they did the app would tell a user "still holding after
// 8 weeks" while quietly judging them on a different window. That is the
// failure this test exists to prevent: not a wrong number, but two numbers.
// ---------------------------------------------------------------------------

// Normalised because the checkout is CRLF on Windows; asserting on
// whitespace-sensitive exact strings would make this pass or fail on the
// platform rather than on the copy.
const source = readFileSync(
  join(process.cwd(), "src", "app", "progress", "page.tsx"),
  "utf8",
).replace(/\r\n/g, "\n");

describe("the durability window is read from the policy, not restated in copy", () => {
  it("is wired to the constant", () => {
    expect(source).toContain("DURABILITY_GAP_DAYS / 7");
  });

  it("carries no second copy of the window", () => {
    // The literal the page used to carry. If the policy changes and this
    // string is still here, the copy is describing a window the app no
    // longer uses.
    expect(source).not.toMatch(/\b56\s*\/\s*7\b/);
  });

  it("says the same number the policy uses", () => {
    // A guard on the guard: the constant is currently 56 days, which reads as
    // 8 weeks. If the policy ever moves to a window that is not a whole number
    // of weeks, the copy has to say something other than a rounded week count,
    // and this test is where that gets noticed.
    expect(DURABILITY_GAP_DAYS % 7).toBe(0);
  });
});
