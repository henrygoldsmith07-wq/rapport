"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { Button, Card, Field, PageHeader, Skeleton, TextInput, Toggle } from "@/components/ui";
import { useStore } from "@/state/store";
import { sessionMinutesFor } from "@/domain/assessment";
import { cryptoAvailable, passphraseStrength } from "@/data/crypto";
import { readRapportPulseOptIn, setRapportPulseOptIn } from "@/data/pulse-history";
import { currentEmail, isSyncConfigured, push, pull, signInWithEmail, signInWithGoogle, signOut, deleteRemote } from "@/data/sync";
import { TRAINING_CONTEXTS, TRAINING_CONTEXT_LABELS } from "@/domain/types";
import type { TrainingIntensity } from "@/domain/types";
import { Meta } from "@/components/meta";

// ---------------------------------------------------------------------------
// Settings and privacy.
//
// Every permission is off until switched on, each one is separate, and each
// says exactly what turning it on means in terms of where data goes. In
// particular, "may summarise reflections" and "may be used to improve models"
// are two switches, not one — bundling them is the standard dark pattern here
// and the second is the one people actually care about.
// ---------------------------------------------------------------------------

/**
 * Is this text actually a Rapport backup?
 *
 * Checked before offering to replace local data, because a restore is not
 * undoable and the failure mode - silently importing the wrong file - is worse
 * than refusing. `snapshot` is the part that makes it a Rapport export rather
 * than any other JSON; `version` says which scoring model wrote it.
 */
function isRapportBackup(json: string): boolean {
  try {
    const parsed: unknown = JSON.parse(json);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return false;
    const candidate = parsed as { snapshot?: unknown; version?: unknown; events?: unknown };
    return (
      typeof candidate.snapshot === "object" &&
      candidate.snapshot !== null &&
      !Array.isArray(candidate.snapshot) &&
      typeof candidate.version === "number" &&
      Array.isArray(candidate.events)
    );
  } catch {
    return false;
  }
}

/**
 * A short, honest label for a backup the user is about to restore.
 *
 * Prefers when the backup was exported, because that is the fact a person can
 * actually check against what they remember doing. Falls back to the filename
 * when the payload has no usable timestamp, so the confirmation is never blank.
 */
function describeBackup(json: string, fileName: string): string {
  try {
    const parsed = JSON.parse(json) as { exportedAt?: unknown };
    if (typeof parsed.exportedAt === "string") {
      const when = new Date(parsed.exportedAt);
      if (!Number.isNaN(when.getTime())) {
        return when.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
      }
    }
  } catch {
    // Fall through to the filename.
  }
  return fileName;
}

/** Google's four-colour "G", inlined so the button needs no network image. */
function GoogleMark() {
  return (
    <svg width="16" height="16" viewBox="0 0 18 18" aria-hidden="true" className="mr-2 inline-block align-[-2px]">
      <path fill="#4285F4" d="M17.64 9.2c0-.64-.06-1.25-.16-1.84H9v3.48h4.84a4.14 4.14 0 0 1-1.8 2.72v2.26h2.92c1.7-1.57 2.68-3.88 2.68-6.62Z" />
      <path fill="#34A853" d="M9 18c2.43 0 4.47-.8 5.96-2.18l-2.92-2.26c-.81.54-1.84.86-3.04.86-2.34 0-4.32-1.58-5.03-3.7H.96v2.33A9 9 0 0 0 9 18Z" />
      <path fill="#FBBC05" d="M3.97 10.72a5.41 5.41 0 0 1 0-3.44V4.95H.96a9 9 0 0 0 0 8.1l3.01-2.33Z" />
      <path fill="#EA4335" d="M9 3.58c1.32 0 2.5.45 3.44 1.35l2.58-2.58C13.46.89 11.43 0 9 0A9 9 0 0 0 .96 4.95l3.01 2.33C4.68 5.16 6.66 3.58 9 3.58Z" />
    </svg>
  );
}

export default function SettingsPage() {
  const store = useStore();
  const router = useRouter();
  const [passphrase, setPassphrase] = useState("");
  const [email, setEmail] = useState("");
  const [signedInAs, setSignedInAs] = useState<string | null>(null);
  const [syncMessage, setSyncMessage] = useState<string | null>(null);
  const [confirmWipe, setConfirmWipe] = useState(false);
  const [restoreCandidate, setRestoreCandidate] = useState<{ name: string; label: string; json: string } | null>(null);
  const [restoreMessage, setRestoreMessage] = useState<string | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [aiStatus, setAiStatus] = useState<{ provider: { available: boolean; name: string | null }; stats: { calls: number; fallbackRate: number; estimatedCostUsd: number } } | null>(null);
  // Start false and read after mount: localStorage differs between server and
  // client, and reading it during the hydration render would mismatch markup.
  const [pulseShared, setPulseShared] = useState(false);

  useEffect(() => {
    // Shared storage is read-only here and the log stays in IndexedDB either
    // way; reading it after mount is the hydration-safe pattern this file uses
    // for every localStorage-derived flag.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setPulseShared(readRapportPulseOptIn());
    void (async () => setSignedInAs(await currentEmail()))();
    void fetch("/api/ai")
      .then((response) => response.json())
      .then(setAiStatus)
      .catch(() => setAiStatus(null));
  }, []);

  const download = async () => {
    const json = await store.exportData();
    const blob = new Blob([json], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `rapport-export-${new Date().toISOString().slice(0, 10)}.json`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const chooseRestoreFile = async (file: File | undefined) => {
    setRestoreMessage(null);
    setRestoreCandidate(null);
    if (!file) return;
    if (file.size > 50 * 1024 * 1024) {
      setRestoreMessage("That backup is larger than 50 MB. Choose a smaller Rapport JSON export.");
      return;
    }
    try {
      const json = await file.text();
      // What makes a file a Rapport backup is its shape, not its filename. A
      // file can arrive from a download, a sync folder or an email client with
      // any name at all, and a .json extension on its own proves nothing - a
      // renamed settings file would pass an extension check and fail on restore.
      // So read it and confirm it is actually an export before offering to
      // overwrite this device's data with it.
      if (!isRapportBackup(json)) {
        setRestoreMessage("Choose a Rapport JSON export.");
        return;
      }
      // The backup knows when it was taken. Prefer that over the filename: a
      // file that has been through a downloads folder, a sync client or an
      // email attachment can be called almost anything, and "Restore the copy
      // from 4 March" is a far better confirmation than "Restore a1b2c3?" when
      // the whole point of the step is telling the user what is about to be
      // overwritten.
      setRestoreCandidate({ name: file.name, label: describeBackup(json, file.name), json });
    } catch {
      setRestoreMessage("Rapport could not read that file.");
    }
  };

  const restoreBackup = async () => {
    if (!restoreCandidate || restoring) return;
    setRestoring(true);
    setRestoreMessage(null);
    try {
      await store.importData(restoreCandidate.json);
      setRestoreCandidate(null);
      setRestoreMessage("Backup restored.");
      router.replace("/");
    } catch (error) {
      setRestoreMessage(error instanceof Error ? error.message : "Rapport could not restore that backup.");
    } finally {
      setRestoring(false);
    }
  };

  const strength = passphrase ? passphraseStrength(passphrase) : null;

  return (
    <>
      <PageHeader title="Settings & privacy" subtitle="Everything is off by default. Nothing leaves this device unless you switch it on." />

      <Card as="section">
        <h2 className="font-display text-[20px] leading-tight font-semibold tracking-tight">Training</h2>
        <fieldset className="mt-3">
          <legend className="text-sm font-medium">Intensity</legend>
          <div className="mt-2 flex flex-wrap gap-2">
            {(["light", "steady", "focused"] as TrainingIntensity[]).map((value) => (
              <Button
                key={value}
                size="sm"
                variant={store.preference.intensity === value ? "primary" : "secondary"}
                aria-pressed={store.preference.intensity === value}
                onClick={() =>
                  void store.updatePreference({ intensity: value, sessionMinutes: sessionMinutesFor(value) })
                }
              >
                <span>{value}</span>{" "}
                <span className="opacity-70">{sessionMinutesFor(value)} min</span>
              </Button>
            ))}
          </div>
        </fieldset>

        <fieldset className="mt-4">
          <legend className="text-sm font-medium">Where your week actually happens</legend>
          <p className="mt-0.5 text-xs" style={{ color: "var(--text-muted)" }}>
            Chosen at onboarding, and only a starting point. Rapport uses it to decide which practice
            fits the conversations you are actually in — a new job, a new city or a move to remote work
            all change this, and you can change it here whenever it does.
          </p>
          <div className="mt-2 flex flex-wrap gap-2" role="group" aria-label="Contexts in a normal week">
            {TRAINING_CONTEXTS.map((context) => {
              const selected = store.preference.contexts.includes(context);
              return (
                <Button
                  key={context}
                  size="sm"
                  variant={selected ? "primary" : "secondary"}
                  aria-pressed={selected}
                  onClick={() => {
                    const next = selected
                      ? store.preference.contexts.filter((value) => value !== context)
                      : [...store.preference.contexts, context];
                    // At least one context must remain: an empty set would make
                    // every skill equally (ir)relevant and leave the recommender
                    // with nothing to match against.
                    if (next.length === 0) return;
                    void store.updatePreference({ contexts: next });
                  }}
                >
                  {TRAINING_CONTEXT_LABELS[context]}
                </Button>
              );
            })}
          </div>
        </fieldset>

        <fieldset className="mt-4">
          <legend className="text-sm font-medium">Prompts during practice</legend>
          <p className="mt-0.5 text-xs" style={{ color: "var(--text-muted)" }}>
            Normally reduced automatically as your evidence builds. Set to none to remove them entirely.
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            {(["full", "none"] as const).map((value) => (
              <Button
                key={value}
                size="sm"
                variant={store.preference.assistLevel === value ? "primary" : "secondary"}
                aria-pressed={store.preference.assistLevel === value}
                onClick={() => void store.updatePreference({ assistLevel: value })}
              >
                {value === "full" ? "Automatic" : "None"}
              </Button>
            ))}
          </div>
        </fieldset>
      </Card>

      <Card as="section" className="mt-4">
        <h2 className="font-display text-[20px] leading-tight font-semibold tracking-tight">Appearance &amp; accessibility</h2>
        <fieldset className="mt-3">
          <legend className="text-sm font-medium">Theme</legend>
          <div className="mt-2 flex gap-2">
            {(["system", "light", "dark"] as const).map((value) => (
              <Button
                key={value}
                size="sm"
                variant={store.preference.theme === value ? "primary" : "secondary"}
                aria-pressed={store.preference.theme === value}
                onClick={() => void store.updatePreference({ theme: value })}
              >
                {value}
              </Button>
            ))}
          </div>
        </fieldset>
        <div className="mt-2 divide-y" style={{ borderColor: "var(--border)" }}>
          <Toggle
            id="reduced-motion"
            checked={store.preference.reducedMotion}
            onChange={(value) => void store.updatePreference({ reducedMotion: value })}
            label="Reduce motion"
            description="Removes transitions and animation, independently of your system setting."
          />
          <Toggle
            id="voice"
            checked={store.preference.voiceEnabled}
            onChange={(value) => void store.updatePreference({ voiceEnabled: value })}
            label="Voice practice"
            description="Adds a speak button in practice conversations. Speech is transcribed by your browser; no audio is stored or sent anywhere, and only pace, fillers and pauses are measured."
          />
        </div>
      </Card>

      <Card as="section" className="mt-4">
        <h2 className="font-display text-[20px] leading-tight font-semibold tracking-tight">Data &amp; permissions</h2>
        <div className="mt-2 divide-y" style={{ borderColor: "var(--border)" }}>
          <Toggle
            id="ai-reflections"
            checked={store.preference.aiMayReadReflections}
            onChange={(value) => void store.updatePreference({ aiMayReadReflections: value })}
            label="Let a model summarise my written reflections"
            description="Off by default. When off, what you write after a challenge never leaves this device — the summaries are produced locally instead."
          />
          <Toggle
            id="model-training"
            checked={store.preference.allowModelTraining}
            onChange={(value) => void store.updatePreference({ allowModelTraining: value })}
            label="Allow my data to be used to improve models"
            description="Off by default and separate from the setting above. This build never sends data for training regardless; the switch exists so the answer is recorded and honoured if that ever changes."
          />
          <Toggle
            id="pulse"
            checked={pulseShared}
            onChange={(value) => {
              setRapportPulseOptIn(value);
              setPulseShared(value);
            }}
            label="Share with Pulse"
            description="Off by default. When on, a transcript-free history of your drills and challenges is written where Pulse can read it. Turning it off deletes that copy immediately."
          />
        </div>

        <fieldset className="mt-4">
          <legend className="text-sm font-medium">Keep reflection text for</legend>
          <p className="mt-0.5 text-xs" style={{ color: "var(--text-muted)" }}>
            After this, the free text is deleted and only the derived signals are kept, so your progress history
            survives without the app holding years of private writing.
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            {[
              { label: "Forever", value: 0 },
              { label: "1 year", value: 365 },
              { label: "6 months", value: 180 },
              { label: "30 days", value: 30 },
            ].map((option) => (
              <Button
                key={option.value}
                size="sm"
                variant={store.preference.retentionDays === option.value ? "primary" : "secondary"}
                aria-pressed={store.preference.retentionDays === option.value}
                onClick={() => void store.updatePreference({ retentionDays: option.value })}
              >
                {option.label}
              </Button>
            ))}
          </div>
        </fieldset>

        <fieldset className="mt-4">
          <legend className="text-sm font-medium">Keep practice transcripts for</legend>
          <p className="mt-0.5 text-xs" style={{ color: "var(--text-muted)" }}>
            After this, old practice conversations are deleted automatically the next time you open Rapport.
            Scores, progress and your event history stay; only the replayable transcripts go.
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            {[
              { label: "Forever", value: 0 },
              { label: "1 year", value: 365 },
              { label: "3 months", value: 90 },
              { label: "30 days", value: 30 },
            ].map((option) => (
              <Button
                key={option.value}
                size="sm"
                variant={store.preference.transcriptRetentionDays === option.value ? "primary" : "secondary"}
                aria-pressed={store.preference.transcriptRetentionDays === option.value}
                onClick={() => void store.updatePreference({ transcriptRetentionDays: option.value })}
              >
                {option.label}
              </Button>
            ))}
          </div>
        </fieldset>

        <div className="mt-5 flex flex-wrap gap-2">
          <Button variant="secondary" onClick={download}>Export personal backup (JSON)</Button>
          <label
            htmlFor="restore-file"
            className="inline-flex cursor-pointer items-center justify-center rounded-[10px] border px-3 py-2 text-sm font-medium"
            style={{ borderColor: "var(--border-strong)", color: "var(--text)" }}
          >
            Select backup to restore
          </label>
          <input
            id="restore-file"
            className="sr-only"
            type="file"
            accept=".json,application/json"
            onChange={(event) => {
              void chooseRestoreFile(event.target.files?.[0]);
              event.currentTarget.value = "";
            }}
          />
          <Button variant="danger" onClick={() => setConfirmWipe(true)}>Delete everything</Button>
        </div>
        <p className="mt-2 text-xs" style={{ color: "var(--text-faint)" }}>
          Restoring replaces all current local Rapport data, including donated research data, which is not stored
          in this backup file. Export first if you need a copy of anything now on this device.
        </p>
        {restoreCandidate ? (
          <div
            className="mt-3 rounded-[10px] border p-3"
            role="status"
            aria-live="polite"
            style={{ borderColor: "var(--warn)", background: "var(--warn-soft)" }}
          >
            <p className="text-sm font-medium">Restore the backup from {restoreCandidate.label}?</p>
            <p className="mt-1 text-sm" style={{ color: "var(--text-muted)" }}>
              This is a full replacement of the data currently stored on this device.
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button size="sm" variant="danger" onClick={() => void restoreBackup()} disabled={restoring}>
                {restoring ? "Restoring…" : "Restore this backup"}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setRestoreCandidate(null)} disabled={restoring}>
                Cancel
              </Button>
            </div>
          </div>
        ) : null}
        {restoreMessage ? (
          <p className="mt-3 text-sm" role="status" style={{ color: "var(--text-muted)" }}>{restoreMessage}</p>
        ) : null}
        {confirmWipe ? (
          <div
            className="mt-3 rounded-[10px] border p-3"
            role="status"
            aria-live="polite"
            style={{ borderColor: "var(--danger)", background: "var(--danger-soft)" }}
          >
            <p className="text-sm">
              This deletes your profile, event history, reflections and progress from this device. It cannot be undone.
            </p>
            <div className="mt-3 flex gap-2">
              <Button
                variant="danger"
                size="sm"
                onClick={async () => {
                  await store.wipeData();
                  setConfirmWipe(false);
                  router.replace("/onboarding");
                }}
              >
                Yes, delete it all
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setConfirmWipe(false)}>Cancel</Button>
            </div>
          </div>
        ) : null}
      </Card>

      <Card as="section" className="mt-4">
        <h2 className="font-display text-[20px] leading-tight font-semibold tracking-tight">Sync</h2>
        {!isSyncConfigured() ? (
          <p className="mt-2 text-sm" style={{ color: "var(--text-muted)" }}>
            Sync is not configured for this deployment. Your data lives on this device only. Use export to move it.
          </p>
        ) : !cryptoAvailable() ? (
          <p className="mt-2 text-sm" style={{ color: "var(--text-muted)" }}>
            This browser does not support the encryption sync requires, so sync is unavailable here.
          </p>
        ) : (
          <>
            <p className="mt-2 text-sm leading-relaxed" style={{ color: "var(--text-muted)" }}>
              Optional. Your data is encrypted on this device with a passphrase before it is uploaded — the server
              stores an unreadable blob. If you lose the passphrase, the synced copy cannot be recovered by anyone,
              including us.
            </p>
            {signedInAs ? (
              <p className="mt-3 text-sm">
                Signed in as <span className="font-medium">{signedInAs}</span>{" "}
                <Button size="sm" variant="ghost" onClick={async () => { await signOut(); setSignedInAs(null); }}>
                  Sign out
                </Button>
              </p>
            ) : (
              <>
                <div className="mt-3">
                  <Button
                    variant="secondary"
                    onClick={async () => {
                      const result = await signInWithGoogle();
                      if (!result.ok) setSyncMessage(result.message);
                    }}
                  >
                    <GoogleMark />
                    Continue with Google
                  </Button>
                </div>
                <div className="mt-3 flex items-center gap-3">
                  <span className="h-px flex-1 bg-[var(--border)]" />
                  <span className="text-xs text-ink3">or</span>
                  <span className="h-px flex-1 bg-[var(--border)]" />
                </div>
                <div className="mt-3 flex flex-wrap items-end gap-2">
                  <div className="min-w-[220px] flex-1">
                    <Field id="email" label="Email">
                      <TextInput id="email" type="email" value={email} onChange={(event) => setEmail(event.target.value)} />
                    </Field>
                  </div>
                  <Button
                    variant="secondary"
                    onClick={async () => {
                      const result = await signInWithEmail(email);
                      setSyncMessage(result.message);
                    }}
                  >
                    Send sign-in link
                  </Button>
                </div>
              </>
            )}

            <div className="mt-3">
              <Field id="passphrase" label="Encryption passphrase" hint="Never transmitted. Not recoverable.">
                <TextInput
                  id="passphrase"
                  type="password"
                  value={passphrase}
                  onChange={(event) => setPassphrase(event.target.value)}
                  autoComplete="new-password"
                />
              </Field>
              {strength ? (
                <p className="mt-1.5 text-xs" style={{ color: strength.ok ? "var(--accent)" : "var(--warn)" }}>
                  {strength.message}
                </p>
              ) : null}
            </div>

            <div className="mt-3 flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="secondary"
                disabled={!strength?.ok}
                onClick={async () => {
                  const result = await push(passphrase, new Date().toISOString());
                  setSyncMessage(result.status === "pushed" ? "Uploaded." : `Sync: ${result.status}`);
                }}
              >
                Upload
              </Button>
              <Button
                size="sm"
                variant="secondary"
                disabled={!strength?.ok}
                onClick={async () => {
                  const result = await pull(passphrase, new Date().toISOString());
                  setSyncMessage(
                    result.status === "pulled"
                      ? "Downloaded — reload to see it."
                      : result.status === "error"
                        ? result.message
                        : `Sync: ${result.status}`,
                  );
                }}
              >
                Download
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={async () => {
                  const result = await deleteRemote();
                  setSyncMessage(result.status === "pushed" ? "Synced copy deleted." : `Sync: ${result.status}`);
                }}
              >
                Delete synced copy
              </Button>
            </div>
            {syncMessage ? (
              <p className="mt-2 text-sm" role="status" style={{ color: "var(--text-muted)" }}>{syncMessage}</p>
            ) : null}
          </>
        )}
      </Card>

      <Card as="section" className="mt-4">
        <h2 className="font-display text-[20px] leading-tight font-semibold tracking-tight">AI</h2>
        {aiStatus ? (
          <>
            <Meta
              className="mt-2 text-xs"
              style={{ color: "var(--text-muted)" }}
              items={[
                aiStatus.provider.available ? `Provider: ${aiStatus.provider.name}` : "No provider configured",
                `${aiStatus.stats.calls} calls this instance`,
                `${Math.round(aiStatus.stats.fallbackRate * 100)}% fell back`,
                `~$${aiStatus.stats.estimatedCostUsd.toFixed(3)} estimated`,
              ]}
            />
            <p className="mt-3 text-sm leading-relaxed" style={{ color: "var(--text-muted)" }}>
              {aiStatus.provider.available
                ? "A model writes the wording of feedback, character replies and explanations. All measurements, skill estimates and recommendations are computed on your device and are not affected if the model is unavailable."
                : "No model is configured, so the app is running entirely on its built-in engine. Everything works; character replies are simpler."}
            </p>
          </>
        ) : (
          <div className="mt-2" role="status" aria-live="polite" aria-busy="true" aria-label="Checking AI status">
            <Skeleton className="h-4 w-2/3" />
            <Skeleton className="mt-3 h-4 w-full" />
            <Skeleton className="mt-1.5 h-4 w-3/4" />
          </div>
        )}
      </Card>

      {/* Research tooling, kept intact and moved out of the core journey. */}
      <Card as="section" className="mt-4">
        <div className="flex flex-wrap items-baseline gap-2">
          <h2 className="font-display text-[20px] leading-tight font-semibold tracking-tight">Research &amp; advanced</h2>
          <span className="text-xs" style={{ color: "var(--text-faint)" }}>Not part of training</span>
        </div>
        <p className="mt-2 text-sm leading-relaxed" style={{ color: "var(--text-muted)" }}>
          The Evidence Lab holds the human-labelled corpus, independent raters, disagreement and
          adjudication, evaluator benchmarking and transfer studies. It exists so Rapport&rsquo;s own
          scoring can be checked against people&rsquo;s judgement rather than assumed correct — it is
          not something a person needs in order to practise, so it is not in the main navigation.
        </p>
        <div className="mt-4">
          <Link href="/evidence">
            <Button variant="secondary">
              Open Evidence Lab <ArrowRight size={16} aria-hidden="true" />
            </Button>
          </Link>
        </div>
      </Card>
    </>
  );
}
