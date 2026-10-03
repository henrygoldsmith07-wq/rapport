import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import * as repo from "@/data/repository";
import { recomputeStates } from "@/domain/events";
import type { DomainEvent } from "@/domain/events";

const NOW = "2026-03-20T09:00:00.000Z";
const event: DomainEvent = {
  kind: "challenge-attempted",
  at: "2026-03-18T09:00:00.000Z",
  attemptId: "retention-a1",
  skillId: "conv.follow-up",
  outcome: "yes",
  difficulty: 3,
  performance: 0.8,
  reliability: 0.9,
};

async function freshDatabase() {
  await repo.resetConnection();
  await new Promise<void>((resolve) => {
    const request = indexedDB.deleteDatabase("rapport");
    request.onsuccess = () => resolve();
    request.onerror = () => resolve();
    request.onblocked = () => resolve();
  });
}

describe("retention projection persistence", () => {
  beforeEach(freshDatabase);

  it("uses the selected synced retention model for the cached projection", async () => {
    await repo.appendEvent(event, NOW);
    const exported = await repo.exportAll(NOW);
    const learnedRetention = {
      halfLives: { "conv.follow-up": 2 },
      pooled: 2,
      fittedAt: "2026-03-20T08:45:00.000Z",
    };

    await repo.mergeImport({
      snapshot: exported.snapshot,
      events: exported.events,
      meta: { dismissedInsightIds: [], evaluatorCapabilities: {}, learnedRetention },
    }, NOW);

    const expected = recomputeStates("local", exported.events, NOW, {
      halfLives: learnedRetention.halfLives,
    }).find((state) => state.skillId === "conv.follow-up");
    const actual = (await repo.getSkillStates(NOW)).find(
      (state) => state.skillId === "conv.follow-up",
    );

    expect(await repo.getLearnedRetentionMeta()).toEqual(learnedRetention);
    expect(actual?.mastery).toBeCloseTo(expected?.mastery ?? -1, 10);
  });

  it("uses backup retention metadata when rebuilding an explicit restore", async () => {
    await repo.appendEvent(event, NOW);
    const exported = await repo.exportAll(NOW);
    const learnedRetention = {
      halfLives: { "conv.follow-up": 2 },
      pooled: 2,
      fittedAt: "2026-03-20T08:45:00.000Z",
    };
    const payload = {
      snapshot: exported.snapshot,
      events: exported.events,
      meta: { dismissedInsightIds: [], evaluatorCapabilities: {}, learnedRetention },
    };

    await freshDatabase();
    await repo.importAll(payload, NOW);

    const expected = recomputeStates("local", payload.events, NOW, {
      halfLives: learnedRetention.halfLives,
    }).find((state) => state.skillId === "conv.follow-up");
    const actual = (await repo.getSkillStates(NOW)).find(
      (state) => state.skillId === "conv.follow-up",
    );

    expect(await repo.getLearnedRetentionMeta()).toEqual(learnedRetention);
    expect(actual?.mastery).toBeCloseTo(expected?.mastery ?? -1, 10);
  });
});
