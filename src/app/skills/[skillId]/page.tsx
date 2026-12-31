"use client";

import Link from "next/link";
import { use, useState } from "react";
import { dependentsOf, getSkill, prerequisitesOf } from "@/domain/skills";
import { confidenceGap, describeState, stateIsConfident } from "@/domain/mastery";
import { scheduleFor } from "@/domain/scheduling";
import { lessonFor } from "@/domain/lessons";
import { scenariosForSkill } from "@/domain/scenarios";
import { challengesForSkill } from "@/domain/challenges";
import { activeChallengeAttempt } from "@/domain/training";
import { skillContextRow } from "@/domain/skill-context";
import { Badge, Button, Card, Evidence, Hedged, Meter, PageHeader, Skeleton } from "@/components/ui";
import { LessonPanel } from "@/components/lesson-panel";
import { useStore } from "@/state/store";
import { Meta } from "@/components/meta";

// ---------------------------------------------------------------------------
// One skill.
//
// Shows what the app currently believes, how sure it is, and the graph around
// it — and lets the user overwrite the estimate. That last part matters: a
// system that tells someone they are "developing" at expressing opinions, with
// no way to argue back, is making a claim about them that it cannot support.
// ---------------------------------------------------------------------------

export default function SkillPage({ params }: { params: Promise<{ skillId: string }> }) {
  const { skillId } = use(params);
  const store = useStore();
  const [showLesson, setShowLesson] = useState(false);
  const [correcting, setCorrecting] = useState(false);
  const activeMission = activeChallengeAttempt(store.attempts);

  const id = decodeURIComponent(skillId);
  const skill = getSkill(id);
  const state = store.states.find((item) => item.skillId === id);

  if (!skill) {
    return (
      <>
        <PageHeader title="Unknown skill" />
        <Link href="/skills" className="text-sm underline">Back to skills</Link>
      </>
    );
  }

  if (!store.ready) {
    return (
      <div className="space-y-3" role="status" aria-live="polite" aria-busy="true" aria-label="Loading skill">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-40 w-full" />
        <Skeleton className="h-24 w-full" />
      </div>
    );
  }

  const schedule = state ? scheduleFor(state, new Date().toISOString()) : null;
  const gap = state ? confidenceGap(state) : 0;
  const scenarios = scenariosForSkill(id);
  const challenges = challengesForSkill(id);
  const prerequisites = prerequisitesOf(id);
  const unlocks = dependentsOf(id);

  return (
    <>
      <Link href="/skills" className="text-sm underline" style={{ color: "var(--text-muted)" }}>
        All skills
      </Link>
      <PageHeader title={skill.name} subtitle={skill.summary} />

      <Card>
        <Meta
          className="text-xs"
          style={{ color: "var(--text-muted)" }}
          items={[
            state ? describeState(state) : "not started",
            `Base difficulty ${skill.baseDifficulty}/5`,
            state && state.attemptCount > 0 ? `${state.attemptCount} sessions` : null,
          ]}
        />

        {state ? (
          <div className="mt-4 space-y-4">
            <div>
              <p className="text-xs font-medium" style={{ color: "var(--accent)" }}>
                What you do so far
              </p>
              <p className="mt-1 flex items-baseline gap-2">
                <span className="font-display text-[56px] leading-[0.9] font-semibold tabular-nums">
                  {Math.round(state.mastery * 100)}%
                </span>
                {stateIsConfident(state) ? null : (
                  <span className="text-xs" style={{ color: "var(--text-faint)" }}>
                    wide estimate, little evidence yet
                  </span>
                )}
              </p>
            </div>
            <Meter
              value={state.mastery}
              uncertainty={state.masteryUncertainty}
              label="What you do"
            />
            <Meter
              value={state.confidence}
              uncertainty={state.confidenceUncertainty}
              label="How it feels"
              sublabel={Math.abs(gap) > 0.15 ? (gap < 0 ? "lags the behaviour" : "ahead of the behaviour") : undefined}
            />
            {schedule && state.attemptCount > 0 ? (
              <p className="text-xs" style={{ color: "var(--text-faint)" }}>
                Estimated retention {Math.round(schedule.retention * 100)}%
                {schedule.due ? " — worth revisiting" : ` — next useful around ${schedule.dueOn}`}.
              </p>
            ) : null}
          </div>
        ) : null}

        {state && Math.abs(gap) > 0.15 ? (
          <Hedged>
            {gap < 0
              ? "You are doing this better than it feels. Real attempts are what tend to close that gap, not more rehearsal."
              : "This feels more settled than the evidence shows so far — worth trying a harder version to check."}
          </Hedged>
        ) : null}

        {/* Where this actually works. A single number cannot say "I can do this
            with friends and have never once done it with my manager", which is
            the distinction the whole product rests on. */}
        <SkillContextRowView
          skillId={id}
          situations={store.upcoming}
          mattersIn={store.preference.contexts}
        />

        <div className="mt-4 flex flex-wrap gap-2">
          <Button size="sm" onClick={() => setShowLesson((value) => !value)}>
            {showLesson ? "Hide" : "Read"} the principle
          </Button>
          {scenarios[0] ? (
            <Link href={`/practise/${encodeURIComponent(scenarios[0].id)}`}>
              <Button size="sm" variant="secondary">Practise it</Button>
            </Link>
          ) : null}
          <Button size="sm" variant="secondary" onClick={() => store.setFocus(id)}>
            Make this today&apos;s focus
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setCorrecting((value) => !value)}>
            This estimate is wrong
          </Button>
        </div>
      </Card>

      {correcting ? (
        <Card className="mt-4">
          <h3 className="text-base font-semibold">Correct the estimate</h3>
          <p className="mt-1.5 text-sm" style={{ color: "var(--text-muted)" }}>
            Your assessment takes priority for the next couple of weeks. Practice evidence will refine it from there.
          </p>
          <div className="mt-4 space-y-4">
            <CorrectionRow
              label="How well do you actually do this?"
              onPick={(value) => void store.correctSkill(id, { mastery: value })}
            />
            <CorrectionRow
              label="How comfortable does it feel?"
              onPick={(value) => void store.correctSkill(id, { confidence: value })}
            />
          </div>
          <div className="mt-4">
            <Button size="sm" variant="secondary" onClick={() => setCorrecting(false)}>Done</Button>
          </div>
        </Card>
      ) : null}

      {showLesson ? (
        <div className="mt-4">
          <LessonPanel lesson={lessonFor(id)} onDone={() => setShowLesson(false)} />
        </div>
      ) : null}

      <Card className="mt-4">
        <h3 className="text-base font-semibold">What this looks like</h3>
        <Evidence items={skill.behaviours} />
      </Card>

      {prerequisites.length > 0 ? (
        <Card className="mt-4">
          <h3 className="text-base font-semibold">Builds on</h3>
          <ul className="mt-2 space-y-2">
            {prerequisites.map((dep) => {
              const required = getSkill(dep.requires);
              const requiredState = store.states.find((item) => item.skillId === dep.requires);
              const met = (requiredState?.mastery ?? 0) >= dep.minMastery;
              return (
                <li key={dep.requires} className="text-sm">
                  <Link href={`/skills/${encodeURIComponent(dep.requires)}`} className="font-medium underline">
                    {required?.name ?? dep.requires}
                  </Link>
                  {met ? null : <Badge tone="warn">worth strengthening first</Badge>}
                  <p className="mt-0.5 text-xs leading-snug" style={{ color: "var(--text-muted)" }}>{dep.rationale}</p>
                </li>
              );
            })}
          </ul>
        </Card>
      ) : null}

      {unlocks.length > 0 ? (
        <Card className="mt-4">
          <h3 className="text-base font-semibold">Makes these easier</h3>
          <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
            {unlocks.map((dep) => (
              <li key={dep.skill}>
                <Link href={`/skills/${encodeURIComponent(dep.skill)}`} className="text-sm underline">
                  {getSkill(dep.skill)?.name ?? dep.skill}
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}

      {challenges.length > 0 ? (
        <Card className="mt-4">
          <h3 className="text-base font-semibold">Real-world challenges</h3>
          <ul className="mt-2 space-y-2">
            {challenges.map((challenge) => (
              <li key={challenge.id} className="text-sm">
                <span className="font-medium">{challenge.objective}</span>
                <span className="ml-2 text-xs" style={{ color: "var(--text-faint)" }}>level {challenge.difficulty}</span>
              </li>
            ))}
          </ul>
          <div className="mt-3">
            {activeMission ? (
              <Link href="/">
                <Button size="sm" variant="secondary">Continue active mission</Button>
              </Link>
            ) : (
              <Button size="sm" variant="secondary" onClick={() => void store.assignChallenge(id)}>
                Take one today
              </Button>
            )}
          </div>
          {activeMission ? (
            <p className="mt-2 text-xs" style={{ color: "var(--text-muted)" }}>
              One mission is already active: {activeMission.challenge.objective}
            </p>
          ) : null}
        </Card>
      ) : null}
    </>
  );
}

function CorrectionRow({ label, onPick }: { label: string; onPick: (value: number) => void }) {  const options = [
    { label: "Developing", value: 0.25 },
    { label: "Functional", value: 0.5 },
    { label: "Strong", value: 0.72 },
    { label: "Advanced", value: 0.9 },
  ];
  return (
    <fieldset>
      <legend className="text-sm font-medium">{label}</legend>
      <div className="mt-2 flex flex-wrap gap-2">
        {options.map((option) => (
          <Button key={option.label} size="sm" variant="secondary" onClick={() => onPick(option.value)}>
            {option.label}
          </Button>
        ))}
      </div>
    </fieldset>
  );
}

/**
 * Where this skill has actually been shown to work.
 *
 * Renders nothing when there is nothing to say, and says so plainly when there
 * are rooms the user named but never tried — that gap IS the useful output, and
 * it is the thing a single mastery number cannot express.
 *
 * The source is narrow on purpose: only prepared situations carry a definite
 * room. Challenge contexts are a permission list and would credit every room at
 * once, so the copy is explicit that this fills from situations the user
 * described in advance.
 */
function SkillContextRowView({
  skillId,
  situations,
  mattersIn,
}: {
  skillId: string;
  situations: Parameters<typeof skillContextRow>[1];
  mattersIn: Parameters<typeof skillContextRow>[2];
}) {
  const row = skillContextRow(skillId, situations, mattersIn);
  const tested = row?.contexts.filter((item) => item.opportunities > 0) ?? [];

  if (!row || tested.length === 0) {
    return (
      <div className="mt-4 border-t pt-4" style={{ borderColor: "var(--border)" }}>
        <h3 className="text-sm font-semibold">Where this works</h3>
        <p className="mt-1.5 text-sm leading-relaxed" style={{ color: "var(--text-muted)" }}>
          {row && row.untestedWhereItMatters.length > 0
            ? `Not tried outside Rapport yet. You said ${row.untestedWhereItMatters.join(" and ")} matter to you — a situation described before it happens is what fills this in.`
            : "Not tried outside Rapport yet. One real situation, described before it happens, is what starts this."}
        </p>
      </div>
    );
  }

  return (
    <div className="mt-4 border-t pt-4" style={{ borderColor: "var(--border)" }}>
      <div className="flex flex-wrap items-baseline gap-2">
        <h3 className="text-sm font-semibold">Where this works</h3>
        <span className="text-xs" style={{ color: "var(--text-faint)" }}>Based on your own report</span>
      </div>
      <ul className="mt-2.5 space-y-2">
        {tested.map((item) => (
          <li key={item.context} className="text-sm">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <span className="font-medium">{item.label}</span>
              <span className="text-xs" style={{ color: "var(--text-faint)" }}>
                {item.statusLabel}
              </span>
            </div>
            <p className="mt-0.5 text-xs leading-relaxed" style={{ color: "var(--text-muted)" }}>
              {item.detail}
            </p>
          </li>
        ))}
      </ul>
      {row.untestedWhereItMatters.length > 0 ? (
        <p className="mt-3 text-xs leading-relaxed" style={{ color: "var(--text-faint)" }}>
          Never tried in {row.untestedWhereItMatters.join(" or ")} — which you said matters. That gap is
          the next useful test, not a gap in your ability.
        </p>
      ) : null}
    </div>
  );
}
