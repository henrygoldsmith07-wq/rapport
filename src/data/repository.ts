import { openDB } from "idb";
import type { DBSchema, IDBPDatabase } from "idb";
import { SCORING_MODEL_VERSION, recomputeStates } from "@/domain/events";
import type { DomainEvent } from "@/domain/events";
import { mergeEventLogs, mergeWithTombstones, type DeletionTombstone } from "@/domain/event-merge";
import { emptyHumanEvidence } from "@/domain/human-evidence";
import type { HumanEvidenceState } from "@/domain/human-evidence";
import {
  BENCHMARK_DATA_KIND,
  PRODUCT_DATA_KIND,
  benchmarkStrippingCheck,
  corpusIsSeparable,
  deletionCheck,
  exportSeparationCheck,
} from "@/domain/privacy";
import type { DonatedTranscript } from "@/domain/donation";
import { redact, shouldRedact } from "@/domain/reflection";
import type { MissionRecord } from "@/domain/real-world-mission";
import type { UpcomingSituation } from "@/domain/preparation";
import type {
  Achievement,
  Challenge,
  ChallengeAttempt,
  Experiment,
  ExperimentObservation,
  Exercise,
  Goal,
  Id,
  Insight,
  Preference,
  Reflection,
  ReflectionSignal,
  Simulation,
  SimulationEvaluation,
  SimulationScenario,
  Snapshot,
  TrainingContext,
  TrainingSession,
  User,
  UserSkillState,
  WeeklyReview,
} from "@/domain/types";

// ---------------------------------------------------------------------------
// Local-first persistence.
//
// Everything lives in IndexedDB on the user's device. There is no account, no
// server round-trip on the critical path, and nothing leaves the device unless
// the user turns on sync and sets a passphrase.
//
// Skill states are stored as a cached projection of the event log, stamped with
// the scoring-model version that produced them. When the app ships a change to
// the mastery or evaluation model, the stamp no longer matches and states are
// re-derived from events on the next load — no migration, no stale numbers.
// ---------------------------------------------------------------------------

export const LOCAL_USER_ID = "local";
export const HUMAN_EVIDENCE_META_KEY = "humanEvidence";
export const CORPUS_BENCHMARK_META_KEY = "corpusBenchmark";
export const BENCHMARK_CONSENT_KEY = "benchmarkConsent";
const DB_NAME = "rapport";
const LEARNED_RETENTION_KEY = "learnedRetention.v1";
const DAILY_FOCUS_KEY = "dailyFocus.v1";
const DAILY_CONTEXT_KEY = "dailyContext.v1";
const DELETION_TOMBSTONES_KEY = "deletionTombstones.v1";

/** Write an out-of-line-keyed meta row (used by migration fixtures too). */
export async function putMeta(key: string, value: unknown): Promise<void> {
  const database = await db();
  await database.put("meta", value as never, key);
}

function compactTombstones(tombstones: DeletionTombstone[]): DeletionTombstone[] {
  const latest = new Map<string, DeletionTombstone>();
  for (const tombstone of tombstones) {
    const key = `${tombstone.collection}:${tombstone.id}`;
    const previous = latest.get(key);
    if (!previous || tombstone.deletedAt > previous.deletedAt) latest.set(key, tombstone);
  }
  return [...latest.values()].sort((a, b) => b.deletedAt.localeCompare(a.deletedAt));
}

export async function getDeletionTombstones(): Promise<DeletionTombstone[]> {
  const database = await db();
  const stored = (await database.get("meta", DELETION_TOMBSTONES_KEY)) as DeletionTombstone[] | undefined;
  return compactTombstones(stored ?? []);
}

const EVALUATOR_CAPABILITIES_KEY = "evaluatorCapabilities.v1";

/** In-process cache of fitted per-skill half-lives (see calibration-study). */
let learnedHalfLivesCache: Record<string, number> | null = null;

function getLearnedHalfLivesCache(): Record<string, number> {
  return learnedHalfLivesCache ?? {};
}

/**
 * Fit per-skill retention half-lives from realised performance and persist
 * them. The stored table feeds every subsequent projection until a refit
 * replaces it.
 */
export async function refreshLearnedRetention(now: string): Promise<Record<string, number>> {
  const { buildCalibrationPairs, learnRetentionHalflives } = await import("@/domain/calibration-study");
  const pairs = buildCalibrationPairs(await allEvents());
  const learned = learnRetentionHalflives(pairs);
  learnedHalfLivesCache = learned.halfLives;
  if (Object.keys(learned.halfLives).length > 0) {
    const database = await db();
    await database.put("meta", { halfLives: learned.halfLives, pooled: learned.pooledHalfLife, fittedAt: now }, LEARNED_RETENTION_KEY);
  }
  return learned.halfLives;
}

export async function getLearnedRetentionMeta(): Promise<LearnedRetentionMeta | undefined> {
  const database = await db();
  return (await database.get("meta", LEARNED_RETENTION_KEY)) as LearnedRetentionMeta | undefined;
}

export async function getEvaluatorCapabilityConfig(): Promise<Record<string, boolean>> {
  try {
    const database = await db();
    const stored = (await database.get("meta", EVALUATOR_CAPABILITIES_KEY)) as Record<string, boolean> | undefined;
    return stored ?? {};
  } catch {
    return {};
  }
}

export async function saveEvaluatorCapabilityConfig(config: Record<string, boolean>): Promise<void> {
  const database = await db();
  await database.put("meta", config, EVALUATOR_CAPABILITIES_KEY);
}

async function loadLearnedRetention(): Promise<void> {
  if (learnedHalfLivesCache) return;
  try {
    const database = await db();
    const stored = (await database.get("meta", LEARNED_RETENTION_KEY)) as { halfLives?: Record<string, number> } | undefined;
    learnedHalfLivesCache = stored?.halfLives ?? {};
  } catch {
    learnedHalfLivesCache = {};
  }
}
// v3 adds the `upcomingSituations` store (preparation for events the user knows
// are coming). v2 added `missions`. The upgrade is written defensively so an
// existing database picks up only the stores it is missing.
const DB_VERSION = 3;

const OBJECT_STORES = [
  "meta",
  "events",
  "skillStates",
  "goals",
  "simulations",
  "evaluations",
  "attempts",
  "reflections",
  "signals",
  "sessions",
  "insights",
  "experiments",
  "observations",
  "reviews",
  "achievements",
  "exercises",
  "challenges",
  "scenarios",
  "missions",
  "upcomingSituations",
] as const;

interface RapportSchema extends DBSchema {
  meta: { key: string; value: unknown };
  events: { key: string; value: DomainEvent & { id: string }; indexes: { at: string } };
  skillStates: { key: string; value: UserSkillState };
  goals: { key: string; value: Goal };
  simulations: { key: string; value: Simulation };
  evaluations: { key: string; value: SimulationEvaluation };
  attempts: { key: string; value: ChallengeAttempt };
  reflections: { key: string; value: Reflection };
  signals: { key: string; value: ReflectionSignal };
  sessions: { key: string; value: TrainingSession };
  insights: { key: string; value: Insight };
  experiments: { key: string; value: Experiment };
  observations: { key: string; value: ExperimentObservation };
  reviews: { key: string; value: WeeklyReview };
  achievements: { key: string; value: Achievement };
  exercises: { key: string; value: Exercise };
  challenges: { key: string; value: Challenge };
  scenarios: { key: string; value: SimulationScenario };
  missions: { key: string; value: MissionRecord };
  upcomingSituations: { key: string; value: UpcomingSituation };
}

let dbPromise: Promise<IDBPDatabase<RapportSchema>> | null = null;

function db(): Promise<IDBPDatabase<RapportSchema>> {
  if (!dbPromise) {
    dbPromise = openDB<RapportSchema>(DB_NAME, DB_VERSION, {
      upgrade(database) {
        const keyPaths: Record<string, string | undefined> = {
          meta: undefined,
          events: "id",
          skillStates: "skillId",
          goals: "id",
          simulations: "id",
          evaluations: "id",
          attempts: "id",
          reflections: "id",
          signals: "reflectionId",
          sessions: "id",
          insights: "id",
          experiments: "id",
          observations: "id",
          reviews: "id",
          achievements: "id",
          exercises: "id",
          challenges: "id",
          scenarios: "id",
          missions: "id",
          upcomingSituations: "id",
        };
        for (const name of OBJECT_STORES) {
          if (database.objectStoreNames.contains(name)) continue;
          if (name === "events") {
            const events = database.createObjectStore("events", { keyPath: "id" });
            events.createIndex("at", "at");
            continue;
          }
          const keyPath = keyPaths[name];
          database.createObjectStore(name, keyPath ? { keyPath } : undefined);
        }
      },
    });
  }
  return dbPromise;
}

export const DEFAULT_PREFERENCE: Omit<Preference, "userId" | "updatedAt"> = {
  intensity: "steady",
  sessionMinutes: 10,
  contexts: ["social", "work"],
  // Private by default. Every one of these is off until the user turns it on.
  syncEnabled: false,
  aiMayReadReflections: false,
  allowModelTraining: false,
  retentionDays: 0,
  transcriptRetentionDays: 0,
  theme: "system",
  reducedMotion: false,
  voiceEnabled: false,
  assistLevel: "full",
};

export async function getUser(): Promise<User | null> {
  const database = await db();
  return ((await database.get("meta", "user")) as User | undefined) ?? null;
}

export async function saveUser(user: User): Promise<void> {
  const database = await db();
  await database.put("meta", user, "user");
}

export async function getPreference(): Promise<Preference> {
  const database = await db();
  const stored = (await database.get("meta", "preference")) as Preference | undefined;
  if (stored) {
    // Defaults underneath so preferences saved by an older version pick up
    // fields introduced since, instead of arriving undefined at runtime.
    return { ...DEFAULT_PREFERENCE, ...stored, userId: LOCAL_USER_ID };
  }
  return { ...DEFAULT_PREFERENCE, userId: LOCAL_USER_ID, updatedAt: new Date().toISOString() };
}

export async function savePreference(preference: Preference): Promise<void> {
  const database = await db();
  await database.put("meta", preference, "preference");
}

export async function getDailyFocusOverride(date: string): Promise<Id | null> {
  const database = await db();
  const stored = (await database.get("meta", DAILY_FOCUS_KEY)) as
    | { skillId?: Id; date?: string }
    | undefined;
  return stored?.date === date && stored.skillId ? stored.skillId : null;
}

export async function saveDailyFocusOverride(skillId: Id, date: string): Promise<void> {
  const database = await db();
  await database.put("meta", { skillId, date }, DAILY_FOCUS_KEY);
}

/**
 * Where the user says they are today. Day-scoped like the focus override: a
 * declaration about today is not a claim about tomorrow, and carrying it over
 * would silently narrow the recommender to a room the user has left.
 */
export async function getDailyContext(date: string): Promise<TrainingContext | null> {
  const database = await db();
  const stored = (await database.get("meta", DAILY_CONTEXT_KEY)) as
    | { context?: TrainingContext; date?: string }
    | undefined;
  return stored?.date === date && stored.context ? stored.context : null;
}

export async function saveDailyContext(context: TrainingContext | null, date: string): Promise<void> {
  const database = await db();
  if (!context) {
    await database.delete("meta", DAILY_CONTEXT_KEY);
    return;
  }
  await database.put("meta", { context, date }, DAILY_CONTEXT_KEY);
}

/**
 * Insights are derived from the event log on every load, so the only thing
 * worth persisting about them is which ones the user has dismissed — storing
 * the insights themselves would mean showing conclusions the current evidence
 * no longer supports.
 */
export async function dismissedInsightIds(): Promise<string[]> {
  const database = await db();
  return ((await database.get("meta", "dismissedInsights")) as string[] | undefined) ?? [];
}

export async function saveDismissedInsightIds(ids: string[]): Promise<void> {
  const database = await db();
  await database.put("meta", ids, "dismissedInsights");
}

/** The research workspace is local-first and travels with the normal export. */
export async function getHumanEvidence(): Promise<HumanEvidenceState> {
  const database = await db();
  return ((await database.get("meta", HUMAN_EVIDENCE_META_KEY)) as HumanEvidenceState | undefined) ?? emptyHumanEvidence();
}

export async function saveHumanEvidence(state: HumanEvidenceState): Promise<void> {
  const database = await db();
  await database.put("meta", state, HUMAN_EVIDENCE_META_KEY);
}

// --- Benchmark corpus (research data, separable, opt-in, deletable) ------------

import type { CorpusBenchmark } from "@/domain/corpus";
import { emptyCorpus } from "@/domain/corpus";
import { scrubContactDetails } from "@/domain/donation";

export async function getCorpusBenchmark(): Promise<CorpusBenchmark> {
  const database = await db();
  return ((await database.get("meta", CORPUS_BENCHMARK_META_KEY)) as CorpusBenchmark | undefined) ?? emptyCorpus(new Date().toISOString());
}

export async function saveCorpusBenchmark(corpus: CorpusBenchmark): Promise<void> {
  const database = await db();
  await database.put("meta", corpus, CORPUS_BENCHMARK_META_KEY);
}

export async function deleteCorpusBenchmark(): Promise<void> {
  const database = await db();
  const before = await getCorpusBenchmark();
  await database.delete("meta", CORPUS_BENCHMARK_META_KEY);
  await database.delete("meta", BENCHMARK_CONSENT_KEY);
  // Invariant 4: research data is separable, and deleting it must actually
  // delete it. Checked after the fact, so a partial delete cannot pass
  // silently — it stops here instead.
  const after = await getCorpusBenchmark();
  const check = deletionCheck(before, after, BENCHMARK_DATA_KIND);
  if (!check.ok) {
    throw new Error(`Benchmark deletion did not complete: ${check.reasons.join("; ")}`);
  }
}

/** Whether benchmark sharing is opted-in. Default false. */
export async function getBenchmarkConsent(): Promise<{ optedIn: boolean; at?: string; version?: string }> {
  const database = await db();
  return ((await database.get("meta", BENCHMARK_CONSENT_KEY)) as { optedIn: boolean; at?: string; version?: string } | undefined) ?? { optedIn: false };
}

export async function setBenchmarkConsent(optedIn: boolean, version = "2026-08-20.1"): Promise<void> {
  const database = await db();
  if (optedIn) await database.put("meta", { optedIn: true, at: new Date().toISOString(), version }, BENCHMARK_CONSENT_KEY);
  else {
    await database.delete("meta", BENCHMARK_CONSENT_KEY);
    // Opting out deletes the separable research copy but leaves normal product data untouched
    await deleteCorpusBenchmark();
  }
}

/**
 * Export benchmark/research data separately from normal product export.
 * Benchmark export is opt-in only; if not opted in, returns null.
 * The export is user-controlled — the user holds the file, not the server.
 *
 * Contact-like spans (emails, phones, URLs, postcodes) are scrubbed here
 * unconditionally, on the way out. Donation redaction was user-reviewed; this
 * pass is not, and it is what keeps an approved-as-is transcript from carrying
 * contact details into a shared corpus.
 */
export async function exportBenchmark(): Promise<{ exportedAt: string; corpus: CorpusBenchmark } | null> {
  const consent = await getBenchmarkConsent();
  if (!consent.optedIn) return null;
  const corpus = await getCorpusBenchmark();
  const scrubbed: CorpusBenchmark = {
    ...corpus,
    items: corpus.items.map((item) => ({
      ...item,
      title: scrubContactDetails(item.title).text,
      transcript: item.transcript.map((turn) => ({ ...turn, text: scrubContactDetails(turn.text).text })),
      evidenceSpans: item.evidenceSpans?.map((spanItem) => ({ ...spanItem, quote: scrubContactDetails(spanItem.quote).text })),
    })),
  };
  // Invariants 1 and 2 are enforced on the way out, the only point at which
  // corpus text can actually leave the device. Previously these two checks had
  // no runtime caller at all; a future edit that reintroduced an email or a
  // user id into an item would otherwise export silently.
  const separable = corpusIsSeparable({} as Snapshot, scrubbed);
  if (!separable.ok) {
    throw new Error(`Benchmark export is not separable: ${separable.reasons.join("; ")}`);
  }
  for (const item of scrubbed.items) {
    const donated: DonatedTranscript = {
      id: item.id,
      donatedAt: consent.at ?? new Date().toISOString(),
      consent: {
        transcriptId: item.id,
        grantedAt: consent.at ?? new Date().toISOString(),
        consentVersion: consent.version ?? "unknown",
      },
      scenarioTitle: item.title,
      difficulty: 1,
      turns: item.transcript.map((turn) => ({ speaker: turn.speaker, text: turn.text })),
    };
    const stripped = benchmarkStrippingCheck(donated, item);
    if (!stripped.ok) {
      throw new Error(`Benchmark export would leak identifying text: ${stripped.reasons.join("; ")}`);
    }
  }
  return { exportedAt: new Date().toISOString(), corpus: scrubbed };
}

/**
 * Totally separable: normal export excludes benchmark data. The benchmark
 * must be exported via exportBenchmark(). This prevents accidental linkage.
 */
export async function exportNormalExcludingBenchmark(now: string): Promise<{ exportedAt: string; version: number; snapshot: Snapshot; events: DomainEvent[] }> {
  const [data, events] = await Promise.all([snapshot(now), allEvents()]);
  return { exportedAt: now, version: SCORING_MODEL_VERSION, snapshot: data, events };
}

let eventCounter = 0;

export async function saveOnboardingSetup(
  input: {
    user: User;
    preference: Preference;
    goal: Goal;
    assessmentEvent: DomainEvent;
  },
  now: string,
): Promise<{ states: UserSkillState[]; events: DomainEvent[] }> {
  const states = recomputeStates(LOCAL_USER_ID, [input.assessmentEvent], now, {
    halfLives: getLearnedHalfLivesCache(),
  });
  const database = await db();
  eventCounter += 1;
  const eventId = `${input.assessmentEvent.at}.${eventCounter.toString(36)}.${Math.random()
    .toString(36)
    .slice(2, 8)}`;

  const tx = database.transaction(["meta", "goals", "events", "skillStates"] as never, "readwrite");
  const goals = tx.objectStore("goals" as never);
  const events = tx.objectStore("events" as never);
  const skillStates = tx.objectStore("skillStates" as never);
  const meta = tx.objectStore("meta" as never);

  void goals.clear();
  void events.clear();
  void skillStates.clear();

  void meta.put(input.user, "user");
  void meta.put(input.preference, "preference");
  void meta.put(SCORING_MODEL_VERSION, "scoringVersion");
  void goals.put(input.goal as never);
  void events.put({ ...input.assessmentEvent, id: eventId } as never);
  for (const state of states) void skillStates.put(state as never);

  await tx.done;
  return { states, events: [input.assessmentEvent] };
}

/** Append an event and return the refreshed skill-state projection. */
export async function appendEvent(event: DomainEvent, now: string): Promise<UserSkillState[]> {
  const database = await db();
  eventCounter += 1;
  const id = `${event.at}.${eventCounter.toString(36)}.${Math.random().toString(36).slice(2, 8)}`;
  await database.put("events", { ...event, id });
  return refreshStates(now);
}

export async function allEvents(): Promise<DomainEvent[]> {
  const database = await db();
  const rows = await database.getAll("events");
  return rows
    .map((row) => {
      const event = { ...row } as Partial<{ id: string }> & DomainEvent;
      delete event.id;
      return event as DomainEvent;
    })
    .sort((a, b) => a.at.localeCompare(b.at));
}

/** Re-fold the log and cache the result with the current model version. */
export async function refreshStates(now: string): Promise<UserSkillState[]> {
  const database = await db();
  const events = await allEvents();
  const states = recomputeStates(LOCAL_USER_ID, events, now, { halfLives: getLearnedHalfLivesCache() });
  const tx = database.transaction("skillStates", "readwrite");
  // A scoring-model change can rename or remove a skill. Without the clear,
  // stale rows survive this refresh and the NEXT load (version now matching)
  // reads them back as live state.
  void tx.store.clear();
  await Promise.all(states.map((state) => tx.store.put(state)));
  await tx.done;
  await database.put("meta", SCORING_MODEL_VERSION, "scoringVersion");
  return states;
}

export async function getSkillStates(now: string): Promise<UserSkillState[]> {
  await loadLearnedRetention();
  const database = await db();
  const storedVersion = (await database.get("meta", "scoringVersion")) as number | undefined;
  if (storedVersion !== SCORING_MODEL_VERSION) return refreshStates(now);
  const states = await database.getAll("skillStates");
  if (states.length === 0) return refreshStates(now);
  return states;
}

type Collection =
  | "skillStates"
  | "goals"
  | "simulations"
  | "evaluations"
  | "attempts"
  | "reflections"
  | "signals"
  | "sessions"
  | "insights"
  | "experiments"
  | "observations"
  | "reviews"
  | "achievements"
  | "exercises"
  | "challenges"
  | "scenarios"
  | "missions"
  | "upcomingSituations";

export async function put<K extends Collection>(collection: K, value: RapportSchema[K]["value"]): Promise<void> {
  const database = await db();
  await database.put(collection, value);
}

export async function putMany<K extends Collection>(collection: K, values: RapportSchema[K]["value"][]): Promise<void> {
  if (values.length === 0) return;
  const database = await db();
  const tx = database.transaction(collection, "readwrite");
  await Promise.all(values.map((value) => tx.store.put(value)));
  await tx.done;
}

export async function all<K extends Collection>(collection: K): Promise<RapportSchema[K]["value"][]> {
  const database = await db();
  return database.getAll(collection);
}

export async function get<K extends Collection>(collection: K, key: Id): Promise<RapportSchema[K]["value"] | undefined> {
  const database = await db();
  return database.get(collection, key);
}

export async function remove(collection: Collection, key: Id): Promise<void> {
  const database = await db();
  const deletedAt = new Date().toISOString();
  // Read and replace the tombstone list inside the SAME transaction. Two
  // deletes that overlapped used to read the same list in separate transactions
  // and the second write clobbered the first, so a deleted row came back on the
  // next sync merge. Await only requests belonging to this transaction.
  const tx = database.transaction([collection, "meta"] as never, "readwrite");
  const meta = tx.objectStore("meta" as never);
  const stored = (await meta.get(DELETION_TOMBSTONES_KEY)) as DeletionTombstone[] | undefined;
  const tombstones = compactTombstones([...(stored ?? []), { collection, id: key, deletedAt }]);
  void tx.objectStore(collection as never).delete(key);
  void meta.put(tombstones, DELETION_TOMBSTONES_KEY);
  await tx.done;
}

/** Everything for this user, in one object. The unit of export and of sync. */
export async function snapshot(now: string): Promise<Snapshot> {
  const [
    user,
    preference,
    goals,
    skillStates,
    simulations,
    evaluations,
    attempts,
    reflections,
    signals,
    sessions,
    insights,
    experiments,
    observations,
    reviews,
    achievements,
    exercises,
    challenges,
    scenarios,
    missions,
    upcomingSituations,
  ] = await Promise.all([
    getUser(),
    getPreference(),
    all("goals"),
    getSkillStates(now),
    all("simulations"),
    all("evaluations"),
    all("attempts"),
    all("reflections"),
    all("signals"),
    all("sessions"),
    all("insights"),
    all("experiments"),
    all("observations"),
    all("reviews"),
    all("achievements"),
    all("exercises"),
    all("challenges"),
    all("scenarios"),
    all("missions"),
    all("upcomingSituations"),
  ]);

  return {
    user: user ?? {
      id: LOCAL_USER_ID,
      displayName: "",
      createdAt: now,
      timezoneOffsetMinutes: new Date().getTimezoneOffset(),
    },
    preference,
    goals,
    skillStates,
    assessments: [],
    simulations,
    evaluations,
    challengeAttempts: attempts,
    reflections,
    reflectionSignals: signals,
    sessions,
    insights,
    experiments,
    observations,
    reviews,
    achievements,
    generatedExercises: exercises,
    generatedChallenges: challenges,
    savedScenarios: scenarios,
    missions,
    upcomingSituations,
  };
}

export interface LearnedRetentionMeta {
  halfLives: Record<string, number>;
  pooled?: number;
  fittedAt?: string;
}

export interface BackupMeta {
  dismissedInsightIds: string[];
  evaluatorCapabilities: Record<string, boolean>;
  learnedRetention?: LearnedRetentionMeta;
}

export interface ImportPayload {
  snapshot: Snapshot;
  events: DomainEvent[];
  humanEvidence?: HumanEvidenceState;
  meta?: BackupMeta;
  tombstones?: DeletionTombstone[];
}

const SNAPSHOT_ARRAY_FIELDS = [
  "goals",
  "skillStates",
  "assessments",
  "simulations",
  "evaluations",
  "challengeAttempts",
  "reflections",
  "reflectionSignals",
  "sessions",
  "insights",
  "experiments",
  "observations",
  "reviews",
  "achievements",
  "generatedExercises",
  "generatedChallenges",
  "savedScenarios",
  "missions",
] as const;

function recordLike(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Runtime guard for user-supplied backup files. It deliberately validates the
 * envelope and collection shapes before IndexedDB is touched; domain scoring
 * then validates the event log by successfully projecting it before commit.
 */
export function parseImportPayload(value: unknown): ImportPayload {
  if (!recordLike(value)) throw new Error("This is not a Rapport backup.");
  if (!recordLike(value.snapshot)) throw new Error("The backup is missing its snapshot.");
  if (!Array.isArray(value.events)) throw new Error("The backup is missing its event history.");

  const snapshot = { ...value.snapshot };
  if (!recordLike(snapshot.user) || typeof snapshot.user.id !== "string") {
    throw new Error("The backup has an invalid user record.");
  }
  if (!recordLike(snapshot.preference) || typeof snapshot.preference.userId !== "string") {
    throw new Error("The backup has invalid preferences.");
  }

  for (const field of SNAPSHOT_ARRAY_FIELDS) {
    const current = snapshot[field];
    if (current === undefined) {
      // Older Rapport exports may predate a collection. Missing newer
      // collections are safely treated as empty rather than making backups
      // needlessly unrecoverable.
      snapshot[field] = [];
      continue;
    }
    if (!Array.isArray(current)) {
      throw new Error(`The backup field "${field}" is invalid.`);
    }
  }

  for (const event of value.events) {
    if (!recordLike(event) || typeof event.kind !== "string" || typeof event.at !== "string") {
      throw new Error("The backup contains an invalid event.");
    }
  }

  if (value.humanEvidence !== undefined && !recordLike(value.humanEvidence)) {
    throw new Error("The backup has an invalid human-evidence workspace.");
  }

  let tombstones: DeletionTombstone[] | undefined;
  if (value.tombstones !== undefined) {
    if (!Array.isArray(value.tombstones)) throw new Error("The backup has invalid deletion history.");
    tombstones = value.tombstones.map((tombstone) => {
      if (
        !recordLike(tombstone) ||
        typeof tombstone.collection !== "string" ||
        typeof tombstone.id !== "string" ||
        typeof tombstone.deletedAt !== "string"
      ) {
        throw new Error("The backup contains an invalid deletion record.");
      }
      return {
        collection: tombstone.collection,
        id: tombstone.id,
        deletedAt: tombstone.deletedAt,
      };
    });
  }

  let meta: BackupMeta | undefined;
  if (value.meta !== undefined) {
    if (!recordLike(value.meta)) throw new Error("The backup has invalid metadata.");
    const dismissed = value.meta.dismissedInsightIds ?? [];
    const capabilities = value.meta.evaluatorCapabilities ?? {};
    if (!Array.isArray(dismissed) || dismissed.some((id) => typeof id !== "string")) {
      throw new Error("The backup has invalid dismissed-insight metadata.");
    }
    if (
      !recordLike(capabilities) ||
      Object.values(capabilities).some((enabled) => typeof enabled !== "boolean")
    ) {
      throw new Error("The backup has invalid evaluator settings.");
    }
    let learnedRetention: LearnedRetentionMeta | undefined;
    if (value.meta.learnedRetention !== undefined) {
      if (!recordLike(value.meta.learnedRetention)) {
        throw new Error("The backup has invalid learned-retention metadata.");
      }
      const halfLives = value.meta.learnedRetention.halfLives;
      if (
        !recordLike(halfLives) ||
        Object.values(halfLives).some(
          (halfLife) => typeof halfLife !== "number" || !Number.isFinite(halfLife) || halfLife <= 0,
        )
      ) {
        throw new Error("The backup has invalid retention half-lives.");
      }
      const pooled = value.meta.learnedRetention.pooled;
      const fittedAt = value.meta.learnedRetention.fittedAt;
      if (pooled !== undefined && (typeof pooled !== "number" || !Number.isFinite(pooled) || pooled <= 0)) {
        throw new Error("The backup has an invalid pooled retention value.");
      }
      if (fittedAt !== undefined && typeof fittedAt !== "string") {
        throw new Error("The backup has an invalid retention fit timestamp.");
      }
      learnedRetention = {
        halfLives: halfLives as Record<string, number>,
        ...(pooled === undefined ? {} : { pooled }),
        ...(fittedAt === undefined ? {} : { fittedAt }),
      };
    }

    meta = {
      dismissedInsightIds: dismissed as string[],
      evaluatorCapabilities: capabilities as Record<string, boolean>,
      ...(learnedRetention ? { learnedRetention } : {}),
    };
  }

  return {
    snapshot: snapshot as unknown as Snapshot,
    events: value.events as DomainEvent[],
    ...(value.humanEvidence === undefined
      ? {}
      : { humanEvidence: value.humanEvidence as unknown as HumanEvidenceState }),
    ...(meta ? { meta } : {}),
    ...(tombstones ? { tombstones: compactTombstones(tombstones) } : {}),
  };
}

/** Full export: the snapshot plus the raw event log, so a copy is self-sufficient. */
export async function exportAll(now: string): Promise<{
  exportedAt: string;
  version: number;
  snapshot: Snapshot;
  events: DomainEvent[];
  humanEvidence: HumanEvidenceState;
  meta: BackupMeta;
  tombstones: DeletionTombstone[];
}> {
  const [data, events, humanEvidence, dismissed, evaluatorCapabilities, learnedRetention, tombstones] = await Promise.all([
    snapshot(now),
    allEvents(),
    getHumanEvidence(),
    dismissedInsightIds(),
    getEvaluatorCapabilityConfig(),
    getLearnedRetentionMeta(),
    getDeletionTombstones(),
  ]);
  const payload = {
    exportedAt: now,
    version: SCORING_MODEL_VERSION,
    snapshot: data,
    events,
    humanEvidence,
    meta: {
      dismissedInsightIds: dismissed,
      evaluatorCapabilities,
      ...(learnedRetention ? { learnedRetention } : {}),
    },
    tombstones,
  };
  // Invariant 3: a normal export is the product, and never the benchmark.
  // Enforced here rather than trusted, so a future field cannot smuggle the
  // corpus out to a file the user believes holds only their own data.
  const check = exportSeparationCheck(payload, undefined);
  if (!check.ok) {
    throw new Error(`Export would have leaked benchmark data: ${check.reasons.join("; ")}`);
  }
  return payload;
}

/**
 * Delete everything, irreversibly. Not a soft delete and not a tombstone —
 * the object stores are emptied, including the event log.
 */
export async function wipe(): Promise<void> {
  const database = await db();
  const stores = [
    "meta",
    "events",
    "skillStates",
    "goals",
    "simulations",
    "evaluations",
    "attempts",
    "reflections",
    "signals",
    "sessions",
    "insights",
    "experiments",
    "observations",
    "reviews",
    "achievements",
    "exercises",
    "challenges",
    "scenarios",
    "missions",
    "upcomingSituations",
  ] as const;
  const tx = database.transaction(stores as never, "readwrite");
  for (const store of stores) {
    void tx.objectStore(store as never).clear();
  }
  await tx.done;
  learnedHalfLivesCache = null;
  // Invariant 5: deletion is complete. The event log is the source of truth
  // for every number the product shows, so if any of it survives the wipe the
  // product would rebuild a history the user believes they erased.
  const after = await allEvents();
  const check = deletionCheck(undefined, { events: after }, PRODUCT_DATA_KIND);
  if (!check.ok) {
    throw new Error(`Wipe did not complete: ${check.reasons.join("; ")}`);
  }
}

/** Delete one reflection and its derived signal. Available from the UI on every entry. */
export async function deleteReflection(id: Id): Promise<void> {
  const database = await db();
  const deletedAt = new Date().toISOString();
  // Same transaction for the read and the write: concurrent deletes must not
  // overwrite each other's tombstones (see `remove`).
  const tx = database.transaction(["reflections", "signals", "meta"] as never, "readwrite");
  const meta = tx.objectStore("meta" as never);
  const stored = (await meta.get(DELETION_TOMBSTONES_KEY)) as DeletionTombstone[] | undefined;
  const tombstones = compactTombstones([
    ...(stored ?? []),
    { collection: "reflections", id, deletedAt },
    { collection: "signals", id, deletedAt },
  ]);
  void tx.objectStore("reflections" as never).delete(id);
  void tx.objectStore("signals" as never).delete(id);
  void meta.put(tombstones, DELETION_TOMBSTONES_KEY);
  await tx.done;
}

/**
 * Apply the retention policy: strip free text older than the configured window
 * while keeping the derived signals, so long-run analytics survive without the
 * app holding years of private writing.
 */
export async function applyRetention(retentionDays: number, now: string): Promise<number> {
  if (retentionDays <= 0) return 0;
  const reflections = await all("reflections");
  const stale = reflections.filter((reflection) => shouldRedact(reflection, retentionDays, now));
  await putMany("reflections", stale.map((reflection) => redact(reflection, now)));
  return stale.length;
}

/**
 * Automatic transcript deletion: remove practice conversations older than the
 * window. Scores, evaluations and the event log are kept — the analysis
 * survives; only the raw transcripts (and with them the ability to replay
 * those sessions) go.
 */
export async function purgeOldTranscripts(retentionDays: number, now: string): Promise<number> {
  if (retentionDays <= 0) return 0;
  const cutoffMs = Date.parse(now) - retentionDays * 86_400_000;
  if (!Number.isFinite(cutoffMs)) return 0;
  const database = await db();
  const sims = await database.getAll("simulations");
  const stale = sims.filter((sim) => Date.parse(sim.endedAt ?? sim.startedAt) < cutoffMs);
  if (stale.length === 0) return 0;

  // The tombstone read belongs in the write transaction so a concurrent
  // retention pass or delete cannot erase another deletion's record.
  const tx = database.transaction(["simulations", "meta"] as never, "readwrite");
  const meta = tx.objectStore("meta" as never);
  const stored = (await meta.get(DELETION_TOMBSTONES_KEY)) as DeletionTombstone[] | undefined;
  const tombstones = compactTombstones([
    ...(stored ?? []),
    ...stale.map((sim) => ({ collection: "simulations", id: sim.id, deletedAt: now })),
  ]);
  const simulationsStore = tx.objectStore("simulations" as never);
  for (const sim of stale) void simulationsStore.delete(sim.id);
  void meta.put(tombstones, DELETION_TOMBSTONES_KEY);
  await tx.done;
  return stale.length;
}

/**
 * Merge a remote export into the local log WITHOUT wiping: event-level union
 * plus per-item merge with deletion tombstones, then projection recompute.
 * This is the sync-path counterpart of importAll (which stays full-replace
 * for explicit user restore).
 */
const SYNC_MUTATION_TIME_FIELDS = [
  "updatedAt",
  "completedAt",
  "endedAt",
  "redactedAt",
  "skippedAt",
  "reminderAt",
  "createdAt",
  "assignedAt",
  "startedAt",
  "plannedAt",
  "occurredAt",
  "ratedAt",
  "resolvedAt",
  "weekStart",
  "date",
] as const;

function latestMutationAt(item: unknown): string {
  if (!recordLike(item)) return "";
  let latest = "";
  for (const key of SYNC_MUTATION_TIME_FIELDS) {
    const value = item[key];
    if (typeof value === "string" && value > latest) latest = value;
  }
  return latest;
}

function mergeHumanEvidence(local: HumanEvidenceState, remote: HumanEvidenceState): HumanEvidenceState {
  const mergeById = <T extends { id: Id }>(left: T[], right: T[]): T[] => {
    const rightById = new Map(right.map((item) => [item.id, item]));
    const merged: T[] = [];
    for (const item of left) {
      const remoteItem = rightById.get(item.id);
      if (!remoteItem) {
        merged.push(item);
        continue;
      }
      merged.push(latestMutationAt(remoteItem) > latestMutationAt(item) ? remoteItem : item);
    }
    for (const item of right) {
      if (!left.some((localItem) => localItem.id === item.id)) merged.push(item);
    }
    return merged.sort((a, b) => a.id.localeCompare(b.id));
  };

  return {
    raters: mergeById(local.raters, remote.raters),
    items: mergeById(local.items, remote.items),
    ratings: mergeById(local.ratings, remote.ratings),
    disagreements: mergeById(local.disagreements, remote.disagreements),
    adjudications: mergeById(local.adjudications, remote.adjudications),
    studies: mergeById(local.studies, remote.studies),
    outcomes: mergeById(local.outcomes, remote.outcomes),
  };
}

export async function mergeImport(
  payload: ImportPayload,
  now: string,
): Promise<{ mergedEvents: number }> {
  const database = await db();
  const localEvents = await allEvents();

  // Read every local collection BEFORE opening the write transaction:
  // IndexedDB transactions auto-commit when the event loop idles, so any
  // await inside would invalidate the writes below.
  const [
    localGoals,
    localSimulations,
    localEvaluations,
    localAttempts,
    localReflections,
    localSignals,
    localSessions,
    localInsights,
    localExperiments,
    localObservations,
    localReviews,
    localAchievements,
    localExercises,
    localChallenges,
    localScenarios,
    localMissions,
    localUpcomingSituations,
    localHumanEvidence,
    localDismissed,
    localCapabilities,
    localLearnedRetention,
    localTombstones,
    localPreference,
  ] = await Promise.all([
    all("goals"),
    all("simulations"),
    all("evaluations"),
    all("attempts"),
    all("reflections"),
    all("signals"),
    all("sessions"),
    all("insights"),
    all("experiments"),
    all("observations"),
    all("reviews"),
    all("achievements"),
    all("exercises"),
    all("challenges"),
    all("scenarios"),
    all("missions"),
    all("upcomingSituations"),
    getHumanEvidence(),
    dismissedInsightIds(),
    getEvaluatorCapabilityConfig(),
    getLearnedRetentionMeta(),
    getDeletionTombstones(),
    database.get("meta", "preference") as Promise<Preference | undefined>,
  ]);

  const { merged } = mergeEventLogs(localEvents, payload.events);
  const mergedTombstones = compactTombstones([
    ...localTombstones,
    ...(payload.tombstones ?? []),
  ]);
  const remoteRetention = payload.meta?.learnedRetention;
  const chosenRetention =
    remoteRetention &&
    (!localLearnedRetention ||
      (remoteRetention.fittedAt ?? "") > (localLearnedRetention.fittedAt ?? ""))
      ? remoteRetention
      : localLearnedRetention;
  const projectedStates = recomputeStates(LOCAL_USER_ID, merged, now, {
    halfLives: chosenRetention?.halfLives ?? {},
  });
  const mergeItems = <T extends { id: Id }>(collection: string, local: T[], remote: T[]): T[] =>
    mergeWithTombstones(
      local,
      remote,
      (item) => latestMutationAt(item),
      mergedTombstones.filter(
        (tombstone) => tombstone.collection === collection || tombstone.collection === "*",
      ),
    );

  // Write phase: everything is prepared above, so this block never awaits.
  const mergedItemsByStore: Record<string, unknown[]> = {
    events: merged.map((event, index) => ({ ...event, id: `${event.at}.${(index + 1).toString(36)}` })),
    goals: mergeItems("goals", localGoals, payload.snapshot.goals),
    simulations: mergeItems("simulations", localSimulations, payload.snapshot.simulations),
    evaluations: mergeItems("evaluations", localEvaluations, payload.snapshot.evaluations),
    attempts: mergeItems("attempts", localAttempts, payload.snapshot.challengeAttempts),
    reflections: mergeItems("reflections", localReflections, payload.snapshot.reflections),
    signals: mergeItems(
      "signals",
      localSignals.map((s) => ({ ...s, id: s.reflectionId })),
      payload.snapshot.reflectionSignals.map((s) => ({ ...s, id: s.reflectionId })),
    ).map(({ id, ...rest }) => {
      void id;
      return rest;
    }),
    sessions: mergeItems("sessions", localSessions, payload.snapshot.sessions),
    insights: mergeItems("insights", localInsights, payload.snapshot.insights),
    experiments: mergeItems("experiments", localExperiments, payload.snapshot.experiments),
    observations: mergeItems("observations", localObservations, payload.snapshot.observations),
    reviews: mergeItems("reviews", localReviews, payload.snapshot.reviews),
    achievements: mergeItems("achievements", localAchievements, payload.snapshot.achievements),
    exercises: mergeItems("exercises", localExercises, payload.snapshot.generatedExercises),
    challenges: mergeItems("challenges", localChallenges, payload.snapshot.generatedChallenges),
    scenarios: mergeItems("scenarios", localScenarios, payload.snapshot.savedScenarios),
    missions: mergeItems("missions", localMissions, payload.snapshot.missions ?? []),
    upcomingSituations: mergeItems(
      "upcomingSituations",
      localUpcomingSituations,
      payload.snapshot.upcomingSituations ?? [],
    ),
  };

  const tx = database.transaction(["events","skillStates","meta","goals","simulations","evaluations","attempts","reflections","signals","sessions","insights","experiments","observations","reviews","achievements","exercises","challenges","scenarios","missions","upcomingSituations"] as never, "readwrite");
  const statesStore = tx.objectStore("skillStates" as never);
  void statesStore.clear();
  for (const state of projectedStates) void statesStore.put(state as never);

  for (const [storeName, items] of Object.entries(mergedItemsByStore)) {
    const store = tx.objectStore(storeName as never);
    void store.clear();
    for (const item of items) {
      if (storeName === "events") void store.put(item);
      else void store.put(item as never);
    }
  }
  const meta = tx.objectStore("meta" as never);
  void meta.put(payload.snapshot.user, "user");
  // A device with no stored preference must accept the synced preference.
  // getPreference() fabricates defaults with a fresh updatedAt timestamp, which
  // would otherwise make those defaults look newer than every real remote
  // preference and silently reset settings on a new device.
  const mergedPreference =
    !localPreference || payload.snapshot.preference.updatedAt > localPreference.updatedAt
      ? payload.snapshot.preference
      : localPreference;
  void meta.put(mergedPreference, "preference");
  void meta.put(SCORING_MODEL_VERSION, "scoringVersion");

  const mergedEvidence = payload.humanEvidence
    ? mergeHumanEvidence(localHumanEvidence, payload.humanEvidence)
    : localHumanEvidence;
  void meta.put(mergedEvidence, HUMAN_EVIDENCE_META_KEY);

  if (payload.meta) {
    void meta.put(
      [...new Set([...localDismissed, ...payload.meta.dismissedInsightIds])],
      "dismissedInsights",
    );
    void meta.put(
      { ...localCapabilities, ...payload.meta.evaluatorCapabilities },
      EVALUATOR_CAPABILITIES_KEY,
    );
    if (chosenRetention) void meta.put(chosenRetention, LEARNED_RETENTION_KEY);
  } else if (localLearnedRetention) {
    void meta.put(localLearnedRetention, LEARNED_RETENTION_KEY);
  }
  void meta.put(mergedTombstones, DELETION_TOMBSTONES_KEY);

  await tx.done;
  learnedHalfLivesCache = null;
  return { mergedEvents: merged.length };
}


/**
 * Full-replace restore for EXPLICIT user imports (settings -> import file).
 * The sync path must use mergeImport instead — see its header.
 */
export async function importAll(payload: ImportPayload, now: string): Promise<void> {
  // Project the event log before opening the destructive transaction. If a
  // malformed backup cannot be scored, nothing currently on the device moves.
  const projectedStates = recomputeStates(LOCAL_USER_ID, payload.events, now, {
    halfLives: payload.meta?.learnedRetention?.halfLives ?? {},
  });
  const database = await db();
  const stores = [
    "meta",
    "events",
    "skillStates",
    "goals",
    "simulations",
    "evaluations",
    "attempts",
    "reflections",
    "signals",
    "sessions",
    "insights",
    "experiments",
    "observations",
    "reviews",
    "achievements",
    "exercises",
    "challenges",
    "scenarios",
    "missions",
    "upcomingSituations",
  ] as const;

  const tx = database.transaction(stores as never, "readwrite");
  for (const storeName of stores) {
    void tx.objectStore(storeName as never).clear();
  }

  const meta = tx.objectStore("meta" as never);
  void meta.put(payload.snapshot.user, "user");
  void meta.put(payload.snapshot.preference, "preference");
  void meta.put(SCORING_MODEL_VERSION, "scoringVersion");
  if (payload.humanEvidence) void meta.put(payload.humanEvidence, HUMAN_EVIDENCE_META_KEY);
  if (payload.meta) {
    void meta.put(payload.meta.dismissedInsightIds, "dismissedInsights");
    void meta.put(payload.meta.evaluatorCapabilities, EVALUATOR_CAPABILITIES_KEY);
    if (payload.meta.learnedRetention) {
      void meta.put(payload.meta.learnedRetention, LEARNED_RETENTION_KEY);
    }
  }
  if (payload.tombstones) {
    void meta.put(compactTombstones(payload.tombstones), DELETION_TOMBSTONES_KEY);
  }

  const eventsStore = tx.objectStore("events" as never);
  payload.events.forEach((event, index) => {
    void eventsStore.put({ ...event, id: `${event.at}.${(index + 1).toString(36)}` });
  });

  const putAll = (storeName: string, values: readonly unknown[]) => {
    const store = tx.objectStore(storeName as never);
    for (const value of values) void store.put(value as never);
  };

  putAll("skillStates", projectedStates);
  putAll("goals", payload.snapshot.goals);
  putAll("simulations", payload.snapshot.simulations);
  putAll("evaluations", payload.snapshot.evaluations);
  putAll("attempts", payload.snapshot.challengeAttempts);
  putAll("reflections", payload.snapshot.reflections);
  putAll("signals", payload.snapshot.reflectionSignals);
  putAll("sessions", payload.snapshot.sessions);
  putAll("insights", payload.snapshot.insights);
  putAll("experiments", payload.snapshot.experiments);
  putAll("observations", payload.snapshot.observations);
  putAll("reviews", payload.snapshot.reviews);
  putAll("achievements", payload.snapshot.achievements);
  putAll("exercises", payload.snapshot.generatedExercises);
  putAll("challenges", payload.snapshot.generatedChallenges);
  putAll("scenarios", payload.snapshot.savedScenarios);
  putAll("missions", payload.snapshot.missions ?? []);
  putAll("upcomingSituations", payload.snapshot.upcomingSituations ?? []);

  await tx.done;
  learnedHalfLivesCache = null;
}

/** Close and drop the cached connection (tests / wipe flow). */
export async function resetConnection(): Promise<void> {
  const pending = dbPromise;
  dbPromise = null;
  eventCounter = 0;
  if (pending) {
    try {
      (await pending).close();
    } catch {
      /* already closed or never opened */
    }
  }
}
