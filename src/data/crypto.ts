// ---------------------------------------------------------------------------
// End-to-end encryption for sync.
//
// Sync is optional. When it is on, the server stores one opaque blob per user
// and cannot read any of it: the key is derived from a passphrase that never
// leaves the device, using PBKDF2-SHA-256, and the payload is sealed with
// AES-GCM.
//
// This matters more here than in most apps. The synced data is a record of
// someone's difficult conversations, what they find hard about talking to
// people, and what they wrote about it afterwards. Server-side encryption
// would make that readable by anyone who could read the database; this makes it
// readable by nobody but the user.
//
// The trade-off is stated plainly in the UI: lose the passphrase and the synced
// copy is unrecoverable. There is no reset, because a reset would mean the
// server could decrypt.
// ---------------------------------------------------------------------------

const SEAL_VERSION = 1 as const;

interface KdfParams {
  iterations: number;
  saltBytes: number;
  ivBytes: number;
}

/**
 * KDF and AEAD parameters, keyed by the version recorded in the sealed blob.
 * `open` derives with the parameters the writer used, so a future change adds
 * a new entry here instead of silently breaking blobs written by older code.
 */
const KDF_PARAMS: Record<number, KdfParams> = {
  1: { iterations: 310_000, saltBytes: 16, ivBytes: 12 },
};

function paramsFor(version: number): KdfParams {
  const params = KDF_PARAMS[version];
  if (!params) {
    throw new Error(`Unsupported sealed payload version ${version}. This copy was written by a newer version of Rapport.`);
  }
  return params;
}

export interface SealedPayload {
  /** Base64. */
  ciphertext: string;
  iv: string;
  salt: string;
  /** Selects the KDF/AEAD parameters used to seal this blob (see KDF_PARAMS). */
  version: 1;
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function fromBase64(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function deriveKey(passphrase: string, salt: Uint8Array, params: KdfParams): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(passphrase),
    "PBKDF2",
    false,
    ["deriveKey"],
  );
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: salt as BufferSource, iterations: params.iterations, hash: "SHA-256" },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

export async function seal(data: unknown, passphrase: string): Promise<SealedPayload> {
  const params = paramsFor(SEAL_VERSION);
  const salt = crypto.getRandomValues(new Uint8Array(params.saltBytes));
  const iv = crypto.getRandomValues(new Uint8Array(params.ivBytes));
  const key = await deriveKey(passphrase, salt, params);
  const encoded = new TextEncoder().encode(JSON.stringify(data));
  const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv: iv as BufferSource }, key, encoded);
  return {
    ciphertext: toBase64(new Uint8Array(sealed)),
    iv: toBase64(iv),
    salt: toBase64(salt),
    version: SEAL_VERSION,
  };
}

export async function open<T>(payload: SealedPayload, passphrase: string): Promise<T> {
  const params = paramsFor(payload.version);
  const key = await deriveKey(passphrase, fromBase64(payload.salt), params);
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: fromBase64(payload.iv) as BufferSource },
    key,
    fromBase64(payload.ciphertext) as BufferSource,
  );
  return JSON.parse(new TextDecoder().decode(plain)) as T;
}

/**
 * Passphrase strength, checked before sync is enabled. A weak passphrase on an
 * encrypted blob is worse than no encryption, because it looks like protection.
 */
export function passphraseStrength(passphrase: string): { ok: boolean; message: string } {
  if (passphrase.length < 12) {
    return { ok: false, message: "Use at least 12 characters. Three or four unrelated words work well." };
  }
  const classes = [/[a-z]/, /[A-Z]/, /\d/, /[^a-zA-Z0-9]/].filter((pattern) => pattern.test(passphrase)).length;
  const words = passphrase.trim().split(/\s+/).length;
  if (words < 3 && classes < 3) {
    return { ok: false, message: "Either use three or more words, or mix cases, digits and symbols." };
  }
  return { ok: true, message: "Strong enough. There is no way to recover this if you lose it." };
}

/** Whether WebCrypto is usable. Sync is offered only where it is. */
export function cryptoAvailable(): boolean {
  return typeof crypto !== "undefined" && typeof crypto.subtle !== "undefined";
}

/**
 * A random id for local records. `crypto.randomUUID` is secure-context-only
 * and missing in older browsers, so fall back to `crypto.getRandomValues`
 * (available in non-secure contexts) and finally to Math.random. The fallback
 * still produces a version-4 UUID so ids keep one shape everywhere.
 */
export function newId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
