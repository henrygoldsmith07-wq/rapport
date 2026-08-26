"use client";

import { useState } from "react";
import { Button, Card, Field, TextArea } from "@/components/ui";
import { REFLECTION_PROMPTS } from "@/domain/reflection";
import { useStore } from "@/state/store";
import type { ChallengeOutcome, SocialGpsCheckin } from "@/domain/types";

// ---------------------------------------------------------------------------
// Reflection.
//
// Two taps and two optional lines. Everything about this form is arranged so
// that the minimum viable reflection — tap "yes", tap a number — is complete
// and useful, because that is the version people will still be doing in week
// six.
//
// The text fields never leave the device unless the user has explicitly turned
// that on in settings, and the form says so where they are typing.
// ---------------------------------------------------------------------------

const GPS_MEMORY_OPTIONS: { value: SocialGpsCheckin["remembered"]; label: string }[] = [
  { value: "yes", label: "Yes" },
  { value: "partly", label: "Partly" },
  { value: "not-yet", label: "Not this time" },
  { value: "no-opportunity", label: "No opportunity" },
];

const GPS_CONVERSATION_OPTIONS: { value: SocialGpsCheckin["conversation"]; label: string }[] = [
  { value: "continued", label: "It continued" },
  { value: "brief", label: "It stayed brief" },
  { value: "stalled", label: "It stalled" },
  { value: "unclear", label: "Not sure" },
];

function challengeOutcomeFromMemory(value: SocialGpsCheckin["remembered"]): ChallengeOutcome {
  if (value === "yes") return "yes";
  if (value === "partly") return "partly";
  if (value === "no-opportunity") return "no-opportunity";
  return "no";
}

export function ReflectionForm({
  attemptId,
  onDone,
  mode = "standard",
}: {
  attemptId: string;
  onDone: () => void;
  mode?: "standard" | "social-gps";
}) {
  const store = useStore();
  const [attempted, setAttempted] = useState<ChallengeOutcome | null>(null);
  const [difficulty, setDifficulty] = useState<number | null>(null);
  const [remembered, setRemembered] = useState<SocialGpsCheckin["remembered"] | null>(null);
  // "Not sure" is a valid observation, so the user can save the minimum
  // reflection without being forced to invent a reaction from the other person.
  const [conversation, setConversation] = useState<SocialGpsCheckin["conversation"]>("unclear");
  const [ease, setEase] = useState<number | null>(null);
  const [wentWell, setWentWell] = useState("");
  const [wouldChange, setWouldChange] = useState("");
  const [saving, setSaving] = useState(false);
  const [warning, setWarning] = useState<string | null>(null);

  const attempt = store.attempts.find((item) => item.id === attemptId);
  const outcomeOptions = REFLECTION_PROMPTS[0]?.options ?? [];
  const isSocialGps = mode === "social-gps";

  const submit = async () => {
    const nextAttempted = isSocialGps
      ? remembered
        ? challengeOutcomeFromMemory(remembered)
        : null
      : attempted;
    const nextDifficulty = isSocialGps ? (ease === null ? null : 6 - ease) : difficulty;
    if (!nextAttempted || nextDifficulty === null || saving) return;
    setSaving(true);
    try {
      const result = await store.completeChallenge(attemptId, {
        attempted: nextAttempted,
        difficulty: nextDifficulty,
        wentWell: wentWell.trim() || undefined,
        wouldChange: wouldChange.trim() || undefined,
        skillIds: attempt ? [attempt.challenge.skillId] : [],
        socialGps:
          isSocialGps && remembered && ease !== null
            ? { remembered, conversation, ease: ease as SocialGpsCheckin["ease"] }
            : undefined,
      });
      if (result.warning) {
        setWarning(result.warning);
        return;
      }
      onDone();
    } finally {
      // A rejected save must never leave the button stuck on "Saving…".
      setSaving(false);
    }
  };

  if (warning) {
    return (
      <Card className="rise">
        <p className="text-[15px] leading-relaxed">{warning}</p>
        <div className="mt-4">
          <Button variant="secondary" onClick={onDone}>Close</Button>
        </div>
      </Card>
    );
  }

  return (
    <Card className="rise">
      <h3 className="text-base font-semibold">How did it go?</h3>
      {attempt ? (
        <p className="mt-1 text-sm" style={{ color: "var(--text-muted)" }}>{attempt.challenge.objective}</p>
      ) : null}

      {isSocialGps ? (
        <>
          <fieldset className="mt-4">
            <legend className="text-sm font-medium">Did you remember the mission?</legend>
            <div className="mt-2 flex flex-wrap gap-2">
              {GPS_MEMORY_OPTIONS.map((option) => (
                <Button
                  key={option.value}
                  size="sm"
                  variant={remembered === option.value ? "primary" : "secondary"}
                  aria-pressed={remembered === option.value}
                  onClick={() => setRemembered(option.value)}
                >
                  {option.label}
                </Button>
              ))}
            </div>
            {remembered === "no-opportunity" ? (
              <p className="mt-2 text-xs leading-relaxed" style={{ color: "var(--text-faint)" }}>
                This records the context, not a failure. Rapport will use it to choose a better moment next time.
              </p>
            ) : null}
          </fieldset>

          <fieldset className="mt-4">
            <legend className="text-sm font-medium">Did the conversation continue?</legend>
            <div className="mt-2 flex flex-wrap gap-2">
              {GPS_CONVERSATION_OPTIONS.map((option) => (
                <Button
                  key={option.value}
                  size="sm"
                  variant={conversation === option.value ? "primary" : "secondary"}
                  aria-pressed={conversation === option.value}
                  onClick={() => setConversation(option.value)}
                >
                  {option.label}
                </Button>
              ))}
            </div>
          </fieldset>

          <fieldset className="mt-4">
            <legend className="text-sm font-medium">Did it feel easier?</legend>
            <div className="mt-2 flex flex-wrap gap-2" role="group" aria-label="Ease from 1 to 5">
              {[1, 2, 3, 4, 5].map((value) => (
                <Button
                  key={value}
                  size="sm"
                  variant={ease === value ? "primary" : "secondary"}
                  aria-pressed={ease === value}
                  aria-label={`${value} out of 5`}
                  onClick={() => setEase(value)}
                  className="w-11"
                >
                  {value}
                </Button>
              ))}
            </div>
            <p className="mt-1.5 text-xs" style={{ color: "var(--text-faint)" }}>
              1 = much harder than usual, 5 = much easier. This is how Rapport notices effort changing over time.
            </p>
          </fieldset>
        </>
      ) : (
        <>
          <fieldset className="mt-4">
            <legend className="text-sm font-medium">Did you attempt it?</legend>
            <div className="mt-2 flex flex-wrap gap-2">
              {outcomeOptions.map((option) => (
                <Button
                  key={option.value}
                  size="sm"
                  variant={attempted === option.value ? "primary" : "secondary"}
                  aria-pressed={attempted === option.value}
                  onClick={() => setAttempted(option.value)}
                >
                  {option.label}
                </Button>
              ))}
            </div>
            {attempted === "no-opportunity" || attempted === "wrong-situation" ? (
              <p className="mt-2 text-xs leading-relaxed" style={{ color: "var(--text-faint)" }}>
                This records the context, not a failure. It will not lower your skill estimate.
              </p>
            ) : null}
          </fieldset>

          <fieldset className="mt-4">
            <legend className="text-sm font-medium">How difficult did it feel?</legend>
            <div className="mt-2 flex flex-wrap gap-2" role="group" aria-label="Difficulty from 1 to 5">
              {[1, 2, 3, 4, 5].map((value) => (
                <Button
                  key={value}
                  size="sm"
                  variant={difficulty === value ? "primary" : "secondary"}
                  aria-pressed={difficulty === value}
                  aria-label={`${value} out of 5`}
                  onClick={() => setDifficulty(value)}
                  className="w-11"
                >
                  {value}
                </Button>
              ))}
            </div>
            <p className="mt-1.5 text-xs" style={{ color: "var(--text-faint)" }}>
              1 = easy, 5 = very hard. This is the main signal for whether things are getting easier.
            </p>
          </fieldset>
        </>
      )}

      <div className="mt-4 space-y-3">
        <Field id="went-well" label="What went well?" hint={isSocialGps ? "What happened? Optional. One line is plenty." : "Optional. One line is plenty."}>
          <TextArea id="went-well" rows={2} value={wentWell} onChange={(event) => setWentWell(event.target.value)} />
        </Field>
        <Field id="would-change" label="What would you do differently?" hint="Optional.">
          <TextArea id="would-change" rows={2} value={wouldChange} onChange={(event) => setWouldChange(event.target.value)} />
        </Field>
      </div>

      <p className="mt-3 text-[11px] leading-relaxed" style={{ color: "var(--text-faint)" }}>
        {store.preference.aiMayReadReflections
          ? "You have allowed reflection text to be summarised by a model. You can turn this off in settings."
          : "What you write here stays on this device. It is not sent to any model."}
      </p>

      <div className="mt-4 flex gap-2">
        <Button onClick={submit} disabled={isSocialGps ? !remembered || ease === null || saving : !attempted || difficulty === null || saving}>
          {saving ? "Saving…" : "Save"}
        </Button>
        <Button variant="ghost" onClick={onDone}>Later</Button>
      </div>
    </Card>
  );
}
