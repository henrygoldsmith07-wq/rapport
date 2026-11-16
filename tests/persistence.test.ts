import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import * as repo from "@/data/repository";
import { SCORING_MODEL_VERSION } from "@/domain/events";
import type { DomainEvent } from "@/domain/events";
import { emptyHumanEvidence } from "@/domain/human-evidence";
import { initialSkillState } from "@/domain/mastery";
import type { Reflection } from "@/domain/types";

const NOW = "2026-03-20T09:00:00.000Z";
const at = (daysAgo: number) => new Date(Date.parse(NOW) - daysAgo * 86_400_000).toISOString();

async function freshDatabase(): Promise<void> {
  await repo.resetConnection();
  await new Promise<void>((resolve) => {
    const request = indexedDB.deleteDatabase("rapport");
    request.onsuccess = () => resolve();
    request.onerror = () => resolve();
    request.onblocked = () => resolve();
  });
}

const evidenceEvent: DomainEvent = {
  kind: "challenge-attempted",
  at: at(2),
  attemptId: "a1",
  skillId: "conv.follow-up",
  outcome: "yes",
  difficulty: 3,
  performance: 0.8,
  reliability: 0.9,
};

describe("repository", () => {
  beforeEach(freshDatabase);

  it("starts private by default", async () => {
    const preference = await repo.getPreference();
    expect(preference.syncEnabled).toBe(false);
    expect(preference.aiMayReadReflections).toBe(false);
    expect(preference.allowModelTraining).toBe(false);
    expect(preference.retentionDays).toBe(0);
  });

  it("projects skill states from appended events", async () => {
    const states = await repo.appendEvent(evidenceEvent, NOW);
    const followUp = states.find((state) => state.skillId === "conv.follow-up");
    expect(followUp?.attemptCount).toBe(1);
    expect(followUp?.successEvidence).toBeGreaterThan(0);
  });

  it("returns the cached projection when the scoring version matches", async () => {
    await repo.appendEvent(evidenceEvent, NOW);
    const cached = await repo.getSkillStates(NOW);
    expect(cached.length).toBeGreaterThan(50);
    expect(cached.find((state) => state.skillId === "conv.follow-up")?.attemptCount).toBe(1);
  });

  it("re-derives identical states from the log on demand", async () => {
    // This is the mechanism behind the scoring-version upgrade path: states are
    // a projection, so recomputing them must be a no-op when nothing changed.
    await repo.appendEvent(evidenceEvent, NOW);
    const cached = await repo.getSkillStates(NOW);
    const recomputed = await repo.refreshStates(NOW);
    const before = cached.find((state) => state.skillId === "conv.follow-up");
    const after = recomputed.find((state) => state.skillId === "conv.follow-up");
    expect(after?.mastery).toBeCloseTo(before?.mastery ?? -1, 10);
    expect(after?.attemptCount).toBe(1);
  });

  it("drops states for skills removed by a scoring-model refresh", async () => {
    const ghost = { ...initialSkillState("local", "conv.follow-up", NOW), skillId: "ghost.removed" };
    await repo.put("skillStates", ghost);
    await repo.refreshStates(NOW);
    const stored = await repo.all("skillStates");
    expect(stored.some((state) => state.skillId === "ghost.removed")).toBe(false);
    expect(stored.length).toBeGreaterThan(50);
  });

  it("keeps the event log as the source of truth", async () => {
    await repo.appendEvent(evidenceEvent, NOW);
    await repo.appendEvent({ ...evidenceEvent, at: at(1), attemptId: "a2" }, NOW);
    const events = await repo.allEvents();
    expect(events.length).toBe(2);
    expect(events[0]?.at.localeCompare(events[1]?.at ?? "")).toBeLessThan(0);
    // Stored ids are an implementation detail and must not leak into the log.
    expect(Object.keys(events[0] ?? {})).not.toContain("id");
  });

  it("exports everything, including the raw log", async () => {
    await repo.appendEvent(evidenceEvent, NOW);
    const exported = await repo.exportAll(NOW);
    expect(exported.events.length).toBe(1);
    expect(exported.snapshot.skillStates.length).toBeGreaterThan(50);
    expect(exported.version).toBe(SCORING_MODEL_VERSION);
    // The export must be serialisable — it is downloaded as JSON.
    expect(() => JSON.stringify(exported)).not.toThrow();
  });

  it("exports retention metadata and tombstones in their correct fields", async () => {
    const learnedRetention = {
      halfLives: { "conv.follow-up": 21 },
      pooled: 18,
      fittedAt: "2026-03-20T08:00:00.000Z",
    };
    await repo.putMeta("learnedRetention.v1", learnedRetention);
    await repo.put("reflections", {
      id: "reflection.deleted",
      userId: "local",
      subject: { kind: "freeform" },
      attempted: "yes",
      difficulty: 2,
      skillIds: [],
      createdAt: NOW,
    });
    await repo.deleteReflection("reflection.deleted");

    const exported = await repo.exportAll(NOW);

    expect(exported.meta.learnedRetention).toEqual(learnedRetention);
    expect(exported.tombstones).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ collection: "reflections", id: "reflection.deleted" }),
      ]),
    );
  });

  it("preserves local preference and retention metadata while merging a sparse remote payload", async () => {
    const localPreference = {
      ...(await repo.getPreference()),
      retentionDays: 14,
      updatedAt: "2026-03-20T08:30:00.000Z",
    };
    const localRetention = {
      halfLives: { "conv.follow-up": 23 },
      pooled: 20,
      fittedAt: "2026-03-20T08:15:00.000Z",
    };
    await repo.savePreference(localPreference);
    await repo.putMeta("learnedRetention.v1", localRetention);
    const exported = await repo.exportAll(NOW);

    await repo.mergeImport(
      {
        snapshot: {
          ...exported.snapshot,
          preference: {
            ...localPreference,
            retentionDays: 90,
            updatedAt: "2026-03-19T08:30:00.000Z",
          },
        },
        events: exported.events,
      },
      NOW,
    );

    expect((await repo.getPreference()).retentionDays).toBe(14);
    expect(await repo.getLearnedRetentionMeta()).toEqual(localRetention);
  });

  it("persists, exports and restores the human evidence workspace", async () => {
    const state = {
      ...emptyHumanEvidence(),
      raters: [{ id: "r1", displayName: "Rater A", role: "rater" as const, createdAt: NOW, active: true }],
    };
    await repo.saveHumanEvidence(state);
    expect((await repo.getHumanEvidence()).raters[0]?.displayName).toBe("Rater A");

    const exported = await repo.exportAll(NOW);
    expect(exported.humanEvidence.raters).toHaveLength(1);

    await freshDatabase();
    await repo.importAll({ snapshot: exported.snapshot, events: exported.events, humanEvidence: exported.humanEvidence }, NOW);
    expect((await repo.getHumanEvidence()).raters[0]?.id).toBe("r1");
  });

  it("round-trips an export through import without dropping collection data", async () => {
    await repo.appendEvent(evidenceEvent, NOW);
    await repo.saveUser({ id: "local", displayName: "Test", createdAt: NOW, timezoneOffsetMinutes: 0 });
    await repo.saveDismissedInsightIds(["insight.keep-dismissed"]);
    await repo.saveEvaluatorCapabilityConfig({ semanticLite: true });
    await repo.putMeta("learnedRetention.v1", {
      halfLives: { "conv.follow-up": 19 },
      pooled: 16,
      fittedAt: "2026-03-19T12:00:00.000Z",
    });

    const scenario = {
      id: "sc.saved",
      title: "Saved scenario",
      context: "A saved practice situation.",
      skillIds: ["conv.follow-up"],
      objective: "Ask one relevant follow-up.",
      difficulty: 3 as const,
      characters: [],
      branches: [],
      evaluationCriteria: [],
      authoredBy: "user" as const,
    };
    const challenge = {
      id: "ch.saved",
      skillId: "conv.follow-up",
      difficulty: 2 as const,
      objective: "Ask one follow-up.",
      context: "Any conversation.",
      completionCriteria: ["Ask one follow-up"],
      reflectionPrompt: "How did it go?",
      contexts: ["social" as const],
    };

    await repo.put("scenarios", scenario);
    await repo.put("simulations", {
      id: "sim.saved",
      userId: "local",
      scenarioId: scenario.id,
      scenario,
      mode: "text",
      startedAt: NOW,
      endedAt: NOW,
      deliveredDifficulty: 3,
      assistLevel: "partial",
      turns: [],
    });
    await repo.put("attempts", {
      id: "attempt.saved",
      userId: "local",
      challengeId: challenge.id,
      challenge,
      assignedAt: NOW,
    });
    await repo.put("reflections", {
      id: "reflection.saved",
      userId: "local",
      subject: { kind: "freeform" },
      attempted: "yes",
      difficulty: 3,
      wentWell: "A detail worth keeping.",
      skillIds: ["conv.follow-up"],
      createdAt: NOW,
    });
    await repo.put("sessions", {
      id: "session.saved",
      userId: "local",
      date: NOW.slice(0, 10),
      focusSkillId: "conv.follow-up",
      focusReason: "Test restore continuity.",
      steps: [],
      startedAt: NOW,
    });

    const exported = await repo.exportAll(NOW);

    await freshDatabase();
    await repo.importAll(repo.parseImportPayload(exported), NOW);

    expect(await repo.allEvents()).toHaveLength(1);
    const states = await repo.getSkillStates(NOW);
    expect(states.find((state) => state.skillId === "conv.follow-up")?.attemptCount).toBe(1);
    expect((await repo.getUser())?.displayName).toBe("Test");
    expect((await repo.all("scenarios")).map((item) => item.id)).toContain("sc.saved");
    expect((await repo.all("simulations")).map((item) => item.id)).toContain("sim.saved");
    expect((await repo.all("attempts")).map((item) => item.id)).toContain("attempt.saved");
    expect((await repo.all("reflections")).map((item) => item.id)).toContain("reflection.saved");
    expect((await repo.all("sessions")).map((item) => item.id)).toContain("session.saved");
    expect(await repo.dismissedInsightIds()).toEqual(["insight.keep-dismissed"]);
    expect(await repo.getEvaluatorCapabilityConfig()).toEqual({ semanticLite: true });
    expect(await repo.getLearnedRetentionMeta()).toEqual({
      halfLives: { "conv.follow-up": 19 },
      pooled: 16,
      fittedAt: "2026-03-19T12:00:00.000Z",
    });
  });

  it("accepts older backup envelopes that predate newer collection arrays", () => {
    const parsed = repo.parseImportPayload({
      snapshot: {
        user: { id: "local", displayName: "Older backup", createdAt: NOW, timezoneOffsetMinutes: 0 },
        preference: { ...repo.DEFAULT_PREFERENCE, userId: "local", updatedAt: NOW },
      },
      events: [],
    });

    expect(parsed.snapshot.savedScenarios).toEqual([]);
    expect(parsed.snapshot.generatedChallenges).toEqual([]);
    expect(parsed.snapshot.sessions).toEqual([]);
  });

  it("rejects malformed backup envelopes before anything is restored", async () => {
    await repo.saveUser({ id: "local", displayName: "Keep me", createdAt: NOW, timezoneOffsetMinutes: 0 });

    expect(() => repo.parseImportPayload({ snapshot: {}, events: "not-an-array" })).toThrow();

    expect((await repo.getUser())?.displayName).toBe("Keep me");
  });

  it("applies newer remote deletion tombstones during sync merge", async () => {
    await repo.put("reflections", {
      id: "reflection-delete-me",
      userId: "local",
      subject: { kind: "freeform" },
      attempted: "yes",
      difficulty: 3,
      wentWell: "Local text",
      skillIds: [],
      createdAt: "2026-03-18T09:00:00.000Z",
    });

    const exported = await repo.exportAll(NOW);
    await repo.mergeImport(
      {
        snapshot: {
          ...exported.snapshot,
          reflections: [],
        },
        events: exported.events,
        tombstones: [
          {
            collection: "reflections",
            id: "reflection-delete-me",
            deletedAt: "2026-03-20T08:00:00.000Z",
          },
        ],
      },
      NOW,
    );

    expect((await repo.all("reflections")).some((item) => item.id === "reflection-delete-me")).toBe(false);
  });

  it("keeps a local deletion from being resurrected by an older remote copy", async () => {
    const reflection = {
      id: "reflection-local-delete",
      userId: "local",
      subject: { kind: "freeform" as const },
      attempted: "yes" as const,
      difficulty: 3,
      wentWell: "This should stay deleted.",
      skillIds: [],
      createdAt: "2026-03-18T09:00:00.000Z",
    };
    await repo.put("reflections", reflection);
    const beforeDelete = await repo.exportAll(NOW);

    await repo.deleteReflection(reflection.id);
    expect((await repo.all("reflections")).some((item) => item.id === reflection.id)).toBe(false);

    await repo.mergeImport(
      {
        snapshot: beforeDelete.snapshot,
        events: beforeDelete.events,
        humanEvidence: beforeDelete.humanEvidence,
        meta: beforeDelete.meta,
        tombstones: beforeDelete.tombstones,
      },
      NOW,
    );

    expect((await repo.all("reflections")).some((item) => item.id === reflection.id)).toBe(false);
    expect(
      (await repo.getDeletionTombstones()).some(
        (item) => item.collection === "reflections" && item.id === reflection.id,
      ),
    ).toBe(true);
  });

  it("takes the newer same-id sync record using its real mutation timestamp", async () => {
    const challenge = {
      id: "ch-sync",
      skillId: "conv.follow-up",
      difficulty: 2 as const,
      objective: "Ask one follow-up.",
      context: "Any conversation.",
      completionCriteria: ["Ask one follow-up"],
      reflectionPrompt: "How did it go?",
      contexts: ["social" as const],
    };
    const localAttempt = {
      id: "attempt-sync",
      userId: "local",
      challengeId: challenge.id,
      challenge,
      assignedAt: "2026-03-19T09:00:00.000Z",
    };
    await repo.put("attempts", localAttempt);

    const exported = await repo.exportAll(NOW);
    const remoteSnapshot = {
      ...exported.snapshot,
      challengeAttempts: [
        {
          ...localAttempt,
          completedAt: "2026-03-20T08:00:00.000Z",
          outcome: "yes" as const,
        },
      ],
    };

    await repo.mergeImport({ snapshot: remoteSnapshot, events: exported.events }, NOW);

    const merged = (await repo.all("attempts")).find((item) => item.id === "attempt-sync");
    expect(merged?.completedAt).toBe("2026-03-20T08:00:00.000Z");
    expect(merged?.outcome).toBe("yes");
  });

  it("keeps newer local preferences and human-evidence state during sync", async () => {
    const localPreference = {
      ...(await repo.getPreference()),
      retentionDays: 7,
      updatedAt: "2026-03-20T08:30:00.000Z",
    };
    await repo.savePreference(localPreference);

    const localEvidence = {
      ...emptyHumanEvidence(),
      studies: [
        {
          id: "study-sync",
          title: "Transfer study",
          skillId: "conv.follow-up",
          targetMeasure: "follow-up quality",
          status: "complete" as const,
          plannedAt: "2026-03-10T09:00:00.000Z",
          startedAt: "2026-03-12T09:00:00.000Z",
          endedAt: "2026-03-20T08:00:00.000Z",
        },
      ],
    };
    await repo.saveHumanEvidence(localEvidence);

    const exported = await repo.exportAll(NOW);
    await repo.mergeImport(
      {
        snapshot: {
          ...exported.snapshot,
          preference: {
            ...localPreference,
            retentionDays: 90,
            updatedAt: "2026-03-19T08:30:00.000Z",
          },
        },
        events: exported.events,
        humanEvidence: {
          ...emptyHumanEvidence(),
          studies: [
            {
              id: "study-sync",
              title: "Transfer study",
              skillId: "conv.follow-up",
              targetMeasure: "follow-up quality",
              status: "active",
              plannedAt: "2026-03-10T09:00:00.000Z",
              startedAt: "2026-03-12T09:00:00.000Z",
            },
          ],
        },
      },
      NOW,
    );

    expect((await repo.getPreference()).retentionDays).toBe(7);
    expect((await repo.getHumanEvidence()).studies[0]?.status).toBe("complete");
  });

  it("merges synced human evidence and ordinary metadata without dropping local work", async () => {
    const localEvidence = {
      ...emptyHumanEvidence(),
      raters: [{ id: "local-rater", displayName: "Local", role: "rater" as const, createdAt: NOW, active: true }],
    };
    await repo.saveHumanEvidence(localEvidence);
    await repo.saveDismissedInsightIds(["local-dismissed"]);
    await repo.saveEvaluatorCapabilityConfig({ semanticLite: false });

    const exported = await repo.exportAll(NOW);
    const remoteEvidence = {
      ...emptyHumanEvidence(),
      raters: [{ id: "remote-rater", displayName: "Remote", role: "rater" as const, createdAt: NOW, active: true }],
    };

    await repo.mergeImport(
      {
        snapshot: exported.snapshot,
        events: exported.events,
        humanEvidence: remoteEvidence,
        meta: {
          dismissedInsightIds: ["remote-dismissed"],
          evaluatorCapabilities: { discourseAdjacency: true },
        },
      },
      NOW,
    );

    expect((await repo.getHumanEvidence()).raters.map((item) => item.id).sort()).toEqual([
      "local-rater",
      "remote-rater",
    ]);
    expect((await repo.dismissedInsightIds()).sort()).toEqual(["local-dismissed", "remote-dismissed"]);
    expect(await repo.getEvaluatorCapabilityConfig()).toEqual({
      semanticLite: false,
      discourseAdjacency: true,
    });
  });

  it("deletes everything irreversibly on wipe", async () => {
    await repo.appendEvent(evidenceEvent, NOW);
    await repo.put("reflections", {
      id: "r1",
      userId: "local",
      subject: { kind: "freeform" },
      attempted: "yes",
      difficulty: 3,
      wentWell: "private",
      skillIds: [],
      createdAt: NOW,
    });
    await repo.wipe();

    expect(await repo.allEvents()).toEqual([]);
    expect(await repo.all("reflections")).toEqual([]);
    expect(await repo.getUser()).toBeNull();
  });

  it("deletes a single reflection and its derived signal", async () => {
    const reflection: Reflection = {
      id: "r1",
      userId: "local",
      subject: { kind: "freeform" },
      attempted: "yes",
      difficulty: 3,
      wentWell: "something private",
      skillIds: [],
      createdAt: NOW,
    };
    await repo.put("reflections", reflection);
    await repo.put("signals", {
      reflectionId: "r1",
      behavioursMentioned: [],
      selfAppraisal: 0,
      obstacles: [],
      source: "deterministic",
    });
    await repo.deleteReflection("r1");
    expect(await repo.all("reflections")).toEqual([]);
    expect(await repo.all("signals")).toEqual([]);
  });

  it("keeps both tombstones when two deletions overlap", async () => {
    for (const id of ["r1", "r2"]) {
      const reflection: Reflection = {
        id,
        userId: "local",
        subject: { kind: "freeform" },
        attempted: "yes",
        difficulty: 3,
        wentWell: "something private",
        skillIds: [],
        createdAt: NOW,
      };
      await repo.put("reflections", reflection);
    }
    // The old code read tombstones outside the write transaction, so both
    // calls read the same list and the second write erased the first record.
    await Promise.all([repo.deleteReflection("r1"), repo.deleteReflection("r2")]);
    const ids = (await repo.getDeletionTombstones()).map((tombstone) => tombstone.id);
    expect(ids).toEqual(expect.arrayContaining(["r1", "r2"]));
  });

  it("applies the retention policy to old free text but keeps the entry", async () => {
    await repo.put("reflections", {
      id: "old",
      userId: "local",
      subject: { kind: "freeform" },
      attempted: "yes",
      difficulty: 4,
      wentWell: "something from months ago",
      skillIds: ["conv.start"],
      createdAt: at(120),
    });
    await repo.put("reflections", {
      id: "recent",
      userId: "local",
      subject: { kind: "freeform" },
      attempted: "yes",
      difficulty: 2,
      wentWell: "this week",
      skillIds: [],
      createdAt: at(2),
    });

    const redacted = await repo.applyRetention(30, NOW);
    expect(redacted).toBe(1);

    const reflections = await repo.all("reflections");
    const old = reflections.find((item) => item.id === "old");
    const recent = reflections.find((item) => item.id === "recent");
    expect(old?.wentWell).toBeUndefined();
    expect(old?.redactedAt).toBe(NOW);
    // The entry itself survives, so counts and trends are unaffected.
    expect(old?.difficulty).toBe(4);
    expect(recent?.wentWell).toBe("this week");
  });

  it("persists an explicit focus only for the selected day", async () => {
    await repo.saveDailyFocusOverride("asrt.no", "2026-03-20");

    expect(await repo.getDailyFocusOverride("2026-03-20")).toBe("asrt.no");
    expect(await repo.getDailyFocusOverride("2026-03-21")).toBeNull();
  });

  it("persists dismissed insights rather than the insights themselves", async () => {
    expect(await repo.dismissedInsightIds()).toEqual([]);
    await repo.saveDismissedInsightIds(["insight.a"]);
    expect(await repo.dismissedInsightIds()).toEqual(["insight.a"]);
  });

  it("purges old transcripts but keeps scores and events", async () => {
    const scenario = {
      id: "sc.purge",
      title: "Purge test",
      context: "A conversation.",
      skillIds: ["conv.follow-up"],
      objective: "Talk.",
      difficulty: 3 as const,
      characters: [],
      branches: [],
      evaluationCriteria: [],
    };
    const makeSim = (id: string, startedAt: string) => ({
      id,
      userId: "local",
      scenarioId: scenario.id,
      scenario,
      mode: "text" as const,
      startedAt,
      deliveredDifficulty: 3,
      assistLevel: "none" as const,
      turns: [{ id: `${id}-t0`, simulationId: id, index: 0, speaker: "user" as const, text: "hello there", createdAt: startedAt }],
    });
    await repo.put("simulations", makeSim("sim-old", at(120)));
    await repo.put("simulations", makeSim("sim-recent", at(2)));
    const evaluation = (id: string, simulationId: string) => ({
      id,
      simulationId,
      userId: "local",
      scores: [],
      whatWorked: [],
      highestImpactImprovement: { behaviour: "relevance" as const, observation: "o", principle: "p", exampleAlternative: "e" },
      nextExercise: { id: `ex-${id}`, skillId: "conv.follow-up", kind: "rewrite" as const, prompt: "p", criteria: ["c"], difficulty: 3 as const },
      source: "deterministic" as const,
      createdAt: NOW,
    });
    await repo.put("evaluations", evaluation("eval-old", "sim-old"));
    await repo.appendEvent(evidenceEvent, NOW);

    const purged = await repo.purgeOldTranscripts(30, NOW);
    expect(purged).toBe(1);
    expect(
      (await repo.getDeletionTombstones()).some(
        (item) => item.collection === "simulations" && item.id === "sim-old",
      ),
    ).toBe(true);

    const sims = await repo.all("simulations");
    expect(sims.map((s) => s.id)).toEqual(["sim-recent"]);
    // The score survives the transcript.
    expect((await repo.all("evaluations")).map((e) => e.id)).toEqual(["eval-old"]);
    expect(await repo.allEvents()).toHaveLength(1);
  });

  it("restores atomically: a fresh import replaces everything in one transaction", async () => {
    await repo.appendEvent(evidenceEvent, NOW);
    await repo.put("reflections", {
      id: "stale",
      userId: "local",
      subject: { kind: "freeform" },
      attempted: "yes",
      difficulty: 3,
      wentWell: "leftover from before",
      skillIds: [],
      createdAt: NOW,
    });

    const exported = await repo.exportAll(NOW);
    await freshDatabase();
    // A restore/sync-pull whose payload has no reflections must leave none
    // behind — clearing and writing commit together or not at all.
    await repo.importAll(
      { snapshot: { ...exported.snapshot, reflections: [] }, events: exported.events },
      NOW,
    );

    // The imported state is exactly the export — nothing stale survives.
    expect((await repo.all("reflections")).map((r) => r.id)).toEqual([]);
    expect(await repo.allEvents()).toHaveLength(1);
    expect((await repo.getUser())?.displayName).toBe("");
  });
});
