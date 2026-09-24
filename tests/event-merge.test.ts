import { describe, expect, it } from "vitest";
import { mergeEventLogs, mergeWithTombstones, type DeletionTombstone } from "@/domain/event-merge";
import type { DomainEvent } from "@/domain/events";

function sim(at: string, score: number): DomainEvent {
  return {
    kind: "simulation-evaluated",
    at,
    simulationId: `sim-${at}-${score}`,
    skillIds: ["conv.follow-up"],
    performance: score,
    difficulty: 3,
    reliability: 0.8,
    behaviours: [],
  };
}

describe("mergeEventLogs", () => {
  it("is commutative and preserves every event from both sides", () => {
    const a = [sim("2026-01-01T09:00:00Z", 0.6), sim("2026-01-03T09:00:00Z", 0.7)];
    const b = [sim("2026-01-02T09:00:00Z", 0.8), sim("2026-01-04T09:00:00Z", 0.9)];
    const ab = mergeEventLogs(a, b).merged;
    const ba = mergeEventLogs(b, a).merged;
    expect(ab.map((e) => e.at)).toEqual(ba.map((e) => e.at));
    expect(ab).toHaveLength(4);
    // Deterministic order by `at`.
    expect(ab.map((e) => e.at)).toEqual([...ab.map((e) => e.at)].sort());
  });

  it("is idempotent — re-importing the same log changes nothing", () => {
    const log = [sim("2026-01-01T09:00:00Z", 0.6)];
    const once = mergeEventLogs(log, log);
    expect(once.merged).toHaveLength(1);
    expect(once.addedFromB).toBe(0);
  });

  it("reports how many events each side contributed", () => {
    const a = [sim("2026-01-01T09:00:00Z", 0.5), sim("2026-01-05T09:00:00Z", 0.5)];
    const b = [sim("2026-01-02T09:00:00Z", 0.7)];
    const result = mergeEventLogs(a, b);
    expect(result.addedFromB).toBe(1);
    expect(result.addedFromA).toBe(2);
  });
});

describe("mergeWithTombstones", () => {
  interface Item { id: string; updatedAt: string }

  it("drops items deleted remotely after their last edit", () => {
    const local = [{ id: "r1", updatedAt: "2026-06-01" }];
    const remote: Item[] = [];
    const tombs: DeletionTombstone[] = [{ collection: "reflections", id: "r1", deletedAt: "2026-06-15" }];
    const merged = mergeWithTombstones(local, remote, (i) => i.updatedAt, tombs);
    expect(merged).toHaveLength(0);
  });

  it("keeps an item edited after the remote deletion (edit wins)", () => {
    const local = [{ id: "r1", updatedAt: "2026-07-01" }];
    const remote: Item[] = [];
    const tombs: DeletionTombstone[] = [{ collection: "reflections", id: "r1", deletedAt: "2026-06-15" }];
    expect(mergeWithTombstones(local, remote, (i) => i.updatedAt, tombs)).toHaveLength(1);
  });

  it("lets a newer tombstone win even when both devices still contain the item", () => {
    const local = [{ id: "r1", updatedAt: "2026-06-01" }];
    const remote = [{ id: "r1", updatedAt: "2026-06-10" }];
    const tombs: DeletionTombstone[] = [
      { collection: "reflections", id: "r1", deletedAt: "2026-06-20" },
    ];
    expect(mergeWithTombstones(local, remote, (item) => item.updatedAt, tombs)).toEqual([]);
  });

  it("takes the newer of local/remote when both exist", () => {
    const local = [{ id: "x", updatedAt: "2026-06-10" }];
    const remote = [{ id: "x", updatedAt: "2026-06-20" }];
    expect(mergeWithTombstones(local, remote, (i) => i.updatedAt, [])[0]?.updatedAt).toBe("2026-06-20");
    expect(mergeWithTombstones(remote, local, (i) => i.updatedAt, [])[0]?.updatedAt).toBe("2026-06-20");
  });
});
