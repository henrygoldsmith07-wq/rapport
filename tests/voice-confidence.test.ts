import { describe, expect, it } from "vitest";
import {
  assessVoiceQuality,
  attachConfidence,
  benchmarkVoicePipeline,
  confidenceForVoice,
  degradeTranscript,
  fixtureTranscript,
} from "@/domain/voice-confidence";
import { analyseTurn, feedbackFor, wordsFromTranscript } from "@/domain/voice";

describe("input quality assessment", () => {
  it("rates a full clean transcript as high confidence with strong basis", () => {
    // 150 words @150wpm = 60s... need >= 2min for high: use 320 words over ~128s.
    const words = fixtureTranscript({ words: 330, wpm: 150 });
    const quality = assessVoiceQuality(words, 132_000);
    const metrics = analyseTurn(words, 132_000);
    const [pace] = attachConfidence({ ...metrics }, quality);
    expect(pace!.confidence).toBe("high");
    expect(pace!.basis[0]).toContain("usable speech");
    expect(pace!.basis.join(" ")).toMatch(/transcript coverage/);
  });
  it("drops to low confidence when coverage collapses", () => {
    // 30 words spread thin over a long turn: density near zero.
    const words = fixtureTranscript({ words: 20, wpm: 150 });
    const quality = assessVoiceQuality(words, 120_000);
    const metrics = analyseTurn(words, 120_000);
    const [pace] = attachConfidence({ ...metrics }, quality);
    expect(pace!.confidence).toBe("low");
  });

  it("flags timing anomalies (overlapping/negative gaps)", () => {
    const base = fixtureTranscript({ words: 100, wpm: 150 });
    const broken = base.map((w, i) => (i === 5 ? { ...w, startMs: Math.max(0, w.startMs - 5000) } : w));
    const quality = assessVoiceQuality(broken, 45_000);
    expect(quality.anomalies).toBeGreaterThan(0);
  });
});

describe("pipeline validation bench (ground-truth fixtures)", () => {
  const bench = benchmarkVoicePipeline();

  it("finds planted fillers", () => {
    expect(bench.fillerRecall ?? 0).toBeGreaterThanOrEqual(0.8);
  });

  it("keeps pace error within tolerance under transcription degradation", () => {
    expect(bench.paceErrorPct ?? 1).toBeLessThanOrEqual(0.15);
  });

  it("measures the planted 1600ms pause", () => {
    expect(bench.pauseMeasurementOk).toBe(true);
  });

  it("marks interrupted speech as not-high confidence", () => {
    expect(bench.interruptedSpeechFlagged).toBe(true);
  });
});

describe("degradation helper", () => {
  it("actually removes and corrupts words", () => {
    const clean = fixtureTranscript({ words: 200, wpm: 150 });
    const degraded = degradeTranscript(clean, 0.3, 0.3);
    expect(degraded.length).toBeLessThan(clean.length);
    expect(degraded.some((w) => w.word === "???")).toBe(true);
  });
});

describe("thin transcripts do not become advice", () => {
  it("gives no suggestion from a transcript that covers little of the turn", () => {
    // 12 words spread over 30 seconds: enough words to pass the old gate, but
    // only ~19% coverage. The advice path must refuse to act on it.
    const words = wordsFromTranscript("yeah I think so maybe we could do that on friday if you like", 30_000);
    const feedback = feedbackFor([analyseTurn(words, 30_000)]);
    expect(feedback.thin).toBe(true);
    expect(feedback.suggestion).toBeNull();
    // And it says why, rather than quietly withholding the suggestion.
    expect(feedback.observations.join(" ")).toMatch(/accounted for by transcribed words|rough indication/i);
  });

  it("still advises when the transcript covers the turn", () => {
    // 150 words over 60s is 150 wpm at full coverage — a normal, measurable turn.
    const words = fixtureTranscript({ words: 150, wpm: 150 });
    const feedback = feedbackFor([analyseTurn(words, 60_000)]);
    expect(feedback.thin).toBe(false);
    expect(feedback.observations.join(" ")).not.toMatch(/rough indication/i);
  });

  it("uses one coverage definition for grading and for advice", () => {
    // The same turn must not be simultaneously "low confidence" for one caller
    // and "fine to advise on" for the other.
    const words = wordsFromTranscript("yeah I think so maybe we could do that on friday if you like", 30_000);
    const quality = assessVoiceQuality(words, 30_000);
    const feedback = feedbackFor([analyseTurn(words, 30_000)]);
    expect(quality.coverage).toBeCloseTo(feedback.coverage, 2);
    expect(confidenceForVoice(quality)).toBe("low");
    expect(feedback.thin).toBe(true);
  });
});
