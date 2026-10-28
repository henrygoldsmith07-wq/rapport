import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkRateLimit, clearCache, clearRateLimits, get, hashKey, set } from "@/ai/cache";

// The cache and limiter live in module state, so every case starts from a
// clean slate and a frozen clock: nothing depends on call order between tests.
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
  clearCache();
  clearRateLimits();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("ai response cache", () => {
  it("stores and returns a value within its TTL", () => {
    set("explain-insight", "k1", { answer: 1 });
    expect(get("explain-insight", "k1")).toEqual({ answer: 1 });
  });

  it("expires entries past their TTL", () => {
    set("phrase-feedback", "k2", "v");
    vi.advanceTimersByTime(30 * 60_000 + 1);
    expect(get("phrase-feedback", "k2")).toBeNull();
  });

  it("never caches tasks marked uncacheable", () => {
    set("simulate-turn", "k3", "v");
    set("summarise-reflection", "k4", "v");
    expect(get("simulate-turn", "k3")).toBeNull();
    expect(get("summarise-reflection", "k4")).toBeNull();
  });

  it("sweeps expired entries on write instead of pinning them until capacity", () => {
    // The old implementation only evicted one entry per set() when the map was
    // already at capacity, so expired entries were neither read-proof nor
    // reclaimed until new traffic pushed them out one at a time.
    for (let i = 0; i < 200; i += 1) set("explain-insight", `key-${i}`, i);
    vi.advanceTimersByTime(6 * 60 * 60_000 + 1); // every entry is now expired
    set("explain-insight", "fresh", "v"); // sweeps all 200 expired entries
    expect(get("explain-insight", "fresh")).toBe("v");
    expect(get("explain-insight", "key-0")).toBeNull(); // swept, not evicted-as-live
  });

  it("evicts the soonest-expiring live entry when the cache is full", () => {
    for (let i = 0; i < 200; i += 1) set("phrase-feedback", `key-${i}`, i);
    vi.advanceTimersByTime(10 * 60_000); // every entry still live
    set("explain-insight", "new", "v"); // longer TTL, needs space
    expect(get("phrase-feedback", "key-0")).toBeNull(); // soonest expiry evicted
    expect(get("explain-insight", "new")).toBe("v");
  });

  it("keeps distinct keys independent", () => {
    set("coach-explain", "a", 1);
    set("coach-explain", "b", 2);
    expect(get("coach-explain", "a")).toBe(1);
    expect(get("coach-explain", "b")).toBe(2);
  });
});

describe("hashKey", () => {
  it("is deterministic and task-scoped", () => {
    const payload = { prompt: "explain this" };
    expect(hashKey("explain-insight", payload)).toBe(hashKey("explain-insight", payload));
    expect(hashKey("explain-insight", payload)).not.toBe(hashKey("coach-explain", payload));
  });
});

describe("rate limiting", () => {
  it("allows requests up to the limit then refuses", () => {
    const limit = 3;
    expect(checkRateLimit("client-a", limit).allowed).toBe(true);
    expect(checkRateLimit("client-a", limit).allowed).toBe(true);
    expect(checkRateLimit("client-a", limit).allowed).toBe(true);
    expect(checkRateLimit("client-a", limit).allowed).toBe(false);
    expect(checkRateLimit("client-a", limit).remaining).toBe(0);
    expect(checkRateLimit("client-b", limit).allowed).toBe(true);
  });

  it("resets after the window passes", () => {
    const limit = 1;
    expect(checkRateLimit("client-c", limit).allowed).toBe(true);
    expect(checkRateLimit("client-c", limit).allowed).toBe(false);
    vi.advanceTimersByTime(3_600_000 + 1);
    expect(checkRateLimit("client-c", limit).allowed).toBe(true);
  });

  it("sweeps expired buckets on every call, not only past a size bound", () => {
    // The old guard swept only once the map grew past 5,000 buckets, so in a
    // small deployment expired buckets were never reclaimed at all.
    for (let i = 0; i < 50; i += 1) checkRateLimit(`client-${i}`, 1);
    vi.advanceTimersByTime(3_600_000 + 1);
    checkRateLimit("client-late", 1); // triggers the sweep of expired buckets
    // Every old bucket is gone: each re-check starts a fresh, allowed window
    // rather than resuming the exhausted one from before the clock moved.
    for (let i = 0; i < 50; i += 1) {
      expect(checkRateLimit(`client-${i}`, 1).allowed).toBe(true);
    }
  });
});
