"use client";

import Link from "next/link";
import { useState } from "react";
import { ArrowRight, Check, RefreshCw, X } from "lucide-react";
import { useStore } from "@/state/store";
import { getSkill } from "@/domain/skills";
import { estimatedMinutes, homeSummary } from "@/domain/session";
import { consistency } from "@/domain/progress";
import { IndependenceSummary } from "@/components/independence-summary";
import { stateFor } from "@/domain/mastery";
import { activeChallengeAttempt, challengeReminder } from "@/domain/training";
import { behaviourLabel } from "@/domain/behaviours";
import { Badge, Button, Card, Evidence, PageHeader, Skeleton } from "@/components/ui";
import { LessonPanel } from "@/components/lesson-panel";
import { ReflectionForm } from "@/components/reflection-form";
import { useNow } from "@/state/clock";

// ---------------------------------------------------------------------------
// Today.
//
// The screen answers three questions in order, and nothing else appears above
// them: what am I practising, why, and what do I do next. Everything else on
// this page is below the fold by design.
// ---------------------------------------------------------------------------

export default function TodayPage() {
  const store = useStore();
  const now = useNow();
  const { todayPlan, ready, states, attempts } = store;
const [openLesson, setOpenLesson] = useState(false);
const [reflectingOn, setReflectingOn] = useState<string | null>(null);
const [challengeAttemptId, setChallengeAttemptId] = useState<string | null>(null);
const [assigning, setAssigning] = useState(false);

  if (!ready) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-40 w-full" />
        <Skeleton className="h-24 w-full" />
      </div>
    );
  }

  if (!todayPlan) {
    return (
      <>
        <PageHeader title="Today" />
        <Card>
          <p className="text-sm" style={{ color: "var(--text-muted)" }}>
            Setting up your first session. If this persists, your profile may not have been created —{" "}
            <Link href="/onboarding" className="underline">start onboarding</Link>.
          </p>
        </Card>
      </>
    );
  }

  const state = states.find((item) => item.skillId === todayPlan.session.focusSkillId);
  const summary = homeSummary(todayPlan, state);
  const skill = getSkill(todayPlan.session.focusSkillId);
  const completedKinds = new Set(
    todayPlan.session.steps.filter((step) => step.completedAt).map((step) => step.kind),
  );
  const lessonDone = completedKinds.has("lesson");
  const simulationDone = completedKinds.has("simulation");
  const challengeDone = completedKinds.has("challenge");
  const reflectionDone = completedKinds.has("reflection");
  const openAttempt = activeChallengeAttempt(attempts);
  const reminder = openAttempt ? challengeReminder(openAttempt, now, store.user?.timezoneOffsetMinutes ?? 0) : null;
  const missionChallenge = openAttempt?.challenge ?? todayPlan.challenge?.challenge ?? null;
  const missionObjective = openAttempt?.challenge.objective ?? todayPlan.challenge?.objectiveText ?? "";
  const remainingMinutes = todayPlan.session.steps
    .filter((step) => !step.completedAt)
    .reduce((sum, step) => sum + step.estimatedMinutes, 0);
  const streak = consistency(store.events, new Date().toISOString(), 28, store.user?.timezoneOffsetMinutes ?? 0);
  const independence = store.independence;

  const startChallenge = async () => {
    // Double-click guard: `openAttempt` is stale inside the second closure, so
    // two rapid clicks would assign two challenges.
    if (assigning) return;
    setAssigning(true);
    try {
      const attempt = openAttempt ?? (await store.assignChallenge(todayPlan.session.focusSkillId));
      setChallengeAttemptId(attempt.id);
    } finally {
      setAssigning(false);
    }
  };

  return (
    <>
      {/* No streak in the headline. The chain is a property of the calendar, not
          of the person's life, and leading with it rewards opening the app on a
          day when nothing is worth practising. It appears once, quietly, at the
          bottom. */}
      <PageHeader
        title="Today"
        subtitle={`${remainingMinutes === estimatedMinutes(todayPlan.session) ? `${remainingMinutes} min practice` : `${remainingMinutes} min left`} · ${todayPlan.challenge ? "1 real-world mission" : "no mission today"}`}
      />

      <IndependenceSummary assessment={independence} variant="compact" />

      {/* Stage 1 — LEARN */}
      <Card className="rise">
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone="accent">1 · Learn</Badge>
          {todayPlan.trainingStage ? <Badge>{todayPlan.trainingStage.label}</Badge> : null}
          {lessonDone ? <Badge tone="accent"><Check size={12} aria-hidden="true" /> Learned today</Badge> : null}
          {state && state.attemptCount > 0 ? <Badge>{stateFor(state.mastery)}</Badge> : <Badge>New</Badge>}
        </div>
        <p className="mt-3 text-xs font-medium uppercase tracking-wide" style={{ color: "var(--text-muted)" }}>
          {"Today's focus"}
        </p>
        <h2 className="mt-1 text-xl font-semibold tracking-tight">{summary.practising}</h2>
        <p className="mt-2 text-sm leading-relaxed" style={{ color: "var(--text-muted)" }}>
          {summary.why}
        </p>
        {skill ? (
          <p className="mt-3 text-sm leading-relaxed">{skill.summary}</p>
        ) : null}

        <div className="mt-5 flex flex-wrap gap-2">
          {todayPlan.lesson && !lessonDone && !openLesson ? (
            <Button onClick={() => setOpenLesson(true)}>
              {summary.next} <ArrowRight size={16} aria-hidden="true" />
            </Button>
          ) : todayPlan.scenario ? (
            <Link href={`/practise/${encodeURIComponent(todayPlan.scenario.id)}`}>
              <Button>
                Start practising <ArrowRight size={16} aria-hidden="true" />
              </Button>
            </Link>
          ) : null}
          <Link href={`/skills/${encodeURIComponent(todayPlan.session.focusSkillId)}`}>
            <Button variant="secondary">Why this skill?</Button>
          </Link>
        </div>
      </Card>

      {openLesson && todayPlan.lesson && !lessonDone ? (
        <div className="mt-4">
          <LessonPanel
            lesson={todayPlan.lesson}
            onDone={async () => {
              await store.recordLessonRead(todayPlan.session.focusSkillId, todayPlan.lesson!.id);
              setOpenLesson(false);
            }}
          />
        </div>
      ) : null}

      {/* Stage 2 — SIMULATE: preparation for the real thing */}
      {todayPlan.scenario ? (
        <Card className="mt-4">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <Badge>2 · Simulate</Badge>
                {simulationDone ? <Badge tone="accent"><Check size={12} aria-hidden="true" /> Done today</Badge> : null}
                <span className="text-xs" style={{ color: "var(--text-faint)" }}>preparation for the real thing</span>
              </div>
              <h3 className="mt-1.5 text-base font-semibold">{todayPlan.scenario.title}</h3>
              <p className="mt-1.5 text-sm leading-relaxed" style={{ color: "var(--text-muted)" }}>
                {todayPlan.scenario.context}
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <Badge>Difficulty {todayPlan.scenario.difficulty}/5</Badge>
                {todayPlan.assistLevel !== "none" ? <Badge>Hints: {todayPlan.assistLevel}</Badge> : <Badge tone="accent">No hints</Badge>}
              </div>
            </div>
          </div>
          <div className="mt-4">
            <Link href={`/practise/${encodeURIComponent(todayPlan.scenario.id)}`}>
              <Button variant="secondary">{simulationDone ? "Practise again" : "Open"}</Button>
            </Link>
          </div>
        </Card>
      ) : null}

      {/* Stage 3 — USE IT FOR REAL */}
      {todayPlan.challenge ? (
        <Card className="mt-4">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone="accent">3 · Use it for real</Badge>
            {challengeDone && reflectionDone ? <Badge tone="accent"><Check size={12} aria-hidden="true" /> Closed today</Badge> : null}
            {missionChallenge?.behaviour ? (
              <Badge>{behaviourLabel(missionChallenge.behaviour)}</Badge>
            ) : null}
            {openAttempt && openAttempt.challenge.skillId !== todayPlan.session.focusSkillId ? (
              <Badge>Carried forward</Badge>
            ) : null}
            <Badge>1 mission today</Badge>
          </div>
          <p className="mt-2 text-[15px] leading-relaxed">{missionObjective}</p>
          <Evidence items={missionChallenge?.completionCriteria ?? []} />

          {challengeDone && reflectionDone ? (
            <p className="mt-4 text-sm" style={{ color: "var(--text-muted)" }}>
              This mission is closed for today. Rapport recorded the outcome without treating a skip as failure.
            </p>
          ) : (
            <div className="mt-4 flex flex-wrap gap-2">
              {challengeAttemptId || openAttempt ? (
                <Button onClick={() => setReflectingOn(challengeAttemptId ?? openAttempt?.id ?? null)}>
                  <Check size={16} aria-hidden="true" /> Log how it went
                </Button>
              ) : (
                <Button onClick={() => void startChallenge()} disabled={assigning}>
                  {assigning ? "Assigning…" : "Take this one"}
                </Button>
              )}
              {openAttempt ? (
                <Button
                  variant="ghost"
                  onClick={async () => {
                    const next = await store.swapChallenge(openAttempt.id);
                    setChallengeAttemptId(next?.id ?? null);
                  }}
                >
                  <RefreshCw size={15} aria-hidden="true" /> Swap
                </Button>
              ) : null}
              {openAttempt ? (
                <Button variant="ghost" onClick={() => store.skipChallenge(openAttempt.id, "not today")}>
                  <X size={15} aria-hidden="true" /> Not today
                </Button>
              ) : null}
              {openAttempt && reminder ? (
                <Button
                  variant="ghost"
                  onClick={() => void store.postponeChallenge(openAttempt.id, reminder.due ? 1 : 0)}
                >
                  {reminder.due ? "Remind me tomorrow" : "Bring it back today"}
                </Button>
              ) : null}
            </div>
          )}
          {reminder ? (
            <p className="mt-3 text-xs" style={{ color: "var(--text-faint)" }}>
              {reminder.label}. {reminder.detail}
            </p>
          ) : null}
          <p className="mt-3 text-[11px]" style={{ color: "var(--text-faint)" }}>
            Swapping and skipping cost nothing — they tell the app which challenges suit you, and are never counted against you.
          </p>
        </Card>
      ) : null}

      {reflectingOn ? (
        <div className="mt-4">
          <ReflectionForm
            attemptId={reflectingOn}
            onDone={() => {
              setReflectingOn(null);
              setChallengeAttemptId(null);
            }}
          />
        </div>
      ) : null}

      {/* Neutral, secondary, and pointed at outcomes rather than attendance. */}
      <p className="mt-6 text-center text-xs" style={{ color: "var(--text-faint)" }}>
        {independence.next.length > 0 ? (
          <>Next: {independence.next.find((item) => !item.met)?.statement ?? independence.next[0]?.statement ?? "keep using these in real conversations."}</>
        ) : (
          <>Nothing further is needed here. Use the skills and check back later.</>
        )}
      </p>
      <p className="mt-2 text-center text-[11px]" style={{ color: "var(--text-faint)" }}>
        {streak.activeDays > 0
          ? `${streak.activeDays} day${streak.activeDays === 1 ? "" : "s"} of practice in the last four weeks.`
          : "No practice logged yet."}{" "}
        Training more than this does not speed anything up.
      </p>
    </>
  );
}

