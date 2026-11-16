"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { ArrowRight, Check, RefreshCw, X } from "lucide-react";
import { useStore } from "@/state/store";
import { getSkill } from "@/domain/skills";
import { estimatedMinutes } from "@/domain/session";
import { consistency } from "@/domain/progress";
import { localDateFrom } from "@/domain/scheduling";
import { IndependenceSummary } from "@/components/independence-summary";
import { activeChallengeAttempt, challengeReminder } from "@/domain/training";
import { behaviourLabel } from "@/domain/behaviours";
import { MISSION_FOLLOW_UP_LABELS, MISSION_FOLLOW_UP_ANSWERS } from "@/domain/real-world-mission";
import type { MissionCheckin } from "@/domain/real-world-mission";
import { daysUntil } from "@/domain/preparation";
import { todayIso } from "@/domain/scheduling";
import { TRAINING_CONTEXTS, TRAINING_CONTEXT_LABELS } from "@/domain/types";
import { Badge, Button, Card, Evidence, PageHeader, Skeleton } from "@/components/ui";
import { LessonPanel } from "@/components/lesson-panel";
import { ReflectionForm } from "@/components/reflection-form";
import { useNow } from "@/state/clock";

// ---------------------------------------------------------------------------
// Today.
//
// The real-world mission is the product; everything in the app is preparation
// for it. So this screen answers only the questions that matter, in order:
//
//   1. Is an older mission due a follow-up?
//   2. What behaviour am I working on, and why this one?
//   3. What exactly should I try in real life, and what counts as having tried?
//   4. What tiny preparation is worth doing first?
//   5. Do I even need to train today?
//
// A user who can answer those five should not need another screen.
// ---------------------------------------------------------------------------

const CONTEXT_LABEL = TRAINING_CONTEXT_LABELS;

export default function TodayPage() {
  const store = useStore();
  const now = useNow();
  const { todayPlan, ready, attempts } = store;
  const [openLesson, setOpenLesson] = useState(false);
  const [reflectingOn, setReflectingOn] = useState<string | null>(null);
  const [challengeAttemptId, setChallengeAttemptId] = useState<string | null>(null);
  const [assigning, setAssigning] = useState(false);
  // Inline panels replace the button that opened them. Focus has to move into
  // the panel and come back to the mission when it closes, or keyboard and
  // screen-reader users are left at the top of the document.
  const missionCard = useRef<HTMLDivElement | null>(null);
  const reflectionPanel = useRef<HTMLDivElement | null>(null);
  const lessonPanel = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (reflectingOn) reflectionPanel.current?.focus();
  }, [reflectingOn]);
  useEffect(() => {
    if (openLesson) lessonPanel.current?.focus();
  }, [openLesson]);

  const returnFocusToMission = () => requestAnimationFrame(() => missionCard.current?.focus());

  if (!ready) {
    return (
      <div className="space-y-4" role="status" aria-live="polite" aria-busy="true" aria-label="Loading today's plan">
        <span className="sr-only">Loading today’s plan…</span>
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
  const plan = todayPlan.missionPlan;
  const missionChallenge = openAttempt?.challenge ?? todayPlan.challenge?.challenge ?? null;
  const missionObjective = openAttempt?.challenge.objective ?? todayPlan.challenge?.objectiveText ?? "";
  const missionWhy = openAttempt
    ? plan?.reason ?? todayPlan.challenge?.reason ?? ""
    : todayPlan.challenge?.reason ?? "";
  const missionSuccess =
    plan?.successDefinition ??
    (missionChallenge?.completionCriteria.length
      ? missionChallenge.completionCriteria.join(" · ") +
        ". Doing those counts as a successful first attempt — how they respond is recorded, but it is not the pass mark."
      : "");
  const fading = todayPlan.fading;
  const remainingMinutes = todayPlan.session.steps
    .filter((step) => !step.completedAt)
    .reduce((sum, step) => sum + step.estimatedMinutes, 0);
  const streak = consistency(store.events, new Date().toISOString(), 28, store.user?.timezoneOffsetMinutes ?? 0);
  // Every day the user has ever practised, not just the last four weeks. A
  // returning user with six weeks of history must not be told they have no
  // history — that is the first sentence they read after being away.
  const lifetimeDays = new Set(
    store.events.map((event) => localDateFrom(event.at, store.user?.timezoneOffsetMinutes ?? 0)),
  ).size;
  const independence = store.independence;
  const checkIns = store.missionCheckIns;

  const startChallenge = async (situationId?: string) => {
    // Double-click guard: `openAttempt` is stale inside the second closure, so
    // two rapid clicks would assign two challenges.
    if (assigning) return;
    setAssigning(true);
    try {
      const attempt =
        openAttempt ??
        (await store.assignChallenge(todayPlan.session.focusSkillId, situationId ? { situationId } : undefined));
      setChallengeAttemptId(attempt.id);
    } finally {
      setAssigning(false);
    }
  };

  return (
    <>
      <PageHeader
        title="Today"
        subtitle={`${remainingMinutes === estimatedMinutes(todayPlan.session) ? `${remainingMinutes} min practice` : `${remainingMinutes} min left`} · ${todayPlan.challenge ? "1 real-world mission" : "no mission today"}`}
      />

      {/* 1. An older mission coming due is the most useful thing on the screen. */}
      {checkIns.map((checkIn) => (
        <FollowUpCard key={checkIn.mission.id} checkIn={checkIn} />
      ))}

      {/* 5. Do I even need to train today? Shown up front when the answer is no. */}
      {fading && fading.skipTraining ? (
        <Card className="rise">
          <Badge tone="accent">Nothing to practise</Badge>
          <p className="mt-3 text-[15px] leading-relaxed font-medium">{fading.headline}</p>
          <p className="mt-2 text-sm leading-relaxed" style={{ color: "var(--text-muted)" }}>
            {fading.detail}
          </p>
          {fading.nextTest ? (
            <p className="mt-3 text-sm">
              <span className="font-medium">Next test: </span>
              {fading.nextTest}
            </p>
          ) : null}
          <Evidence items={fading.evidence} />
        </Card>
      ) : null}

      <UpcomingSituationCard />

      <TodayContextPicker />

      {/* 2 + 3. The behaviour and the mission. This is the point of the app. */}
      <Card className="rise">
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone="accent">Use it for real</Badge>
          {missionChallenge?.behaviour ? (
            <Badge>{behaviourLabel(missionChallenge.behaviour)}</Badge>
          ) : null}
          {missionChallenge ? <Badge>Difficulty {missionChallenge.difficulty}/5</Badge> : null}
          {challengeDone && reflectionDone ? (
            <Badge tone="accent">
              <Check size={12} aria-hidden="true" /> Closed today
            </Badge>
          ) : null}
          {openAttempt && openAttempt.challenge.skillId !== todayPlan.session.focusSkillId ? (
            <Badge>Carried forward</Badge>
          ) : null}
        </div>

        <p className="mt-3 text-xs font-medium uppercase tracking-wide" style={{ color: "var(--text-muted)" }}>
          {"Today's focus"}
        </p>
        <h2 className="mt-1 text-xl font-semibold tracking-tight">{skill?.name ?? "Today's skill"}</h2>
        <p className="mt-2 text-sm leading-relaxed" style={{ color: "var(--text-muted)" }}>
          {todayPlan.session.focusReason}
        </p>

        <div
          ref={missionCard}
          tabIndex={-1}
          role="group"
          aria-label="Your mission today"
          aria-live="polite"
          aria-atomic="true"
          className="mt-4 rounded-[10px] border px-4 py-3.5"
          style={{ borderColor: "var(--accent)", background: "var(--accent-soft)" }}
        >
          <p className="text-xs font-medium uppercase tracking-wide" style={{ color: "var(--accent)" }}>
            Your mission today
          </p>
          <p className="mt-1.5 text-[15px] leading-relaxed font-medium">{missionObjective}</p>
          <Evidence items={missionChallenge?.completionCriteria ?? []} />
          {missionSuccess ? (
            <p className="mt-2 text-xs leading-relaxed" style={{ color: "var(--text-faint)" }}>
              {missionSuccess}
            </p>
          ) : null}
        </div>

        {missionWhy ? (
          <p className="mt-3 text-sm leading-relaxed" style={{ color: "var(--text-muted)" }}>
            <span className="font-medium" style={{ color: "var(--text)" }}>Why this one: </span>
            {missionWhy}
          </p>
        ) : null}

        {challengeDone && reflectionDone ? (
          <p className="mt-4 text-sm" style={{ color: "var(--text-muted)" }}>
            This mission is closed for today. Rapport recorded the outcome without treating a skip as failure. A
            follow-up will ask in a few days whether something similar came up.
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

        {/* The context is a choice, not a verdict. One tap moves the same
            behaviour into a room that actually fits the day. */}
        {plan && plan.alternatives.length > 0 && !(challengeDone && reflectionDone) ? (
          <div className="mt-4 border-t pt-3" style={{ borderColor: "var(--border)" }}>
            <p className="text-xs font-medium uppercase tracking-wide" style={{ color: "var(--text-muted)" }}>
              Does this suit your day? Try the same behaviour somewhere else
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              {plan.alternatives.map((situation) => (
                <Button
                  key={situation.id}
                  size="sm"
                  variant="secondary"
                  disabled={assigning}
                  onClick={async () => {
                    if (assigning) return;
                    setAssigning(true);
                    try {
                      const attempt = openAttempt
                        ? await store.swapMissionContext(openAttempt.id, situation.id)
                        : await store.assignChallenge(todayPlan.session.focusSkillId, { situationId: situation.id });
                      setChallengeAttemptId(attempt?.id ?? null);
                    } finally {
                      setAssigning(false);
                    }
                  }}
                >
                  {situation.label}
                </Button>
              ))}
            </div>
          </div>
        ) : null}

        {reminder ? (
          <p className="mt-3 text-xs" style={{ color: "var(--text-faint)" }}>
            {reminder.label}. {reminder.detail}
          </p>
        ) : null}
        <p className="mt-3 text-[11px]" style={{ color: "var(--text-faint)" }}>
          Swapping and skipping cost nothing — they tell the app which missions suit you, and are never counted
          against you.
        </p>
      </Card>

      {reflectingOn ? (
        <div ref={reflectionPanel} role="region" aria-label="Reflection" tabIndex={-1} className="mt-4">
          <ReflectionForm
            attemptId={reflectingOn}
            onDone={() => {
              setReflectingOn(null);
              setChallengeAttemptId(null);
              returnFocusToMission();
            }}
          />
        </div>
      ) : null}

      {/* 4. Tiny preparation — two minutes, optional, and deliberately small. */}
      {fading && fading.simulate === false ? (
        <Card className="mt-4">
          <div className="flex flex-wrap items-center gap-2">
            <Badge>Preparation</Badge>
            <Badge tone="accent">Not needed today</Badge>
          </div>
          <p className="mt-3 text-sm leading-relaxed" style={{ color: "var(--text-muted)" }}>
            {fading.headline ? `${fading.headline} ` : ""}
            Rehearsal has done its job here — the useful evidence now comes from real conversations.
          </p>
          <div className="mt-3">
            <Link href={`/skills/${encodeURIComponent(todayPlan.session.focusSkillId)}`}>
              <Button variant="ghost">Why this skill?</Button>
            </Link>
          </div>
        </Card>
      ) : (
        <Card className="mt-4">
          <div className="flex flex-wrap items-center gap-2">
            <Badge>Prepare · a few minutes</Badge>
            {todayPlan.lesson && !lessonDone ? <Badge>1 · Learn</Badge> : null}
            {todayPlan.scenario ? <Badge>2 · Rehearse</Badge> : null}
            {lessonDone ? (
              <Badge tone="accent">
                <Check size={12} aria-hidden="true" /> Learned today
              </Badge>
            ) : null}
            {simulationDone ? (
              <Badge tone="accent">
                <Check size={12} aria-hidden="true" /> Rehearsed today
              </Badge>
            ) : null}
            {todayPlan.assistLevel !== "none" ? (
              <Badge>Hints: {todayPlan.assistLevel}</Badge>
            ) : (
              <Badge tone="accent">No hints</Badge>
            )}
          </div>

          {todayPlan.scenario ? (
            <>
              <h3 className="mt-3 text-base font-semibold">{todayPlan.scenario.title}</h3>
              <p className="mt-1.5 text-sm leading-relaxed" style={{ color: "var(--text-muted)" }}>
                {todayPlan.scenario.context} — a short rehearsal before the real thing. Difficulty{" "}
                {todayPlan.scenario.difficulty}/5.
              </p>
            </>
          ) : (
            <p className="mt-3 text-sm leading-relaxed" style={{ color: "var(--text-muted)" }}>
              A quick refresher, then straight to the mission. The real conversation is the training.
            </p>
          )}

          <div className="mt-4 flex flex-wrap gap-2">
            {todayPlan.lesson && !lessonDone && !openLesson ? (
              <Button onClick={() => setOpenLesson(true)}>
                Read the two-minute principle <ArrowRight size={16} aria-hidden="true" />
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
      )}

      {openLesson && todayPlan.lesson && !lessonDone ? (
        <div ref={lessonPanel} role="region" aria-label="Principle" tabIndex={-1} className="mt-4">
          <LessonPanel
            lesson={todayPlan.lesson}
            onDone={async () => {
              await store.recordLessonRead(todayPlan.session.focusSkillId, todayPlan.lesson!.id);
              setOpenLesson(false);
              returnFocusToMission();
            }}
          />
        </div>
      ) : null}

      {/* The stage is a summary of evidence, so it sits below the day, not above it. */}
      <div className="mt-4">
        <IndependenceSummary assessment={independence} variant="compact" />
      </div>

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
          : lifetimeDays > 0
            ? `No practice in the last four weeks — you have practised on ${lifetimeDays} day${lifetimeDays === 1 ? "" : "s"} in total.`
            : "No practice logged yet."}{" "}
        {streak.activeDays > 0
          ? "Rapport will tell you if more practice would help."
          : lifetimeDays > 0
            ? "Pick up where you left off when you are ready."
            : "A short session is a fine start."}
      </p>
    </>
  );
}

/**
 * The soonest situation the user said is coming, if there is one. It sits above
 * today's mission because it outranks it: a presentation tomorrow is more urgent
 * than general practice, and the plan behind it is sized to exactly that.
 */
function UpcomingSituationCard() {
  const store = useStore();
  const now = useNow();
  const situation = store.nextSituation;
  const plan = store.upcomingPlans.find((item) => item.situation.id === situation?.id);
  if (!situation || !plan) return null;

  const days = daysUntil(situation.happensOn, todayIso(new Date(now)));
  // A date can pass before the user records what happened. That is a nudge to
  // close the loop, never a negative countdown.
  const overdue = days < 0;
  const whenLabel =
    days === 0 ? "today" : days === 1 ? "tomorrow" : overdue ? "already passed" : `in ${days} days`;
  const firstPrep = plan.steps.find((step) => step.minutes > 0 && step.id !== "read-the-plan");

  return (
    <Card className="rise">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={overdue || days <= 1 ? "danger" : days <= 4 ? "warn" : "accent"}>
          {overdue ? "How did it go?" : `Coming up ${whenLabel}`}
        </Badge>
      </div>
      <p className="mt-3 text-[15px] leading-relaxed font-medium">{situation.description}</p>
      {overdue ? (
        <p className="mt-2 text-sm leading-relaxed" style={{ color: "var(--text-muted)" }}>
          This was {Math.abs(days)} {Math.abs(days) === 1 ? "day" : "days"} ago. Recording what happened —
          including that it did not come up — is what turns the preparation into evidence.
        </p>
      ) : firstPrep ? (
        <p className="mt-2 text-sm leading-relaxed" style={{ color: "var(--text-muted)" }}>
          <span className="font-medium" style={{ color: "var(--text)" }}>
            First step: {firstPrep.title.toLowerCase()}
          </span>{" "}
          — {firstPrep.rationale}
        </p>
      ) : null}
      <div className="mt-3 flex gap-2">
        <Link href="/prepare">
          <Button>{overdue ? "Record what happened" : "See the plan"}</Button>
        </Link>
      </div>
    </Card>
  );
}

/**
 * Where are you today? One optional, day-scoped declaration that narrows the
 * recommender's context relevance to a single room. Absent an answer nothing
 * changes — every context the user selected still counts — so this is a
 * refinement the user opts into, never a required setup step.
 *
 * It sits directly above today's focus because that is the decision it informs:
 * "you are in a work day, so today's practice favours what work needs."
 */
function TodayContextPicker() {
  const store = useStore();
  const [open, setOpen] = useState(false);
  const current = store.todayContext;
  const label = current ? CONTEXT_LABEL[current] : null;

  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-medium">
            {label ? `Today is mostly ${label.toLowerCase()}` : "Where are you today?"}
          </p>
          <p className="mt-1 text-xs leading-relaxed" style={{ color: "var(--text-faint)" }}>
            {label
              ? "Today's practice favours what that setting needs. Change it or clear it any time."
              : "Optional. Tell Rapport where your conversations will happen and today's practice will favour it."}
          </p>
        </div>
        <Button size="sm" variant="ghost" onClick={() => setOpen((value) => !value)}>
          {open ? "Close" : label ? "Change" : "Set it"}
        </Button>
      </div>

      {open ? (
        <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="Where you are today">
          {TRAINING_CONTEXTS.map((context) => (
            <Button
              key={context}
              size="sm"
              variant={current === context ? "primary" : "secondary"}
              aria-pressed={current === context}
              onClick={() => {
                void store.setTodayContext(current === context ? null : context);
                setOpen(false);
              }}
            >
              {CONTEXT_LABEL[context]}
            </Button>
          ))}
          {current ? (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                void store.setTodayContext(null);
                setOpen(false);
              }}
            >
              Clear
            </Button>
          ) : null}
        </div>
      ) : null}
    </Card>
  );
}

/**
 * A delayed mission check-in, surfaced on the day it becomes due and never
 * again after it is answered. "It has not come up yet" is a complete answer:
 * silence is recorded as silence, never upgraded into a failure.
 */
function FollowUpCard({ checkIn }: { checkIn: MissionCheckin }) {
  const store = useStore();
  const [answered, setAnswered] = useState(false);
  const isRetention = checkIn.kind === "retention";

  if (answered) return null;

  return (
    <Card className="rise">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone="accent">{isRetention ? "Retention check-in" : "Follow-up"}</Badge>
        <Badge>Based on your own report</Badge>
      </div>
      <p className="mt-3 text-[15px] leading-relaxed font-medium">{checkIn.question}</p>
      <div className="mt-3 flex flex-col gap-2">
        {MISSION_FOLLOW_UP_ANSWERS.map((value) => (
          <Button
            key={value}
            variant="secondary"
            className="justify-start text-left"
            onClick={async () => {
              if (isRetention) await store.answerMissionRetention(checkIn.mission.id, value);
              else await store.answerMissionFollowUp(checkIn.mission.id, value);
              setAnswered(true);
            }}
          >
            {MISSION_FOLLOW_UP_LABELS[value]}
          </Button>
        ))}
      </div>
      <p className="mt-3 text-xs leading-relaxed" style={{ color: "var(--text-faint)" }}>
        {isRetention
          ? "Whether it held after a gap is the difference between a trick and a skill. Either answer is useful."
          : "Not having had the chance is a real answer, not a failure. It will not lower anything."}
      </p>
    </Card>
  );
}
