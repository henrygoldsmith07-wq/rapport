"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { ONBOARDING_QUESTIONS, buildInitialProfile, describeProfile } from "@/domain/assessment";
import { Button, Card, Field, TextArea } from "@/components/ui";
import { clearOnboardingDraft, ONBOARDING_DRAFT_KEY, parseOnboardingDraft } from "@/data/local-drafts";
import { useStore } from "@/state/store";
import type { AssessmentAnswer } from "@/domain/types";

export default function OnboardingPage() {
  const store = useStore();
  const router = useRouter();
  const [index, setIndex] = useState(0);
  const [answers, setAnswers] = useState<Record<string, string[]>>({});
  const [statement, setStatement] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [draftReady, setDraftReady] = useState(false);

  useEffect(() => {
    // Restoring a saved draft is the "read from an external system" case: the
    // sessionStorage draft does not exist during the server render, so the state
    // can only be seeded after mount. Initialising it lazily instead would
    // hydrate with mismatched markup for anyone who left a draft behind. Same
    // pattern, and same reasoning, as the localStorage flags in settings.
    try {
      const raw = sessionStorage.getItem(ONBOARDING_DRAFT_KEY);
      if (raw) {
        const draft = parseOnboardingDraft(raw, ONBOARDING_QUESTIONS);
        if (draft) {
          /* eslint-disable react-hooks/set-state-in-effect -- draft is only readable after mount */
          setAnswers(draft.answers);
          setStatement(draft.statement);
          setIndex(draft.index);
          /* eslint-enable react-hooks/set-state-in-effect */
        } else {
          clearOnboardingDraft();
        }
      }
    } catch {
      clearOnboardingDraft();
    } finally {
      setDraftReady(true);
    }
  }, []);

  useEffect(() => {
    if (!draftReady) return;
    try {
      sessionStorage.setItem(ONBOARDING_DRAFT_KEY, JSON.stringify({ index, answers, statement }));
    } catch {
      // Session storage is only a recovery aid; IndexedDB remains authoritative after setup.
    }
  }, [answers, draftReady, index, statement]);

  const question = ONBOARDING_QUESTIONS[index];
  const isLast = index === ONBOARDING_QUESTIONS.length - 1;
  const total = ONBOARDING_QUESTIONS.length;

  const assessment = useMemo(
    () => ({
      id: "assessment.onboarding",
      userId: "local",
      kind: "onboarding" as const,
      answers: Object.entries(answers).map(
        ([questionId, value]): AssessmentAnswer => ({ questionId, value }),
      ),
      createdAt: new Date().toISOString(),
    }),
    [answers],
  );

  const preview = useMemo(
    () => buildInitialProfile("local", assessment, new Date().toISOString()),
    [assessment],
  );

  const toggle = (questionId: string, value: string, max: number) => {
    setAnswers((current) => {
      const selected = current[questionId] ?? [];
      if (selected.includes(value)) return { ...current, [questionId]: selected.filter((item) => item !== value) };
      if (max === 1) return { ...current, [questionId]: [value] };
      if (selected.length >= max) return current;
      return { ...current, [questionId]: [...selected, value] };
    });
  };

  const finish = async () => {
    if (saving) return;
    setSaving(true);
    setSaveError(null);
    try {
      await store.completeOnboarding(
        { ...assessment, answers: [...assessment.answers, { questionId: "goal-statement", value: statement }] },
        statement,
      );
      clearOnboardingDraft();
      router.replace("/");
    } catch {
      setSaveError("Rapport could not save your setup on this device. Check site storage, then try again.");
    } finally {
      setSaving(false);
    }
  };

  if (!question) return null;

  return (
    <div className="mx-auto max-w-xl">
      <div className="mb-6 flex items-center justify-between">
        <span className="text-sm font-medium" style={{ color: "var(--text-muted)" }} aria-live="polite">
          {index + 1} of {total}
        </span>
        <div className="flex gap-1" aria-hidden="true">
          {ONBOARDING_QUESTIONS.map((item, position) => (
            <span key={item.id} className="h-1 w-6 rounded-full" style={{ background: position <= index ? "var(--accent)" : "var(--border)" }} />
          ))}
        </div>
      </div>

      {index === 0 ? (
        <Card className="mb-4">
          <h1 className="text-xl font-semibold tracking-tight">Rapport</h1>
          <p className="mt-2 text-sm leading-relaxed" style={{ color: "var(--text-muted)" }}>
            A training system for practical communication skills. Seven quick questions, then a five-minute session a day. Everything you enter stays on this device by default.
          </p>
          <p className="mt-2 text-sm leading-relaxed" style={{ color: "var(--text-muted)" }}>
            No score, no ranking, and no judgement about what kind of person you are — only what you practise and what gets easier.
          </p>
          <p className="mt-3 text-sm">Already have a Rapport backup? <Link href="/settings" className="underline">Restore it instead</Link>.</p>
        </Card>
      ) : null}

      <Card as="section" className="rise">
        <h2 className="text-lg font-semibold tracking-tight">{question.prompt}</h2>
        <p className="mt-1.5 text-sm" style={{ color: "var(--text-muted)" }}>{question.purpose}</p>

        {question.kind === "text" ? (
          <div className="mt-4">
            <Field id="statement" label="In your own words" hint="Optional. Kept exactly as you write it.">
              <TextArea id="statement" rows={3} value={statement} onChange={(event) => setStatement(event.target.value)} placeholder="e.g. I'd like to be able to speak up in team meetings without rehearsing it for an hour first." />
            </Field>
          </div>
        ) : (
          <>
            {question.maxSelections && question.maxSelections > 1 ? <p className="mt-3 text-xs" style={{ color: "var(--text-faint)" }}>Choose up to {question.maxSelections}.</p> : null}
            <div className="mt-3 flex flex-wrap gap-2">
              {question.options?.map((option) => {
                const selected = (answers[question.id] ?? []).includes(option.value);
                return (
                  <button key={option.value} onClick={() => toggle(question.id, option.value, question.maxSelections ?? 1)} aria-pressed={selected} className="rounded-[10px] border px-3.5 py-2 text-left text-sm transition-colors" style={{ background: selected ? "var(--accent-soft)" : "var(--surface)", borderColor: selected ? "var(--accent)" : "var(--border-strong)", color: selected ? "var(--accent)" : "var(--text)" }}>
                    {option.label}
                  </button>
                );
              })}
            </div>
          </>
        )}
      </Card>

      {saveError ? <p className="mt-4 rounded-[10px] border px-3 py-2.5 text-sm" role="alert" style={{ background: "var(--danger-soft)", borderColor: "var(--danger)", color: "var(--text)" }}>{saveError}</p> : null}

      {isLast ? (
        <Card className="mt-4">
          <h2 className="text-base font-semibold">Your first session</h2>
          <p className="mt-2 text-sm leading-relaxed">{describeProfile(preview)}</p>
          <ol className="mt-3 space-y-1.5 text-sm">
            <li className="flex gap-2">
              <span className="tabular-nums" style={{ color: "var(--text-faint)" }}>1.</span>
              Your first skill, with a two-minute principle behind it
            </li>
            <li className="flex gap-2">
              <span className="tabular-nums" style={{ color: "var(--text-faint)" }}>2.</span>
              A short rehearsal, so you have heard yourself try it once
            </li>
            <li className="flex gap-2">
              <span className="tabular-nums" style={{ color: "var(--text-faint)" }}>3.</span>
              One real-world mission: a single specific thing to do in an actual conversation
            </li>
          </ol>
          <p className="mt-3 text-xs leading-relaxed" style={{ color: "var(--text-faint)" }}>
            These starting points are provisional guesses, not measurements — the app learns what is actually
            true from what you record after real conversations. You can correct any of it at any time from the
            Skills page.
          </p>
        </Card>
      ) : null}

      <div className="mt-6 flex items-center justify-between">
        <Button variant="ghost" onClick={() => setIndex((value) => Math.max(0, value - 1))} disabled={index === 0}><ArrowLeft size={16} aria-hidden="true" /> Back</Button>
        <div className="flex gap-2">
          {question.optional || (answers[question.id]?.length ?? 0) === 0 ? <Button variant="ghost" onClick={() => (isLast ? void finish() : setIndex((value) => value + 1))}>Skip</Button> : null}
          <Button onClick={() => (isLast ? void finish() : setIndex((value) => value + 1))} disabled={saving}>
            {isLast ? (saving ? "Setting up…" : "Start training") : "Next"}
            {!isLast ? <ArrowRight size={16} aria-hidden="true" /> : null}
          </Button>
        </div>
      </div>
    </div>
  );
}
