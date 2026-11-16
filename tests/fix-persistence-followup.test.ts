import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// ---------------------------------------------------------------------------
// Store-level regressions that are hard to exercise without a browser: a
// failed load must never look like a fresh install, and "Delete everything"
// must clear the day-scoped state that lives outside IndexedDB.
// ---------------------------------------------------------------------------

const store = readFileSync(join(process.cwd(), "src/state/store.tsx"), "utf8");

describe("recovery state", () => {
  it("does not send a failed load into onboarding, which would clear the log", () => {
    expect(store).toMatch(/needsOnboarding:\s*ready && user === null && !loadError/);
  });

  it("guards duplicate completion of the same attempt", () => {
    expect(store).toMatch(/completionRef\.current\.has\(attemptId\)/);
    expect(store).toMatch(/completionRef\.current\.add\(attemptId\)/);
    expect(store).toMatch(/completionRef\.current\.delete\(attemptId\)/);
  });

  it("clears in-memory day state when data is wiped", () => {
    for (const call of [
      "setFocusOverride(null)",
      "setTodayContextState(null)",
      "setJustUnlocked([])",
      "setLoadError(null)",
    ]) {
      expect(store, `wipeData must call ${call}`).toContain(call);
    }
  });
});
