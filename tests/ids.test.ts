import { describe, expect, it } from "vitest";
import { newId } from "@/data/crypto";

// ---------------------------------------------------------------------------
// Local record ids.
//
// `crypto.randomUUID` is secure-context-only and missing in older browsers.
// The app already guards sync for non-secure contexts (cryptoAvailable), so
// adding an upcoming situation must not be the one action that throws on a
// plain-HTTP origin or an older browser.
// ---------------------------------------------------------------------------

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function withCrypto<T>(value: unknown, run: () => T): T {
  const original = Object.getOwnPropertyDescriptor(globalThis, "crypto");
  Object.defineProperty(globalThis, "crypto", { value, configurable: true });
  try {
    return run();
  } finally {
    if (original) Object.defineProperty(globalThis, "crypto", original);
  }
}

describe("newId", () => {
  it("returns a v4 UUID when crypto.randomUUID is available", () => {
    expect(newId()).toMatch(UUID_V4);
  });

  it("falls back to getRandomValues when randomUUID is missing", () => {
    let call = 0;
    const stub = {
      getRandomValues: (bytes: Uint8Array) => {
        call += 1;
        for (let i = 0; i < bytes.length; i += 1) bytes[i] = (i * 37 + call * 13) % 256;
        return bytes;
      },
    };
    withCrypto(stub, () => {
      const first = newId();
      const second = newId();
      expect(first).toMatch(UUID_V4);
      expect(second).toMatch(UUID_V4);
      expect(first).not.toBe(second);
    });
  });

  it("still returns a v4-shaped id when no crypto object exists at all", () => {
    withCrypto(undefined, () => {
      expect(newId()).toMatch(UUID_V4);
    });
  });
});
