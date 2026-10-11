import type { VoiceTurnMetrics } from "./types";

// ---------------------------------------------------------------------------
// Voice practice metrics.
//
// Hard constraint, enforced by the shape of this module: the only inputs are a
// transcript, its word timings and pause lengths. No audio features â€” no pitch,
// timbre, formants, energy â€” are extracted or stored anywhere. That is not an
// oversight to be optimised later; it is what makes it structurally impossible
// for this code to infer accent, gender, age, health or emotional state from a
// user's voice.
//
// What is left is mechanics: pace, fillers, pauses, length, turn share. All
// actionable, all things a person can change on purpose, none of them a
// judgement about the speaker.
// ---------------------------------------------------------------------------

/** Fillers as spoken. "Like" and "so" are contextual and only counted mid-sentence. */
const HARD_FILLERS = ["um", "uh", "erm", "ah", "mm"];
const SOFT_FILLERS = ["like", "you know", "i mean", "basically", "literally", "sort of", "kind of", "right"];

export interface TranscriptWord {
  word: string;
  /** Milliseconds from the start of the turn. */
  startMs: number;
  endMs: number;
}

export const LONG_PAUSE_MS = 1500;

/** Conversational English sits around here; outside it, pace is worth mentioning. */
export const COMFORTABLE_WPM = { min: 120, max: 175, ideal: 150 };

/**
 * How much of the turn the transcript actually accounts for, 0-1: words
 * produced against the words a normal speaking rate would produce in the same
 * span, further reduced by the share of the turn that carries word-level
 * timing at all (a long mid-turn dropout is missing transcript, not a pause).
 *
 * This is the single definition of "is there enough here to measure?", and it
 * lives in the measurement module so the advice below and the confidence
 * grading in voice-confidence.ts use the same number rather than each keeping
 * a copy. A precise pace figure computed from a transcript that only caught a
 * fraction of the turn is a fabricated number, and stopping one from being
 * shown is the entire point of the confidence layer.
 *
 * `usableSpeechMs` defaults to the whole turn, which is the honest assumption
 * when the caller has no word-level timing to compare against.
 */
export function transcriptCoverage(wordCount: number, durationMs: number, usableSpeechMs = durationMs): number {
  if (durationMs <= 0 || wordCount <= 0) return 0;
  const expectedWords = Math.max(1, Math.round((durationMs / 60_000) * COMFORTABLE_WPM.ideal));
  const density = Math.min(1, wordCount / expectedWords);
  const spanned = Math.max(0, Math.min(1, usableSpeechMs / durationMs));
  return Math.max(0, Math.min(1, density * spanned));
}

export function analyseTurn(words: TranscriptWord[], durationMs?: number): VoiceTurnMetrics {
  if (words.length === 0) {
    return {
      durationMs: durationMs ?? 0,
      wordCount: 0,
      wordsPerMinute: 0,
      fillerCount: 0,
      fillerWords: [],
      longPauseCount: 0,
      longestPauseMs: 0,
    };
  }

  const first = words[0];
  const last = words[words.length - 1];
  const spanMs = durationMs ?? (first && last ? last.endMs - first.startMs : 0);
  const minutes = Math.max(spanMs, 1) / 60_000;

  let longPauseCount = 0;
  let longestPauseMs = 0;
  for (let i = 1; i < words.length; i += 1) {
    const previous = words[i - 1];
    const current = words[i];
    if (!previous || !current) continue;
    const gap = current.startMs - previous.endMs;
    if (gap > longestPauseMs) longestPauseMs = gap;
    if (gap >= LONG_PAUSE_MS) longPauseCount += 1;
  }

  const found: string[] = [];
  const lower = words.map((item) => item.word.toLowerCase().replace(/[^a-z']/g, ""));
  for (let i = 0; i < lower.length; i += 1) {
    const word = lower[i];
    if (!word) continue;
    if (HARD_FILLERS.includes(word)) {
      found.push(word);
      continue;
    }
    const pair = `${word} ${lower[i + 1] ?? ""}`.trim();
    if (SOFT_FILLERS.includes(pair)) {
      found.push(pair);
      i += 1;
      continue;
    }
    // "like" only counts as a filler away from a sentence boundary.
    if (SOFT_FILLERS.includes(word) && i > 0 && i < lower.length - 1) found.push(word);
  }

  return {
    durationMs: spanMs,
    wordCount: words.length,
    wordsPerMinute: Math.round(words.length / minutes),
    fillerCount: found.length,
    fillerWords: [...new Set(found)],
    longPauseCount,
    longestPauseMs,
  };
}

export interface VoiceFeedback {
  /** Plain observations, each tied to a number the user can check. */
  observations: string[];
  /** At most one thing to change next time. */
  suggestion: string | null;
  /**
   * How much of the spoken turn the transcript accounted for, 0-1. Below the
   * usable floor the numbers above are estimates from a partial transcript, and
   * the UI says so rather than presenting them as measurements.
   */
  coverage: number;
  /** True when coverage is too low for the figures to be worth acting on. */
  thin: boolean;
}

/** Below this share of the turn, a pace figure is an artefact of what was caught. */
const USABLE_COVERAGE = 0.5;

/**
 * Turn metrics into advice. Ranked so only the most useful item is surfaced:
 * being told four things about your voice at once changes none of them.
 *
 * Advice is only given when the transcript covers enough of the turn to support
 * it. A suggestion to slow down, derived from a pace figure the transcript
 * cannot actually support, is worse than no suggestion: it asks the user to
 * change something on the strength of a measurement error.
 */
export function feedbackFor(metrics: VoiceTurnMetrics[]): VoiceFeedback {
  const usable = metrics.filter((item) => item.wordCount >= 8);
  if (usable.length === 0) {
    return {
      observations: ["Not enough speech yet to say anything useful."],
      suggestion: null,
      coverage: 0,
      thin: true,
    };
  }

  const totalWords = usable.reduce((sum, item) => sum + item.wordCount, 0);
  const totalDuration = usable.reduce((sum, item) => sum + item.durationMs, 0);
  const totalMinutes = totalDuration / 60_000;
  const wpm = Math.round(totalWords / Math.max(totalMinutes, 0.01));
  const fillers = usable.reduce((sum, item) => sum + item.fillerCount, 0);
  const fillersPer100 = (fillers / totalWords) * 100;
  const longPauses = usable.reduce((sum, item) => sum + item.longPauseCount, 0);
  const averageWords = Math.round(totalWords / usable.length);
  const share = usable[0]?.turnShare;
  const coverage = transcriptCoverage(totalWords, totalDuration);
  const thin = coverage < USABLE_COVERAGE;

  const observations = [
    `Around ${wpm} words per minute across ${usable.length} turn${usable.length === 1 ? "" : "s"}.`,
    `${fillers} filler${fillers === 1 ? "" : "s"} (${fillersPer100.toFixed(1)} per 100 words).`,
    `Average reply ${averageWords} words${longPauses > 0 ? `, ${longPauses} pause${longPauses === 1 ? "" : "s"} over 1.5 seconds` : ""}.`,
  ];
  if (share !== undefined) observations.push(`You spoke for about ${Math.round(share * 100)}% of the exchange.`);

  // A thin transcript still has a word count and a duration, but the pace they
  // imply may be measuring the recogniser rather than the speaker. Say so
  // without asserting which â€” a slow deliberate speaker and a dropped
  // transcript look identical from here â€” and do not turn it into advice.
  if (thin) {
    observations.push(
      `Only about ${Math.round(coverage * 100)}% of this turn's length is accounted for by transcribed words, so the pace figure above may reflect what the recogniser caught rather than how you actually spoke. Treat it as a rough indication.`,
    );
    return { observations, suggestion: null, coverage, thin: true };
  }

  // One suggestion, chosen by which measure is furthest outside a comfortable range.
  const candidates: { severity: number; text: string }[] = [];
  if (wpm > COMFORTABLE_WPM.max) {
    candidates.push({
      severity: (wpm - COMFORTABLE_WPM.max) / 50,
      text: `You are running fast at ${wpm} wpm. Pick the one sentence carrying your point and slow down for that â€” not the whole turn.`,
    });
  }
  if (wpm < COMFORTABLE_WPM.min) {
    candidates.push({
      severity: (COMFORTABLE_WPM.min - wpm) / 50,
      text: `At ${wpm} wpm you are quite deliberate. That is fine for emphasis; check it is not the whole turn.`,
    });
  }
  if (fillersPer100 > 6) {
    candidates.push({
      severity: (fillersPer100 - 6) / 6,
      text: `Fillers are running at ${fillersPer100.toFixed(1)} per 100 words. The replacement is a pause, not a faster start â€” try stopping instead of saying "um".`,
    });
  }
  if (averageWords > 90) {
    candidates.push({
      severity: (averageWords - 90) / 60,
      text: `Replies are averaging ${averageWords} words. Landing them with a question would give each turn an ending.`,
    });
  }
  if (averageWords < 8) {
    candidates.push({
      severity: (8 - averageWords) / 8,
      text: `Replies are averaging ${averageWords} words, which leaves the other person doing the work. One extra sentence of substance usually makes the point land.`,
    });
  }

  const best = candidates.sort((a, b) => b.severity - a.severity)[0];
  return {
    observations,
    suggestion: best?.text ?? "Pace, fillers and reply length are all in a comfortable range.",
    coverage,
    thin: false,
  };
}

/**
 * How the conversation changed as it went, in one or two plain sentences â€”
 * "Your answers became shorter and more direct." rather than a dashboard of
 * speech statistics. Deliberately says nothing about personality, emotion,
 * accent or quality; only about mechanics the user can change.
 */
export function voiceTrendLines(metrics: VoiceTurnMetrics[]): string[] {
  const usable = metrics.filter((item) => item.wordCount >= 4);
  if (usable.length < 4) return [];
  const half = Math.floor(usable.length / 2);
  const earlier = usable.slice(0, half);
  const later = usable.slice(half);
  const mean = (items: VoiceTurnMetrics[], read: (item: VoiceTurnMetrics) => number): number =>
    items.reduce((sum, item) => sum + read(item), 0) / items.length;

  const lines: string[] = [];
  const earlierWords = mean(earlier, (item) => item.wordCount);
  const laterWords = mean(later, (item) => item.wordCount);
  if (earlierWords >= 25 && laterWords <= earlierWords * 0.7) {
    lines.push("Your answers became shorter and more direct as the conversation went on.");
  } else if (earlierWords < 20 && laterWords >= earlierWords * 1.5 && laterWords >= 25) {
    lines.push("You gave more to work with as the conversation went on than at the start.");
  }

  const earlierGap = mean(earlier, (item) => item.longestPauseMs);
  const laterGap = mean(later, (item) => item.longestPauseMs);
  if (laterGap >= earlierGap + 400) {
    lines.push("You left more space before replying later in the conversation.");
  }

  const earlierFillers = mean(earlier, (item) => item.fillerCount / Math.max(item.wordCount, 1));
  const laterFillers = mean(later, (item) => item.fillerCount / Math.max(item.wordCount, 1));
  if (earlierFillers > 0.02 && laterFillers <= earlierFillers * 0.6) {
    lines.push("Fillers dropped as the conversation went on.");
  }

  return lines.slice(0, 2);
}

/** Turn share across a conversation, added to each turn's metrics. */
export function withTurnShare(userMetrics: VoiceTurnMetrics[], characterWordCount: number): VoiceTurnMetrics[] {
  const userWords = userMetrics.reduce((sum, item) => sum + item.wordCount, 0);
  const total = userWords + characterWordCount;
  if (total === 0) return userMetrics;
  const share = userWords / total;
  return userMetrics.map((item) => ({ ...item, turnShare: share }));
}

/**
 * Browser speech recognition gives words without timings in some engines. This
 * synthesises plausible timings from the turn duration so the pace figure is
 * still available, and marks nothing else â€” pauses are reported as unknown
 * rather than invented.
 */
export function wordsFromTranscript(text: string, durationMs: number): TranscriptWord[] {
  const parts = text.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return [];
  const per = durationMs / parts.length;
  return parts.map((word, index) => ({
    word,
    startMs: Math.round(index * per),
    endMs: Math.round((index + 1) * per),
  }));
}
