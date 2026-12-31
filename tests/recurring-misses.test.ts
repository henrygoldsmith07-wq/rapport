import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";

describe("recurring miss check", () => {
  it("passes for the current tree", () => {
    const output = execFileSync(process.execPath, ["scripts/check-recurring-misses.mjs"], { encoding: "utf8" });
    expect(output).toContain("Recurring-miss check OK");
  });
});
