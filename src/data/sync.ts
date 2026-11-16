import { createClient } from "@supabase/supabase-js";
import type { SupabaseClient } from "@supabase/supabase-js";
import { open, seal } from "./crypto";
import type { SealedPayload } from "./crypto";
import * as repo from "./repository";
import type { DomainEvent } from "@/domain/events";
import type { HumanEvidenceState } from "@/domain/human-evidence";
import type { Snapshot } from "@/domain/types";
import type { BackupMeta } from "./repository";

// ---------------------------------------------------------------------------
// Optional sync.
//
// One row per user holding one sealed blob. The server sees ciphertext, an IV,
// a salt and a timestamp — it cannot read a single reflection, skill estimate
// or goal, and the row-level security policy means it cannot serve them to
// anyone but the row's owner either.
//
// Conflict handling is deterministic and local-first. Immutable domain events
// merge by content identity; id-keyed records use their latest mutation time;
// human-evidence arrays merge by stable id; and deletion tombstones stop old
// copies from resurrecting data the user removed. The server still sees only
// ciphertext and never performs the merge itself.
// ---------------------------------------------------------------------------

export interface SyncRow {
  user_id: string;
  payload: SealedPayload;
  updated_at: string;
  /** Scoring-model version at write time, so a newer client can recompute. */
  version: number;
}

let client: SupabaseClient | null = null;

export function isSyncConfigured(): boolean {
  return Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY);
}

export function getClient(): SupabaseClient | null {
  if (!isSyncConfigured()) return null;
  if (!client) {
    client = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL as string,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY as string,
      { auth: { persistSession: true, autoRefreshToken: true } },
    );
  }
  return client;
}

export type SyncOutcome =
  | { status: "disabled" }
  | { status: "signed-out" }
  | { status: "pushed"; at: string }
  | { status: "pulled"; at: string; mergedEvents: number }
  | { status: "conflict"; localAt: string; remoteAt: string }
  | { status: "error"; message: string };

export interface SyncState {
  lastSyncedAt: string | null;
  /** Set when a pull would overwrite newer local data. Resolved by the user. */
  pendingConflict: { localAt: string; remoteAt: string } | null;
}

/**
 * Whether one timestamp is a later instant than another. The client writes
 * `...Z` with milliseconds while Supabase returns `timestamptz` with `+00:00`;
 * compared as strings, `+` sorts before `.` even for the same moment. Parse
 * both, and treat an unparseable value as "not newer" rather than guessing.
 */
export function isStrictlyNewer(local: string, remote: string): boolean {
  const localMs = Date.parse(local);
  const remoteMs = Date.parse(remote);
  return Number.isFinite(localMs) && Number.isFinite(remoteMs) && localMs > remoteMs;
}

/**
 * Push local state up. Everything is sealed on this device first; the
 * passphrase is passed in per call and never stored.
 */
export async function push(passphrase: string, now: string): Promise<SyncOutcome> {
  const supabase = getClient();
  if (!supabase) return { status: "disabled" };
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) return { status: "signed-out" };

  try {
    const payload = await repo.exportAll(now);
    const sealed = await seal(payload, passphrase);
    const { error } = await supabase.from("rapport_state").upsert({
      user_id: auth.user.id,
      payload: sealed,
      updated_at: now,
      version: payload.version,
    });
    if (error) return { status: "error", message: error.message };
    return { status: "pushed", at: now };
  } catch (error) {
    return { status: "error", message: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * Pull remote state down. Callers may still request a coarse timestamp conflict
 * guard, but the payload merge itself is loss-preserving and deletion-aware.
 */
export async function pull(passphrase: string, now: string, options: { force?: boolean; localUpdatedAt?: string } = {}): Promise<SyncOutcome> {
  const supabase = getClient();
  if (!supabase) return { status: "disabled" };
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) return { status: "signed-out" };

  try {
    const { data, error } = await supabase
      .from("rapport_state")
      .select("payload, updated_at, version")
      .eq("user_id", auth.user.id)
      .maybeSingle();
    if (error) return { status: "error", message: error.message };
    if (!data) return { status: "pulled", at: now, mergedEvents: 0 };

    const row = data as Pick<SyncRow, "payload" | "updated_at" | "version">;
    if (!options.force && options.localUpdatedAt && isStrictlyNewer(options.localUpdatedAt, row.updated_at)) {
      return { status: "conflict", localAt: options.localUpdatedAt, remoteAt: row.updated_at };
    }

    const decrypted = await open<{
      snapshot: Snapshot;
      events: DomainEvent[];
      humanEvidence?: HumanEvidenceState;
      meta?: BackupMeta;
      tombstones?: { collection: string; id: string; deletedAt: string }[];
    }>(row.payload, passphrase);
    const parsed = repo.parseImportPayload(decrypted);
    // Event-level merge instead of whole-blob LWW: union the logs, dedupe by
    // content identity, recompute projections. Local-only events survive a pull.
    const result = await repo.mergeImport(
      {
        ...parsed,
        tombstones: decrypted.tombstones ?? [],
      },
      now,
    );
    return { status: "pulled", at: now, mergedEvents: result.mergedEvents };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // A decryption failure is almost always a wrong passphrase; say that rather
    // than surfacing a WebCrypto error.
    if (/operation-specific reason|decrypt/i.test(message)) {
      return { status: "error", message: "Could not decrypt the synced copy. Check the passphrase — it is the one you set when enabling sync." };
    }
    return { status: "error", message };
  }
}

/** Remove the synced copy. Local data is untouched. */
export async function deleteRemote(): Promise<SyncOutcome> {
  const supabase = getClient();
  if (!supabase) return { status: "disabled" };
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) return { status: "signed-out" };
  const { error } = await supabase.from("rapport_state").delete().eq("user_id", auth.user.id);
  if (error) return { status: "error", message: error.message };
  return { status: "pushed", at: new Date().toISOString() };
}

export async function signInWithEmail(email: string): Promise<{ ok: boolean; message: string }> {
  const supabase = getClient();
  if (!supabase) return { ok: false, message: "Sync is not configured for this deployment." };
  const { error } = await supabase.auth.signInWithOtp({
    email,
    options: { emailRedirectTo: typeof window !== "undefined" ? `${window.location.origin}/settings` : undefined },
  });
  if (error) return { ok: false, message: error.message };
  return { ok: true, message: "Check your email for a sign-in link." };
}

/**
 * Hands off to Google. This is a full navigation by nature — the browser
 * comes back to the same /settings target the magic link uses, where the
 * Supabase browser client exchanges the code for a session on load.
 *
 * Google and the magic link resolve to the SAME Supabase user when the
 * address matches, so the sealed blob stays reachable under `auth.uid()` and
 * the row-level security policy needs no change. The passphrase that opens
 * that blob is unchanged and still never leaves the device: signing in with
 * Google identifies WHOSE ciphertext this is, it does not decrypt it.
 */
export async function signInWithGoogle(): Promise<{ ok: boolean; message: string }> {
  const supabase = getClient();
  if (!supabase) return { ok: false, message: "Sync is not configured for this deployment." };
  const { error } = await supabase.auth.signInWithOAuth({
    provider: "google",
    options: {
      redirectTo: typeof window !== "undefined" ? `${window.location.origin}/settings` : undefined,
    },
  });
  // On success the browser is already navigating away; only a failure to
  // start the handoff is worth reporting.
  if (error) return { ok: false, message: error.message };
  return { ok: true, message: "Redirecting to Google…" };
}

export async function signOut(): Promise<void> {
  const supabase = getClient();
  if (supabase) await supabase.auth.signOut();
}

export async function currentEmail(): Promise<string | null> {
  const supabase = getClient();
  if (!supabase) return null;
  const { data } = await supabase.auth.getUser();
  return data.user?.email ?? null;
}
