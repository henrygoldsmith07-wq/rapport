"use client";

import Link from "next/link";
import { useState } from "react";
import { ArrowRight } from "lucide-react";
import { useStore } from "@/state/store";
import { getSkill } from "@/domain/skills";
import { estimatedMinutes, homeSummary } from "@/domain/session";
import { consistency } from "@/domain/progress";
import { streakMessage } from "@/domain/gamification";
import { stateFor } from "@/domain/mastery";
import { Badge, Button, Card, PageHeader, Skeleton } from "@/components/ui";
import { LessonPanel } from "@/components/lesson-panel";
import { SocialGpsPanel } from "@/components/social-gps-panel";

// ---------------------------------------------------------------------------
// Today.
//
// The screen answers three questions in order, and nothing else appears above
// them: what am I practising, why, and what do I do next. Everything else on
// this page is below the fold by design.
// ---------------------------------------------------------------------------

export default function TodayPage() {
  const store = useStore();
  const { todayPlan, ready, states } = store;
  const [openLesson, setOpenLesson] = useState(false);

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
  const streak = consistency(store.events, new Date().toISOString(), 28, store.user?.timezoneOffsetMinutes ?? 0);

  return (
    <>
      <PageHeader
        title="Today"
        subtitle={`${estimatedMinutes(todayPlan.session)} min practice · ${todayPlan.challenge ? "1 real-world mission" : "no mission today"}${streak.currentStreak > 0 ? ` · ${streak.currentStreak}-day streak` : ""}`}
      />

      {/* Stage 1 — LEARN */}
      <Card className="rise">
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone="accent">1 · Learn</Badge>
          {todayPlan.trainingStage ? <Badge>{todayPlan.trainingStage.label}</Badge> : null}
          {state && state.attemptCount > 0 ? <Badge>{stateFor(state.mastery)}</Badge> : <Badge>New</Badge>}
        </div>
        <h2 className="mt-3 text-xl font-semibold tracking-tight">{summary.practising}</h2>
        <p className="mt-2 text-sm leading-relaxed" style={{ color: "var(--text-muted)" }}>
          {summary.why}
        </p>
        {skill ? (
          <p className="mt-3 text-sm leading-relaxed">{skill.summary}</p>
        ) : null}

        <div className="mt-5 flex flex-wrap gap-2">
          {todayPlan.lesson && !openLesson ? (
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

      {openLesson && todayPlan.lesson ? (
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
              <Button variant="secondary">Open</Button>
            </Link>
          </div>
        </Card>
      ) : null}

      <SocialGpsPanel />

      <p className="mt-6 text-center text-xs" style={{ color: "var(--text-faint)" }}>
        {streakMessage(streak.currentStreak, streak.activeDays)}
      </p>
    </>
  );
}

