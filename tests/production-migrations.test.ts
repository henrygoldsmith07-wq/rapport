import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import * as repo from "@/data/repository";

const NOW = "2026-08-20T09:00:00.000Z";

const STORES = [
  "goals", "simulations", "evaluations", "attempts", "reflections",
  "sessions", "experiments", "observations", "reviews", "achievements",
];

async function freshDatabase(): Promise<void> {
  await repo.resetConnection();
  await new Promise<void>((resolve) => {
    const request = indexedDB.deleteDatabase("rapport");
    request.onsuccess = () => resolve();
    request.onerror = () => resolve();
    request.onblocked = () => resolve();
  });
}

describe("IndexedDB migration", () => {
  beforeEach(freshDatabase);
  it("probe", async () => { const p = await repo.getPreference(); expect(p.userId).toBe("local"); });

  it("exposes every object store through normal reads after first open", async () => {
    await repo.getPreference();
    for (const store of STORES) {
      await expect(repo.all(store as never)).resolves.toBeDefined();
    }
  });

  it("fills preference fields added after an older build saved its settings", async () => {
    await repo.putMeta("preference", { userId: "local", intensity: "steady" } as never);
    await repo.resetConnection();
    const preference = await repo.getPreference();
    expect(preference.transcriptRetentionDays).toBe(0);
    expect(preference.retentionDays).toBe(0);
    expect(preference.syncEnabled).toBe(false);
    expect(preference.sessionMinutes).toBe(10);
  });

  it("accepts a sync payload without tombstones (older sender)", async () => {
    await repo.appendEvent(
      { kind: "challenge-attempted", at: NOW, attemptId: "a1", skillId: "conv.follow-up", outcome: "yes", difficulty: 3, performance: 0.8, reliability: 0.9 },
      NOW,
    );
    const exported = await repo.exportAll(NOW);
    await freshDatabase();
    await repo.mergeImport({ snapshot: exported.snapshot, events: exported.events }, NOW);
    expect(await repo.allEvents()).toHaveLength(1);
  });

  it("applies tombstones carried by newer senders", async () => {
    await repo.appendEvent(
      { kind: "challenge-attempted", at: NOW, attemptId: "a1", skillId: "conv.follow-up", outcome: "yes", difficulty: 3, performance: 0.8, reliability: 0.9 },
      NOW,
    );
    const exported = await repo.exportAll(NOW);
    await freshDatabase();
    await repo.mergeImport(
      {
        snapshot: exported.snapshot,
        events: exported.events,
        tombstones: [{ collection: "reflections", id: "gone", deletedAt: NOW }],
      },
      NOW,
    );
    expect((await repo.allEvents()).length).toBeGreaterThan(0);
    expect(await repo.all("reflections")).toHaveLength(0);
  });
});
