"use client";

import Link from "next/link";
import { useState } from "react";
import { activeChallengeAttempt, buildTrainingGuidance, challengeReminder } from "@/domain/training";
import { focusHistoryFrom, recentEvidence } from "@/domain/events";
import { getSkill } from "@/domain/skills";
import { recentCompletedScenarioIds } from "@/domain/scenarios";
import { Badge, Button, Card, Evidence, Hedged, Skeleton } from "@/components/ui";
import { useNow } from "@/state/clock";
import { useStore } from "@/state/store";
import { Meta } from "./meta";

/**
 * The adaptive part of Training in one place. The card is intentionally an
 * explanation surface as well as a control surface: every adjustment has a
 * visible reason and none requires an AI provider.
 */
export function TrainingPlan() {
  const store = useStore();
  const now = useNow();
  const [exerciseDone, setExerciseDone] = useState(false);
const [recording, setRecording] = useState(false);
  if (!store.ready) {
    return (
      <div className="mt-6" role="status" aria-live="polite" aria-busy="true" aria-label="Loading training plan">
        <Card as="section">
          <Skeleton className="h-4 w-32" />
          <Skeleton className="mt-3 h-6 w-2/3" />
          <Skeleton className="mt-2 h-4 w-full" />
          <Skeleton className="mt-4 h-24 w-full" />
        </Card>
      </div>
    );
  }

  const focusSkillId = store.todayPlan?.session.focusSkillId ?? store.states[0]?.skillId;
  if (!focusSkillId) return null;

  const skill = getSkill(focusSkillId);
  const offset = store.user?.timezoneOffsetMinutes ?? 0;
  const evidence = recentEvidence(store.events).filter((item) => item.skillId === focusSkillId);
  const guidance = buildTrainingGuidance({
    skillId: focusSkillId,
    states: store.states,
    recentScenarioIds: recentCompletedScenarioIds(store.simulations, 6),
    recentPerformances: evidence.map((item) => item.performance),
    evaluations: store.evaluations,
    focusHistory: focusHistoryFrom(store.events, offset),
    now,
    preferenceAssistLevel: store.preference.assistLevel,
    timezoneOffsetMinutes: offset,
  });
  const openChallenge = activeChallengeAttempt(store.attempts);
  const reminder = openChallenge ? challengeReminder(openChallenge, now, offset) : null;

  if (!guidance) return null;

  return (
    <Card as="section" className="mt-6">
      {skill ? <p className="text-xs font-medium" style={{ color: "var(--text-muted)" }}>{skill.name}</p> : null}
      <h2 className="mt-1 font-display text-[26px] leading-[1.15] font-semibold tracking-tight">The next exposure adapts to your evidence</h2>
      <p className="mt-1.5 text-sm leading-relaxed" style={{ color: "var(--text-muted)" }}>
        The loop fades support, recycles repeated errors and leaves a gap before checking whether a skill transfers.
        You can always choose another situation.
      </p>

      <section className="mt-4 rounded-[10px] border p-4" style={{ borderColor: "var(--accent)" }}>
        <div className="flex flex-wrap items-baseline gap-2">
          <span
            className="text-sm font-semibold"
            style={{ color: guidance.stage.stage === "delayed-retest" ? "var(--warn)" : undefined }}
          >
            {guidance.stage.label}
          </span>
          <span className="text-xs" style={{ color: "var(--text-faint)" }}>Current training stage</span>
        </div>
        <p className="mt-2 text-sm leading-relaxed">{guidance.stage.reason}</p>
        <p className="mt-2 text-xs" style={{ color: "var(--text-muted)" }}>{guidance.stage.next}</p>
      </section>

      <div className="mt-5 grid gap-3 sm:grid-cols-2">
        <section className="rounded-[10px] border p-4" style={{ borderColor: "var(--border)" }}>
          <p className="text-xs font-medium" style={{ color: "var(--text-muted)" }}>Assistance fading</p>
          <h3 className="mt-1 text-sm font-semibold">{guidance.assistance.label}</h3>
          <p className="mt-1.5 text-sm leading-relaxed" style={{ color: "var(--text-muted)" }}>
            {guidance.assistance.summary}
          </p>
          <p className="mt-2 text-xs" style={{ color: "var(--text-faint)" }}>{guidance.assistance.next}</p>
        </section>

        <section className="rounded-[10px] border p-4" style={{ borderColor: "var(--border)" }}>
          <p className="text-xs font-medium" style={{ color: "var(--text-muted)" }}>Adaptive scenario</p>
          {guidance.scenario ? (
            <>
              <h3 className="mt-1 text-sm font-semibold">{guidance.scenario.scenario.title}</h3>
              <Meta
                className="mt-1 text-xs"
                style={{ color: "var(--text-faint)" }}
                items={[`Difficulty ${guidance.scenario.difficulty}/5`, selectionLabel(guidance.scenario.selection)]}
              />
              <p className="mt-2 text-xs leading-relaxed" style={{ color: "var(--text-muted)" }}>
                {guidance.scenario.reason}
              </p>
              <div className="mt-3">
                <Link href={`/practise/${encodeURIComponent(guidance.scenario.scenario.id)}`}>
                  <Button size="sm">Start this situation</Button>
                </Link>
              </div>
            </>
          ) : (
            <p className="mt-2 text-sm" style={{ color: "var(--text-muted)" }}>
              Build a situation from the practice description below to add a personalised scenario.
            </p>
          )}
        </section>
      </div>

      {guidance.recurringError ? (
        guidance.recurringError.strength === "confirmed" ? (
          <section className="mt-3 rounded-[10px] border p-4" style={{ borderColor: "var(--warn)" }}>
            <Badge tone="warn">Recurring error recycled</Badge>
            <h3 className="mt-2 text-sm font-semibold">{guidance.recurringError.message}</h3>
            <p className="mt-2 text-sm leading-relaxed">{guidance.recurringError.exercise.prompt}</p>
            <Evidence items={guidance.recurringError.exercise.criteria} />
            {exerciseDone ? (
              <p className="mt-3 text-xs" style={{ color: "var(--accent)" }}>Recycled exercise recorded.</p>
            ) : (
              <div className="mt-3 flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={recording}
                  onClick={async () => {
                    setRecording(true);
                    try {
                      await store.recordExercise(guidance.recurringError!.exercise, 0.7);
                      setExerciseDone(true);
                    } finally {
                      setRecording(false);
                    }
                  }}
                >
                  I practised it
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={recording}
                  onClick={async () => {
                    setRecording(true);
                    try {
                      await store.recordExercise(guidance.recurringError!.exercise, 0.9);
                      setExerciseDone(true);
                    } finally {
                      setRecording(false);
                    }
                  }}
                >
                  It felt solid
                </Button>
              </div>
            )}
          </section>
        ) : (
          <section className="mt-3 rounded-[10px] border p-4" style={{ borderColor: "var(--border)" }}>
            <p className="text-xs font-medium" style={{ color: "var(--text-muted)" }}>Watch</p>
            <h3 className="mt-1 text-sm font-semibold">{guidance.recurringError.message}</h3>
            <p className="mt-2 text-sm leading-relaxed" style={{ color: "var(--text-muted)" }}>
              {guidance.recurringError.exercise.prompt}
            </p>
          </section>
        )
      ) : null}

      <div className="mt-3 space-y-3">
        {guidance.prerequisite ? (
          <div className="rounded-[10px] border p-4" style={{ borderColor: "var(--border)" }}>
            <p className="text-xs font-medium" style={{ color: "var(--text-muted)" }}>Prerequisite route</p>
            <p className="mt-1 text-sm leading-relaxed">
              Build <Link className="font-medium underline" href={`/skills/${encodeURIComponent(guidance.prerequisite.requiredSkillId)}`}>
                {guidance.prerequisite.requiredSkillName}
              </Link> first. {guidance.prerequisite.rationale}
            </p>
          </div>
        ) : null}

        {guidance.maintenance.due || guidance.retest ? (
          <div className="rounded-[10px] border p-4" style={{ borderColor: "var(--border)" }}>
            <div className="flex flex-wrap items-center gap-2">
              {guidance.maintenance.due ? (
                <span className="text-xs font-medium" style={{ color: "var(--text-muted)" }}>Maintenance practice</span>
              ) : null}
              {guidance.retest ? (
                guidance.retest.due ? (
                  <Badge tone="warn">Retest due</Badge>
                ) : (
                  <span className="text-xs font-medium" style={{ color: "var(--text-muted)" }}>Delayed retest</span>
                )
              ) : null}
            </div>
            {guidance.maintenance.due ? <p className="mt-2 text-sm">{guidance.maintenance.message}</p> : null}
            {guidance.retest ? <p className="mt-2 text-sm" style={{ color: "var(--text-muted)" }}>{guidance.retest.message}</p> : null}
          </div>
        ) : null}

        {guidance.overpractice.isOverpractised ? (
          <Hedged label="Overpractice check">{guidance.overpractice.message}</Hedged>
        ) : null}

        {reminder ? (
          <section className="rounded-[10px] border p-4" style={{ borderColor: reminder.due ? "var(--accent)" : "var(--border)" }}>
            {reminder.due ? (
              <Badge tone="accent">{reminder.label}</Badge>
            ) : (
              <p className="text-xs font-medium" style={{ color: "var(--text-muted)" }}>{reminder.label}</p>
            )}
            <p className="mt-2 text-sm leading-relaxed" style={{ color: "var(--text-muted)" }}>{reminder.detail}</p>
            <div className="mt-3 flex flex-wrap gap-2">
              {reminder.due ? (
                <Button size="sm" variant="secondary" onClick={() => void store.postponeChallenge(openChallenge!.id, 1)}>
                  Remind me tomorrow
                </Button>
              ) : (
                <Button size="sm" variant="ghost" onClick={() => void store.postponeChallenge(openChallenge!.id, 0)}>
                  Bring it back today
                </Button>
              )}
            </div>
          </section>
        ) : null}
      </div>
    </Card>
  );
}

function selectionLabel(selection: "personalised" | "error-recycle" | "maintenance" | "retest"): string {
  switch (selection) {
    case "error-recycle":
      return "Error recycle";
    case "maintenance":
      return "Maintenance";
    case "retest":
      return "Delayed retest";
    default:
      return "Personalised";
  }
}

