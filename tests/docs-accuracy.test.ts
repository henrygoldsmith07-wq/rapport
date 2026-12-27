import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// ---------------------------------------------------------------------------
// Architecture doc accuracy.
//
// The Known limits section is what a reader trusts for what the app does not
// do. It drifted once: it still described sync as whole-blob last-writer-wins
// long after the event-level merge shipped (src/data/sync.ts, mergeImport).
// Pin the claim to the code so it cannot drift back quietly.
// ---------------------------------------------------------------------------

const ARCHITECTURE = readFileSync(join(process.cwd(), "docs", "architecture.md"), "utf8");

describe("architecture doc matches the shipped sync merge", () => {
  it("does not describe sync as whole-blob last-writer-wins", () => {
    expect(ARCHITECTURE).not.toMatch(/last-writer-wins on the whole blob/i);
    expect(ARCHITECTURE).not.toMatch(/no field-level merge/i);
  });

  it("describes the event-level merge, tombstones and ciphertext-only server", () => {
    expect(ARCHITECTURE).toMatch(/event level/i);
    expect(ARCHITECTURE).toMatch(/tombstone/i);
    expect(ARCHITECTURE).toMatch(/ciphertext/i);
  });
});
