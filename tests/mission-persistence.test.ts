import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import * as repo from "@/data/repository";
import {
  dueMissionCheckins,
  FOLLOW_UP_DAYS,
  logFollowUp,
  logLadder,
  missionStage,
  newMission,
  reconcileMissions,
} from "@/domain/real-world-mission";
import type { ChallengeAttempt } from "@/domain/types";

// ---------------------------------------------------------------------------
// The mission lifecycle must survive the boring realities: a reload, a device
// with older data, and a backup restore. A follow-up that vanishes on refresh
// is worse than no follow-up at all, because the user stops trusting the ones
// that remain.
// ---------------------------------------------------------------------------

const NOW = "2026-07-01T09:00:00.000Z";
const DAY = 86_400_000;
const daysAhead = (days: number) => new Date(Date.parse(NOW) + days * DAY).toISOString();

async function freshDatabase(): Promise<void> {
  await repo.resetConnection();
  await new Promise<void>((resolve) => {
    const request = indexedDB.deleteDatabase("rapport");
    request.onsuccess = () => resolve();
    request.onerror = () => resolve();
    request.onblocked = () => resolve();
  });
}

function attempt(id = "att-1"): ChallengeAttempt {
  return {
    id,
    userId: "local",
    challengeId: "gps.party",
    assignedAt: NOW,
    source: "social-gps",
    situationId: "party",
    challenge: {
      id: "gps.party",
      skillId: "conv.follow-up",
      behaviour: "followUpQuality",
      difficulty: 3,
      objective: "Ask one follow-up question about something they said.",
      context: "A party or dinner.",
      completionCriteria: ["Used a detail they shared"],
      reflectionPrompt: "",
      contexts: ["social"],
      generated: true,
    },
  };
}

describe("mission lifecycle persistence", () => {
  beforeEach(freshDatabase);

  it("survives a reload with its lifecycle intact", async () => {
    const a = attempt();
    await repo.put("attempts", a);
    const mission = logLadder(newMission(a, NOW), {
      done: true,
      theyResponded: "yes",
      naturalness: 4,
      unpromptedNextTime: "yes",
    }, NOW);
    await repo.put("missions", mission);

    // Reload: a fresh connection over the same database.
    await repo.resetConnection();

    const loaded = (await repo.all("missions")).find((item) => item.id === mission.id);
    expect(loaded).toBeDefined();
    expect(loaded?.ladder.done).toBe(true);
    expect(missionStage(loaded!, daysAhead(FOLLOW_UP_DAYS - 1))).toBe("follow-up-pending");
    expect(dueMissionCheckins([loaded!], daysAhead(FOLLOW_UP_DAYS))).toHaveLength(1);

    // Answering the follow-up survives another reload.
    const answered = logFollowUp(loaded!, "natural", daysAhead(FOLLOW_UP_DAYS));
    await repo.put("missions", answered);
    await repo.resetConnection();
    const again = (await repo.all("missions")).find((item) => item.id === mission.id);
    expect(again?.followUpAnswer).toBe("natural");
    expect(dueMissionCheckins([again!], daysAhead(FOLLOW_UP_DAYS + 1))).toHaveLength(0);
  });

  it("round-trips the whole lifecycle through a backup restore", async () => {
    const a = attempt();
    await repo.put("attempts", a);
    const mission = logLadder(newMission(a, NOW), {
      done: true,
      theyResponded: "yes",
      naturalness: 3,
      unpromptedNextTime: "not-yet",
    }, NOW);
    const answered = logFollowUp(mission, "effortful", daysAhead(FOLLOW_UP_DAYS));
    await repo.put("missions", answered);

    const exported = await repo.exportAll(NOW);
    expect(exported.snapshot.missions).toHaveLength(1);

    await freshDatabase();
    await repo.importAll(repo.parseImportPayload(exported), NOW);

    const restored = (await repo.all("missions")).find((item) => item.id === mission.id);
    expect(restored?.followUpAnswer).toBe("effortful");
    expect(restored?.ladder.theyResponded).toBe("yes");
    // The restored mission keeps its place in the schedule.
    expect(dueMissionCheckins([restored!], daysAhead(30))).toHaveLength(1);
  });

  it("accepts backups from before missions existed and backfills them", async () => {
    const a = attempt();
    await repo.put("attempts", a);
    const exported = await repo.exportAll(NOW);

    // A backup written by an older version has no missions collection at all.
    const legacy = {
      ...exported,
      snapshot: { ...exported.snapshot, missions: undefined as never },
    };
    await freshDatabase();
    await repo.importAll(repo.parseImportPayload(legacy), NOW);
    expect(await repo.all("missions")).toHaveLength(0);

    // Reconciliation derives the lifecycle from the attempt history.
    const reconciled = reconcileMissions(await repo.all("attempts"), [], [], NOW);
    expect(reconciled).toHaveLength(1);
    expect(reconciled[0]?.id).toBe(`mission:${a.id}`);
  });

  it("wipes missions with everything else", async () => {
    const a = attempt();
    await repo.put("attempts", a);
    await repo.put("missions", newMission(a, NOW));
    await repo.wipe();
    expect(await repo.all("missions")).toHaveLength(0);
  });
});
