import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import * as repo from "@/data/repository";

const NOW = "2026-03-20T09:00:00.000Z";

async function freshDatabase() {
  await repo.resetConnection();
  await new Promise<void>((resolve) => {
    const request = indexedDB.deleteDatabase("rapport");
    request.onsuccess = () => resolve();
    request.onerror = () => resolve();
    request.onblocked = () => resolve();
  });
}

describe("fresh-device preference sync", () => {
  beforeEach(freshDatabase);

  it("accepts the remote preference when this device has never stored one", async () => {
    const exported = await repo.exportAll(NOW);
    const remotePreference = {
      ...repo.DEFAULT_PREFERENCE,
      userId: "local",
      sessionMinutes: 20,
      retentionDays: 30,
      theme: "dark" as const,
      updatedAt: "2026-03-19T08:30:00.000Z",
    };

    await freshDatabase();
    await repo.mergeImport(
      {
        snapshot: { ...exported.snapshot, preference: remotePreference },
        events: exported.events,
      },
      NOW,
    );

    expect(await repo.getPreference()).toMatchObject({
      sessionMinutes: 20,
      retentionDays: 30,
      theme: "dark",
      updatedAt: remotePreference.updatedAt,
    });
  });
});
