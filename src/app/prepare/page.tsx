"use client";

import Link from "next/link";
import { useState } from "react";
import { ArrowRight, CalendarClock, Check, Plus, Trash2 } from "lucide-react";
import { useStore } from "@/state/store";
import { TRAINING_CONTEXT_LABELS } from "@/domain/types";
import type { PreparationPlan, UpcomingSituation } from "@/domain/preparation";
import { Badge, Button, Card, EmptyState, PageHeader, Skeleton, TextInput } from "@/components/ui";
import { Meta } from "@/components/meta";

// ---------------------------------------------------------------------------
// Preparation.
//
// The screen answers one question — "what is coming, and what do I do about it?"
// — and then gets out of the way. A situation the user told us about becomes a
// pathway sized to the time available, and the last step is always the real
// thing, because that is the only step that counts.
//
// The user's words are never rewritten here. If Rapport misread "presentation",
// the recognition is shown with the skills it chose and a one-tap correction,
// rather than the app quietly training something else.
// ---------------------------------------------------------------------------

const URGENCY_COPY: Record<PreparationPlan["urgency"], { label: string; tone: "accent" | "warn" | "danger" }> = {
  imminent: { label: "Tomorrow", tone: "danger" },
  soon: { label: "This week", tone: "warn" },
  comfortable: { label: "Plenty of time", tone: "accent" },
};

const CONTEXT_LABEL = TRAINING_CONTEXT_LABELS;

const OUTCOME_OPTIONS: { value: "yes" | "partly" | "no" | "not-needed"; label: string }[] = [
  { value: "yes", label: "I did it" },
  { value: "partly", label: "Partly" },
  { value: "no", label: "It didn't come up" },
  { value: "not-needed", label: "Didn't need it" },
];

export default function PreparePage() {
  const store = useStore();
  const [adding, setAdding] = useState(false);
  const [description, setDescription] = useState("");
  const [when, setWhen] = useState("");

  const active = store.upcoming.filter((item) => !item.resolvedAt);
  const past = store.upcoming.filter((item) => item.resolvedAt);

  if (!store.ready) {
    return (
      <div className="space-y-6" role="status" aria-live="polite" aria-busy="true" aria-label="Loading preparation plans">
        <PageHeader title="Something coming up?" />
        <Skeleton className="h-10 w-56" />
        <Skeleton className="h-28 w-full" />
      </div>
    );
  }

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!description.trim()) return;
    await store.addUpcomingSituation(description, when);
    setDescription("");
    setWhen("");
    setAdding(false);
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Something coming up?"
        subtitle="Tell Rapport what is on. It builds a short preparation path and helps you record what actually happened afterwards."
      />

      {adding ? (
        <Card>
          <form onSubmit={submit} className="space-y-3">
            <div>
              <label htmlFor="prep-what" className="text-sm font-medium">
                What is happening?
              </label>
              <TextInput
                id="prep-what"
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                placeholder="I have a presentation next Thursday"
                autoFocus
              />
              <p className="mt-1.5 text-xs" style={{ color: "var(--text-faint)" }}>
                In your own words. Rapport reads it locally — nothing is sent anywhere.
              </p>
            </div>
            <div>
              <label htmlFor="prep-when" className="text-sm font-medium">
                When?
              </label>
              <TextInput
                id="prep-when"
                value={when}
                onChange={(event) => setWhen(event.target.value)}
                placeholder="next Thursday"
              />
              <p className="mt-1.5 text-xs" style={{ color: "var(--text-faint)" }}>
                Leave blank and it reads the date from your sentence. You can correct it after.
              </p>
            </div>
            <div className="flex gap-2">
              <Button type="submit">Build my plan</Button>
              <Button type="button" variant="secondary" onClick={() => setAdding(false)}>
                Cancel
              </Button>
            </div>
          </form>
        </Card>
      ) : (
        <Button onClick={() => setAdding(true)}>
          <Plus className="h-4 w-4" aria-hidden="true" /> I have something coming up
        </Button>
      )}

      {active.length === 0 && !adding ? (
        <EmptyState
          title="Nothing on the horizon"
          body="When a conversation, presentation or meeting is coming up, add it here and Rapport will work out what to practise first — sized to the time you actually have."
        />
      ) : null}

      {store.upcomingPlans.map((plan) => (
        <PreparationCard key={plan.situation.id} plan={plan} />
      ))}

      {past.length > 0 ? (
        <section className="space-y-2">
          <h2 className="text-sm font-medium" style={{ color: "var(--text-muted)" }}>
            Already happened
          </h2>
          {past.map((situation) => (
            <PastSituation key={situation.id} situation={situation} />
          ))}
        </section>
      ) : null}
    </div>
  );
}

function PreparationCard({ plan }: { plan: PreparationPlan }) {
  const store = useStore();
  const [open, setOpen] = useState(false);
  const isPast = plan.daysAway < 0;
  const urgency = isPast ? { label: "Missed", tone: "neutral" as const } : URGENCY_COPY[plan.urgency];
  const showUrgencyBadge = isPast || plan.urgency !== "comfortable";

  return (
    <Card>
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className="-m-2 flex w-[calc(100%+1rem)] items-start justify-between gap-3 rounded-[10px] p-2 text-left transition-colors hover:bg-[var(--surface-sunken)]"
      >
        <div className="min-w-0 flex-1">
          <p className="font-display text-[22px] leading-[1.2] font-semibold tracking-tight">{plan.situation.description}</p>
          <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1.5 text-xs" style={{ color: "var(--text-faint)" }}>
            <CalendarClock className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{plan.situation.happensOn}</span>
            <span>{CONTEXT_LABEL[plan.situation.context]}</span>
            {!isPast && plan.daysAway >= 0 ? (
              <span className="flex items-baseline gap-1">
                <span className="font-display text-[20px] leading-none font-semibold tabular-nums" style={{ color: "var(--text)" }}>
                  {plan.daysAway}
                </span>
                <span className="text-[11px]">{plan.daysAway === 1 ? "day" : "days"}</span>
              </span>
            ) : null}
            {showUrgencyBadge ? <Badge tone={urgency.tone}>{urgency.label}</Badge> : <span>{urgency.label}</span>}
          </div>
          {!open ? (
            <Meta
              className="mt-2 text-sm"
              style={{ color: "var(--text-muted)" }}
              items={[
                `${plan.steps.filter((step) => step.minutes > 0).length} steps`,
                `${plan.steps.reduce((sum, step) => sum + step.minutes, 0)} min of prep`,
              ]}
            />
          ) : null}
        </div>
        <ArrowRight
          className={`mt-1 h-4 w-4 shrink-0 transition-transform ${open ? "rotate-90" : ""}`}
          aria-hidden="true"
          style={{ color: "var(--text-faint)" }}
        />
      </button>

      {open ? (
        <div className="mt-4 space-y-4">
          <div>
            <h3 className="text-sm font-medium">What to practise</h3>
            <ul className="mt-2 space-y-2">
              {plan.focusSkills.map((focus) => (
                <li key={focus.skill.id} className="text-sm">
                  <span className="font-medium">{focus.skill.name}</span>
                  <span style={{ color: "var(--text-faint)" }}> — {focus.reason}</span>
                </li>
              ))}
            </ul>
            <p className="mt-2 text-xs" style={{ color: "var(--text-faint)" }}>
              Recognised from what you wrote. If any of these is wrong,{" "}
              <Link href="/skills" className="underline">
                tell Rapport what you actually need
              </Link>
              .
            </p>
          </div>

          <div>
            <h3 className="text-sm font-medium">Your plan</h3>
            <ol className="mt-2 space-y-1">
              {plan.steps.map((step) => {
                const body = (
                  <>
                    <div className="min-w-0">
                      <p className="text-sm font-medium">{step.title}</p>
                      <p className="mt-0.5 text-xs leading-relaxed" style={{ color: "var(--text-muted)" }}>
                        {step.rationale}
                      </p>
                    </div>
                    {step.minutes > 0 ? (
                      <span className="shrink-0 text-xs" style={{ color: "var(--text-muted)" }}>
                        {step.minutes} min
                      </span>
                    ) : null}
                  </>
                );
                return (
                  <li key={step.id}>
                    {step.minutes > 0 && step.href ? (
                      <Link
                        href={step.href}
                        className="-mx-2 flex items-start justify-between gap-3 rounded-[10px] px-2 py-1.5 transition-colors hover:bg-[var(--surface-sunken)]"
                      >
                        {body}
                      </Link>
                    ) : (
                      <div className="-mx-2 flex items-start justify-between gap-3 px-2 py-1.5">{body}</div>
                    )}
                  </li>
                );
              })}
            </ol>
          </div>

          <div>
            <h3 className="text-sm font-medium">What counts as ready</h3>
            <p className="mt-1 text-sm" style={{ color: "var(--text-muted)" }}>
              {plan.successDefinition}
            </p>
          </div>

          <div className="flex flex-wrap gap-2 pt-1">
            <ResolveSituation situation={plan.situation} />
            <Button
              variant="ghost"
              size="sm"
              onClick={() => void store.removeUpcomingSituation(plan.situation.id)}
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" /> Not happening
            </Button>
          </div>
        </div>
      ) : null}
    </Card>
  );
}

function ResolveSituation({ situation }: { situation: UpcomingSituation }) {
  const store = useStore();
  const [open, setOpen] = useState(false);
  const [answer, setAnswer] = useState<"yes" | "partly" | "no" | "not-needed" | null>(null);
  const [difficulty, setDifficulty] = useState<number | null>(null);
  const [notes, setNotes] = useState("");
  // Difficulty is only meaningful if something actually happened, so it is asked
  // only then — and it is required, because "it landed" has to be distinguishable
  // from "I got through it", or the count only ever goes up.
  const used = answer === "yes" || answer === "partly";

  if (!open) {
    return (
      <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>
        <Check className="h-3.5 w-3.5" aria-hidden="true" /> It happened — record it
      </Button>
    );
  }

  return (
    <div className="w-full space-y-3 rounded-[10px] border p-3" style={{ borderColor: "var(--border-soft)" }}>
      <div>
        <p className="text-sm font-medium">Did you use it in the moment?</p>
        <div className="mt-2 flex flex-wrap gap-2" role="group" aria-label="Whether you used the behaviour">
          {OUTCOME_OPTIONS.map((option) => (
            <Button
              key={option.value}
              size="sm"
              variant={answer === option.value ? "primary" : "secondary"}
              aria-pressed={answer === option.value}
              onClick={() => setAnswer(option.value)}
            >
              {option.label}
            </Button>
          ))}
        </div>
      </div>
      {used ? (
        <fieldset>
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
          <p className="mt-1.5 text-xs leading-relaxed" style={{ color: "var(--text-faint)" }}>
            1 = easy, 5 = very hard. Same question whether you practised it here or did it for real.
          </p>
        </fieldset>
      ) : null}
      <div>
        <label htmlFor={`notes-${situation.id}`} className="text-sm font-medium">
          What happened?
        </label>
        <textarea
          id={`notes-${situation.id}`}
          value={notes}
          onChange={(event) => setNotes(event.target.value)}
          rows={3}
          placeholder="Optional. What actually happened, in a sentence or two."
          className="mt-1.5 w-full rounded-[10px] border bg-transparent px-3 py-2 text-[15px]"
          style={{ borderColor: "var(--border-soft)", color: "var(--text)" }}
        />
      </div>
      <div className="flex gap-2">
        <Button
          size="sm"
          disabled={answer === null || (used && difficulty === null)}
          onClick={() => {
            if (!answer) return;
            if (used && difficulty === null) return;
            void store.resolveUpcomingSituation(situation.id, {
              usedTheSkills: answer,
              difficulty: used && difficulty !== null ? difficulty : undefined,
              notes: notes.trim(),
            });
          }}
        >
          Save
        </Button>
        <Button size="sm" variant="secondary" onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

function PastSituation({ situation }: { situation: UpcomingSituation }) {
  const outcome = situation.outcome;
  const label =
    outcome?.usedTheSkills === "yes"
      ? "Used it"
      : outcome?.usedTheSkills === "partly"
        ? "Used it partly"
        : outcome?.usedTheSkills === "not-needed"
          ? "Did not need it"
          : outcome?.usedTheSkills === "no"
            ? "Did not come up"
            : "No answer";
  return (
    <Card>
      <div className="min-w-0">
        <p className="text-sm" style={{ color: "var(--text-muted)" }}>
          {situation.description}
        </p>
        <Meta
          className="mt-1 text-xs"
          style={{ color: "var(--text-faint)" }}
          items={[situation.happensOn, label, outcome?.notes ? `"${outcome.notes}"` : null]}
        />
      </div>
    </Card>
  );
}
