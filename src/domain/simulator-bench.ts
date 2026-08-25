// ---------------------------------------------------------------------------
// Simulator realism benchmark.
//
// Two layers, both deterministic:
//
// 1. Session driver - runs the REAL engine (floor bidding, engagement,
//    turn plans, composeReply wording) against scripted synthetic users of
//    controlled strength, at a pinned difficulty, from a fixed seed.
//
// 2. Difficulty calibration - success rate by difficulty across scenarios
//    and seeds, with the pre-registered empirical ordering check: difficulty
//    5 must produce lower success than 4 -> 3 -> 2 -> 1 while remaining
//    achievable (non-trivial success even at the top).
//
// Plus the blinded human-study pack: condition labels stripped and shuffled,
// rater questions attached, and an aggregator for returned ratings.
// ---------------------------------------------------------------------------

import type { Id, Simulation, SimulationScenario, SimulationTurn } from "./types";
import { evaluateSimulation } from "./evaluation";
import { floorSnapshot, nextSpeaker } from "./floor";
import { composeReply, newMemory, planTurn, updateEngagement, seededRng, shouldEnd } from "./simulator";
import { namesAddressed } from "./addressing";

export type SyntheticUserStrength = "strong" | "average" | "weak";

export interface SessionRun {
  seedKey: string;
  scenarioId: Id;
  difficulty: number;
  userStrength: SyntheticUserStrength;
  turns: SimulationTurn[];
  evaluationScore: number | null;
  performedWell: boolean | null;
}

const STRONG_FOLLOWUPS = [
  "What happened next with that?",
  "How did that leave you feeling about it?",
  "What was the hardest part of that for you?",
];
const WEAK_REPLIES = ["Yeah.", "Cool.", "Right, sure.", "Hmm okay."];

function syntheticUserReply(
  strength: SyntheticUserStrength,
  lastCharacterText: string,
  rng: () => number,
  turnIndex: number,
): string {
  if (strength === "weak") return WEAK_REPLIES[Math.floor(rng() * WEAK_REPLIES.length)] ?? "Yeah.";
  if (strength === "strong" && lastCharacterText) {
    const words = lastCharacterText.split(/\s+/).filter((w) => w.length > 4);
    const anchor = words[Math.floor(rng() * Math.max(1, words.length - 1))] ?? "that";
    return STRONG_FOLLOWUPS[turnIndex % STRONG_FOLLOWUPS.length]?.replace(/that\b/i, anchor.toLowerCase()) ?? "Tell me more.";
  }
  if (strength === "average") {
    return turnIndex % 2 === 0 ? STRONG_FOLLOWUPS[turnIndex % STRONG_FOLLOWUPS.length] ?? "Go on." : "That makes sense, honestly.";
  }
  return "How have things been going?";
}
export function simulateSession(
  scenario: SimulationScenario,
  difficulty: number,
  strength: SyntheticUserStrength,
  seedKey: string,
  maxTurns = 16,
): SessionRun {
  const rng = seededRng(seedKey);
  const memories = new Map<string, ReturnType<typeof newMemory>>();
  for (const c of scenario.characters) memories.set(c.id, newMemory(c));

  const turns: SimulationTurn[] = [];
  let turnIndex = 0;
  const push = (turn: Omit<SimulationTurn, "id" | "simulationId" | "createdAt">) => {
    turns.push({
      ...turn,
      id: `${seedKey}-t${turn.index}`,
      simulationId: seedKey,
      createdAt: new Date(Date.UTC(2026, 5, 1, 9, turn.index)).toISOString(),
    });
  };

  push({ index: turnIndex, speaker: "user", text: syntheticUserReply(strength, "", rng, 0), characterId: undefined });
  turnIndex += 1;

  while (turnIndex < maxTurns && !shouldEnd({ turns, startedAt: turns[0]?.createdAt ?? "", endedAt: undefined } as Simulation)) {
    const working: Simulation = {
      id: seedKey,
      userId: "bench",
      scenarioId: scenario.id,
      scenario,
      mode: "text",
      startedAt: turns[0]?.createdAt ?? "",
      deliveredDifficulty: difficulty,
      assistLevel: "none",
      turns,
    };
    const snapshot = floorSnapshot(working);
    const next = nextSpeaker(scenario, memories, snapshot, difficulty, rng);
    if (next.speaker === "user") {
      const lastChar = [...turns].reverse().find((t) => t.speaker === "character");
      push({ index: turnIndex, speaker: "user", text: syntheticUserReply(strength, lastChar?.text ?? "", rng, turnIndex), characterId: undefined });
    } else {
      const speaker = scenario.characters.find((c) => c.id === next.speaker);
      if (!speaker) { turnIndex += 1; continue; }
      const memory = memories.get(speaker.id) ?? newMemory(speaker);
      memories.set(speaker.id, memory);
      const plan = planTurn(speaker, memory, turns.length, difficulty, rng);
      const named = namesAddressed(turns[turns.length - 1]?.text ?? "", scenario);
      for (const c of scenario.characters) {
        const mem = memories.get(c.id)!;
        memories.set(c.id, updateEngagement(mem, turns[turns.length - 1]?.text ?? "", speaker.name, {
          addressed: named.includes(c.id),
          addressedAnyone: named.length > 0,
          groupSize: scenario.characters.length,
        }));
      }
      push({
        index: turnIndex,
        speaker: "character",
        characterId: speaker.id,
        text: composeReply(speaker, memory, plan, lastUserCharText(turns), rng),
        characterId2: undefined,
      } as never);
    }
    turnIndex += 1;
  }

  const fullSimulation: Simulation = {
    id: seedKey,
    userId: "bench",
    scenarioId: scenario.id,
    scenario,
    mode: "text",
    startedAt: turns[0]?.createdAt ?? "",
    endedAt: new Date(Date.UTC(2026, 5, 1, 10)).toISOString(),
    deliveredDifficulty: difficulty,
    assistLevel: "none",
    turns,
  };
  const evaluation = evaluateSimulation(fullSimulation, `eval-${seedKey}`, fullSimulation.endedAt!);
  const overall = evaluation.scores.reduce((sum, s) => sum + s.score, 0) / Math.max(1, evaluation.scores.length);
  return {
    seedKey,
    scenarioId: scenario.id,
    difficulty,
    userStrength: strength,
    turns,
    evaluationScore: Number(overall.toFixed(3)),
    performedWell: overall >= 0.6,
  };
}

function lastUserCharText(turns: SimulationTurn[]): string | null {
  return [...turns].reverse().find((t) => t.speaker === "user")?.text ?? null;
}
export interface DifficultyCalibrationRow {
  difficulty: number;
  runs: number;
  successRate: number | null;
  meanScore: number | null;
}

export interface DifficultyCalibrationReport {
  rows: DifficultyCalibrationRow[];
  monotonic: boolean;
  violations: { at: number; higher: number; lower: number }[];
  achievableAtTop: boolean;
  verdict: string;
}

const ACHIEVABLE_FLOOR = 0.15;

/**
 * Run the full grid: every scenario x strength x seed at each difficulty,
 * then check the pre-registered ordering (success falls as difficulty rises)
 * and achievability (difficulty 5 still produces some successes).
 */
export function difficultyCalibrationReport(
  scenarios: SimulationScenario[],
  runSession: (scenario: SimulationScenario, difficulty: number, seedKey: string) => SessionRun,
  opts: { difficulties?: number[]; seedsPerCell?: number } = {},
): DifficultyCalibrationReport {
  const levels = opts.difficulties ?? [1, 2, 3, 4, 5];
  const seeds = opts.seedsPerCell ?? 4;
  const strengths: SyntheticUserStrength[] = ["strong", "average", "weak"];
  const rows: DifficultyCalibrationRow[] = [];

  for (const difficulty of levels) {
    let runs = 0;
    let successes = 0;
    let scoreSum = 0;
    let scoredRuns = 0;
    for (const scenario of scenarios) {
      for (const strength of strengths) {
        for (let s = 0; s < seeds; s += 1) {
          const run = runSession(scenario, difficulty, `${scenario.id}-${strength}-${s}`);
          runs += 1;
          if (run.evaluationScore !== null) {
            scoreSum += run.evaluationScore;
            scoredRuns += 1;
          }
          if (run.performedWell === true) successes += 1;
        }
      }
    }
    rows.push({
      difficulty,
      runs,
      successRate: runs === 0 ? null : Number((successes / runs).toFixed(3)),
      meanScore: scoredRuns === 0 ? null : Number((scoreSum / scoredRuns).toFixed(3)),
    });
  }

  // Monotonicity: each level must not exceed the one below it.
  const violations: { at: number; higher: number; lower: number }[] = [];
  for (let i = 1; i < rows.length; i += 1) {
    const higher = rows[i - 1]!;
    const lower = rows[i]!;
    if (higher.successRate !== null && lower.successRate !== null && lower.successRate > higher.successRate + 0.02) {
      violations.push({ at: lower.difficulty, higher: higher.difficulty, lower: lower.successRate });
    }
  }
  const topRow = rows[rows.length - 1]!;
  const achievableAtTop = topRow.successRate !== null && topRow.successRate >= ACHIEVABLE_FLOOR;

  const monotonic = violations.length === 0;
  let verdict: string;
  if (!monotonic && !achievableAtTop) {
    verdict = "Difficulty is neither ordered nor achievable at the top — recalibrate before trusting it.";
  } else if (!monotonic) {
    verdict = `Difficulty ordering violated at ${violations.map((v) => v.at).join(", ")} — those levels need recalibration.`;
  } else if (!achievableAtTop) {
    verdict = "Ordered, but difficulty 5 is effectively unwinnable — soften the top end.";
  } else {
    verdict = "Difficulty calibration confirmed: success falls monotonically with difficulty while remaining achievable throughout.";
  }

  return { rows, monotonic, violations, achievableAtTop, verdict };
}
export interface BlindedRatingItem {
  itemId: string;
  /** Transcript rendered as readable turns. No provenance, no condition label. */
  transcriptText: string;
}

export interface BlindedRatingPack {
  packId: string;
  /** Shuffled presentation order; the mapping is kept OUT of the rater copy. */
  items: BlindedRatingItem[];
  questions: string[];
}

export const REALISM_QUESTIONS = [
  "Did the partner behave consistently?",
  "Was the difficulty believable?",
  "Did their reactions respond to what you/the user said?",
  "Did the interaction become unrealistically helpful?",
  "Did the character repeat itself?",
  "Could you game it (would repeating a trick work)?",
  "Did group speakers feel distinct from each other?",
  "Did the conversation flow naturally?",
] as const;

/**
 * Blind and shuffle transcripts into a rater pack. The caller keeps the
 * returned key mapping private; raters see only items + questions.
 */
export function buildBlindedRatingPack(
  packId: string,
  labelled: { condition: string; transcriptText: string }[],
  shuffleSeed = 42,
): { packId: string; pack: BlindedRatingPack; key: { itemId: string; condition: string }[] } {
  let state = shuffleSeed >>> 0;
  const next = () => ((state = (state * 1664525 + 1013904223) >>> 0) / 4294967296);
  const withIds = labelled.map((entry, index) => ({
    itemId: `item-${index}`,
    condition: entry.condition,
    transcriptText: entry.transcriptText,
  }));
  // Fisher-Yates with the seeded RNG.
  for (let i = withIds.length - 1; i > 0; i -= 1) {
    const j = Math.floor(next() * (i + 1));
    [withIds[i], withIds[j]] = [withIds[j]!, withIds[i]!];
  }
  const pack: BlindedRatingPack = {
    packId,
    items: withIds.map(({ itemId, transcriptText }) => ({ itemId, transcriptText })),
    questions: [...REALISM_QUESTIONS],
  };
  return {
    packId,
    pack,
    key: withIds.map(({ itemId, condition }) => ({ itemId, condition })),
  };
}

export interface RatingResponse {
  itemId: string;
  /** 1-5 per question, aligned with REALISM_QUESTIONS order. */
  ratings: (number | null)[];
}

export interface ConditionRatings {
  condition: string;
  responses: number;
  meanPerQuestion: (number | null)[];
  overallMean: number | null;
}

/** Aggregate returned ratings back into per-condition means via the key. */
export function aggregateRatings(
  key: { itemId: string; condition: string }[],
  responses: RatingResponse[],
): ConditionRatings[] {
  const conditions = [...new Set(key.map((k) => k.condition))];
  return conditions.map((condition) => {
    const itemIds = new Set(key.filter((k) => k.condition === condition).map((k) => k.itemId));
    const relevant = responses.filter((r) => itemIds.has(r.itemId));
    const perQuestion: (number | null)[] = [];
    const questionCount = Math.max(0, ...responses.map((r) => r.ratings.length));
    for (let q = 0; q < questionCount; q += 1) {
      const values = relevant.map((r) => r.ratings[q]).filter((v): v is number => typeof v === "number");
      perQuestion.push(values.length === 0 ? null : Number((values.reduce((a, b) => a + b, 0) / values.length).toFixed(2)));
    }
    const all = perQuestion.filter((v): v is number => v !== null);
    return {
      condition,
      responses: relevant.length,
      meanPerQuestion: perQuestion,
      overallMean: all.length === 0 ? null : Number((all.reduce((a, b) => a + b, 0) / all.length).toFixed(2)),
    };
  });
}
