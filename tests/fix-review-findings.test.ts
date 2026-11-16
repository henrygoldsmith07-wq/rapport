import { describe, expect, it } from "vitest";
import { callerKey, POST } from "@/app/api/ai/route";
import { open, seal } from "@/data/crypto";
import type { SealedPayload } from "@/data/crypto";
import { isStrictlyNewer } from "@/data/sync";

// ---------------------------------------------------------------------------
// Regressions from the 16 Nov 2026 review of this repository.
//
// Each test fails on the code before the corresponding fix:
//  - `open` ignored the version it was given, so an unknown version attempted
//    a decrypt and surfaced a misleading passphrase error.
//  - the AI route measured `raw.length` (UTF-16 characters), so a multi-byte
//    body could exceed the byte limit and still be accepted.
//  - the sync conflict guard compared ISO timestamps as strings, so the same
//    instant written as `Z` and as `+00:00` looked unequal.
// ---------------------------------------------------------------------------

describe("sealed payload versions", () => {
  const PASSPHRASE = "three unrelated words for sync";

  it("round-trips a version 1 blob", async () => {
    const sealed = await seal({ hello: "world" }, PASSPHRASE);
    expect(sealed.version).toBe(1);
    await expect(open<{ hello: string }>(sealed, PASSPHRASE)).resolves.toEqual({ hello: "world" });
  });

  it("rejects an unknown version explicitly instead of reporting a bad passphrase", async () => {
    const sealed = await seal({ hello: "world" }, PASSPHRASE);
    const future = { ...sealed, version: 2 } as unknown as SealedPayload;
    await expect(open(future, PASSPHRASE)).rejects.toThrow(/Unsupported sealed payload version 2/);
  });
});

describe("AI route body limit", () => {
  it("counts bytes, not characters, so a multi-byte body over 64 KiB is rejected", async () => {
    // 20,000 emoji: 20,000 UTF-16 code units but 80,000 UTF-8 bytes.
    const body = "😀".repeat(20_000);
    const request = new Request("http://localhost/api/ai", { method: "POST", body });
    const response = await POST(request);
    expect(response.status).toBe(413);
  });

  it("still accepts a small non-ASCII body", async () => {
    const request = new Request("http://localhost/api/ai", {
      method: "POST",
      body: JSON.stringify({ request: { task: "coach-explain", question: "café" } }),
    });
    const response = await POST(request);
    expect(response.status).not.toBe(413);
  });

  it("rejects a JSON null body with 400 instead of throwing a 500", async () => {
    const request = new Request("http://localhost/api/ai", { method: "POST", body: "null" });
    const response = await POST(request);
    expect(response.status).toBe(400);
  });
});

describe("AI route caller key", () => {
  const requestWith = (headers: Record<string, string>) =>
    new Request("http://localhost/api/ai", { method: "POST", headers, body: "{}" });

  it("ignores the client-controlled user agent", () => {
    const one = callerKey(requestWith({ "cf-connecting-ip": "203.0.113.7", "user-agent": "browser-one" }));
    const two = callerKey(requestWith({ "cf-connecting-ip": "203.0.113.7", "user-agent": "rotated-agent" }));
    expect(one).toBe(two);
  });

  it("separates different edge-supplied IPs", () => {
    const one = callerKey(requestWith({ "cf-connecting-ip": "203.0.113.7" }));
    const two = callerKey(requestWith({ "cf-connecting-ip": "203.0.113.8" }));
    expect(one).not.toBe(two);
  });
});

describe("sync conflict timestamps", () => {
  it("treats the same instant in Z and +00:00 forms as equal", () => {
    expect(isStrictlyNewer("2026-11-16T13:00:00.000Z", "2026-11-16T13:00:00+00:00")).toBe(false);
    expect(isStrictlyNewer("2026-11-16T13:00:00+00:00", "2026-11-16T13:00:00.000Z")).toBe(false);
  });

  it("still detects a genuinely newer timestamp across formats", () => {
    expect(isStrictlyNewer("2026-11-16T14:00:00.000Z", "2026-11-16T13:00:00+00:00")).toBe(true);
    expect(isStrictlyNewer("2026-11-16T12:00:00+00:00", "2026-11-16T13:00:00.000Z")).toBe(false);
  });

  it("does not guess when a timestamp cannot be parsed", () => {
    expect(isStrictlyNewer("not a date", "2026-11-16T13:00:00Z")).toBe(false);
  });
});
