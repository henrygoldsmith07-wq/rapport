import { describe, expect, it } from "vitest";
import { open, passphraseStrength, seal } from "@/data/crypto";

describe("passphraseStrength", () => {
  it("rejects anything under twelve characters", () => {
    expect(passphraseStrength("short").ok).toBe(false);
    expect(passphraseStrength("abcdefghijk").ok).toBe(false); // 11 chars
  });

  it("accepts three or more words of any mix", () => {
    expect(passphraseStrength("correct horse battery").ok).toBe(true);
    expect(passphraseStrength("  spaced   out   words  ").ok).toBe(true); // trimmed count
  });

  it("accepts a single word with mixed character classes", () => {
    expect(passphraseStrength("Password123!").ok).toBe(true);
  });

  it("rejects a long single-class word", () => {
    expect(passphraseStrength("aaaaaaaabbbb").ok).toBe(false); // 12 chars, 1 word, 1 class
    expect(passphraseStrength("purple elephants").ok).toBe(false); // 2 words, 2 classes (lowercase + space)
  });

  it("rejects whitespace-only padding that reaches the length minimum", () => {
    expect(passphraseStrength("            ").ok).toBe(false); // 12 spaces, no content
  });

  it("always returns guidance text with the verdict", () => {
    for (const attempt of ["short", "aaaaaaaabbbb", "correct horse battery"]) {
      expect(passphraseStrength(attempt).message.length).toBeGreaterThan(0);
    }
  });
});

describe("seal / open", () => {
  const passphrase = "correct horse battery staple";

  it("round-trips the payload", async () => {
    const data = { snapshot: { skills: { "conv.start": 0.4 } }, events: [1, 2, 3] };
    const sealed = await seal(data, passphrase);
    expect(sealed.version).toBe(1);
    expect(await open(sealed, passphrase)).toEqual(data);
  });

  it("produces a fresh salt and IV each seal", async () => {
    const data = { n: 1 };
    const first = await seal(data, passphrase);
    const second = await seal(data, passphrase);
    expect(first.ciphertext).not.toBe(second.ciphertext);
    expect(first.iv).not.toBe(second.iv);
    expect(first.salt).not.toBe(second.salt);
  });

  it("refuses the wrong passphrase", async () => {
    const sealed = await seal({ secret: "reflection" }, passphrase);
    await expect(open(sealed, "a different passphrase entirely")).rejects.toThrow();
  });

  it("refuses a ciphertext that has been altered", async () => {
    const sealed = await seal({ secret: "reflection" }, passphrase);
    // Keep the base64 well-formed but corrupt the final bytes; the GCM tag
    // must then fail, not merely decode to different plaintext.
    const tampered = { ...sealed, ciphertext: `${sealed.ciphertext.slice(0, -4)}AAAA` };
    await expect(open(tampered, passphrase)).rejects.toThrow();
  });

  it("maps malformed base64 to an honest error instead of a raw DOMException", async () => {
    const sealed = await seal({ secret: "reflection" }, passphrase);
    // WebCrypto's base64 decode throws InvalidCharacterError with the bare
    // message "Invalid character", which would otherwise surface verbatim.
    const malformed = { ...sealed, salt: `${sealed.salt.slice(0, -1)}!` };
    await expect(open(malformed, passphrase)).rejects.toThrow(/malformed/i);
  });
});
