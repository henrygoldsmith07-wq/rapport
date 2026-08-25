import { describe, expect, it } from "vitest";
import {
  assessVoiceQuality,
  attachConfidence,
  benchmarkVoicePipeline,
  degradeTranscript,
  fixtureTranscript,
} from "@/domain/voice-confidence";
import { analyseTurn } from "@/domain/voice";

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
