"use client";

import Link from "next/link";
import { ArrowRight, Check, Circle } from "lucide-react";
import type { IndependenceAssessment, IndependenceStage } from "@/domain/independence";
import { getSkill } from "@/domain/skills";
import { Card, EmptyState } from "@/components/ui";
import { Meta } from "./meta";

// ---------------------------------------------------------------------------
// The independence surface.
//
// One component, used by Progress and by Today, so the stage is never described
// two different ways in two different screens. It answers, in order:
//
//   1. Where am I?            the stage, in plain words
//   2. Why that stage?        the quantities that produced it
//   3. What moves me on?      the next stage's requirements, ticked or not
//   4. How often?             the recommended cadence, or when to check back
//   5. What is holding?       skills that survived a gap without the app
//
// Deliberately absent: an overall score, a streak, and any sentence that
// sounds more certain than the evidence behind it. When the evidence is thin
// the component says so rather than dressing it up.
// ---------------------------------------------------------------------------

// Every stage is defined by user-observable behaviour, and every transition is
// backed by stored evidence that matches these words exactly — a stage never
// promises more than the evidence behind it.
const STAGE_BLURB: Record<IndependenceStage, string> = {
  1: "Learning — needs instruction and some help.",
  2: "Practising — can do it reliably in rehearsal.",
  3: "Applying — has used it successfully in real situations.",
  4: "Maintaining — uses it naturally with little or no prompting.",
  5: "Independent — it holds across time and contexts without regular Rapport use.",
};

export function IndependenceSummary({
  assessment,
  /** Today shows a compact version; Progress shows the full thing. */
  variant = "full",
}: {
  assessment: IndependenceAssessment;
  variant?: "compact" | "full";
}) {
  const { stage, label, summary, evidence, next, sessionsPerWeek, nextCheckInDays } = assessment;

  return (
    <Card as="section">
      <div className="flex flex-wrap items-center gap-2 text-xs" style={{ color: "var(--text-muted)" }}>
        <span className="font-medium">
          Stage {stage} of 5{" "}
          <span style={{ color: "var(--text-faint)" }}>{label}</span>
        </span>
        {assessment.selfSustaining.length > 0 ? (
          <span className="inline-flex items-center gap-1">
            <Check size={12} aria-hidden="true" />
            {assessment.selfSustaining.length} holding without practice
          </span>
        ) : null}
      </div>

      <p className="mt-3 text-[15px] leading-relaxed font-medium">{summary}</p>
      <p className="mt-1 text-sm" style={{ color: "var(--text-muted)" }}>
        {STAGE_BLURB[stage]}
      </p>

      {/* The cadence is the single most actionable thing on this surface. The
          number is a per-stage constant, not a dose measured from this user's
          history, so the wording must not present it as the thing that
          produced the stage. */}
      <p className="mt-3 text-sm">
        {sessionsPerWeek !== null ? (
          <>
            <span className="font-medium">About {sessionsPerWeek} sessions a week</span>{" "}
            <span style={{ color: "var(--text-muted)" }}>
              is the pace that suits this stage. Your own history may need less or more.
            </span>
          </>
        ) : nextCheckInDays !== null ? (
          <>
            <span className="font-medium">No training schedule.</span>{" "}
            <span style={{ color: "var(--text-muted)" }}>
              Check back in {nextCheckInDays} days, or when something in your life changes.
            </span>
          </>
        ) : null}
      </p>

      {/* Why this stage — counts, not narrative. */}
      <section className="mt-5 border-t pt-4" style={{ borderColor: "var(--border)" }}>
        <h3 className="text-sm font-semibold">What this is based on</h3>
        <dl className="mt-2 grid gap-x-6 gap-y-2 sm:grid-cols-2">
          {evidence.map((line) => (
            <div key={line.label} className="flex items-baseline justify-between gap-3 text-sm">
              <dt style={{ color: "var(--text-muted)" }}>{line.label}</dt>
              <dd className="text-right font-medium tabular-nums">{line.value}</dd>
            </div>
          ))}
        </dl>
      </section>

      {variant === "compact" ? null : next.length > 0 ? (
        <section className="mt-5 border-t pt-4" style={{ borderColor: "var(--border)" }}>
          <h3 className="text-sm font-semibold">What moves you on</h3>
          <ul className="mt-2 space-y-3">
            {next.map((requirement) => (
              <li key={requirement.label} className="flex gap-2.5">
                {requirement.met ? (
                  <Check
                    size={16}
                    aria-hidden="true"
                    className="mt-0.5 shrink-0"
                    style={{ color: "var(--accent)" }}
                  />
                ) : (
                  <Circle
                    size={16}
                    aria-hidden="true"
                    className="mt-0.5 shrink-0"
                    style={{ color: "var(--text-faint)" }}
                  />
                )}
                <div className="min-w-0">
                  <p className="text-sm font-medium">{requirement.label}</p>
                  <p className="text-sm leading-relaxed" style={{ color: "var(--text-muted)" }}>
                    {requirement.statement}
                  </p>
                  {requirement.met && requirement.evidence ? (
                    <p className="text-xs" style={{ color: "var(--text-faint)" }}>
                      {requirement.evidence}
                    </p>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        </section>
      ) : (
        <section className="mt-5 border-t pt-4" style={{ borderColor: "var(--border)" }}>
          <p className="text-sm leading-relaxed" style={{ color: "var(--text-muted)" }}>
            There is no stage above this one. The useful thing now is to use these skills in real
            conversations and notice whether they hold.
          </p>
        </section>
      )}
    </Card>
  );
}

/**
 * Which skills are being judged, and why.
 *
 * This exists because the honest answer to "why is my stage not higher?" is
 * usually "that skill you tried once is not on the list", and a user who cannot
 * see the list cannot check that. Anything not on it is listed as explored so
 * the exclusion is visible rather than silent.
 */
export function TrainedSetPanel({ assessment }: { assessment: IndependenceAssessment }) {
  const trained = assessment.trainedSkills;
  const incidental = assessment.incidentalSkills;
  const incidentalNames = incidental
    .map((skillId) => getSkill(skillId)?.name)
    .filter((name): name is string => Boolean(name));

  if (trained.length === 0 && incidental.length === 0) {
    return (
      <Card as="section">
        <EmptyState
          title="No skills in play yet"
          body="Rapport judges independence over the skills you are actually training. Once you set a goal or practise something, the list appears here with the reason for each entry."
        />
      </Card>
    );
  }

  return (
    <Card as="section">
      <h2 className="text-base font-semibold">What is being judged</h2>
      <p className="mt-1 text-sm" style={{ color: "var(--text-muted)" }}>
        Independence is measured over these skills only. Trying something for thirty seconds does not
        put it on this list, and cannot hold your stage down.
      </p>

      <ul className="mt-4 space-y-2.5">
        {trained.map((entry) => {
          const skill = getSkill(entry.skillId);
          return (
            <li key={entry.skillId} className="flex flex-wrap items-baseline justify-between gap-2">
              <span className="text-sm font-medium">{skill?.name ?? entry.skillId}</span>
              <Meta
                className="justify-end text-xs"
                style={{ color: "var(--text-faint)" }}
                items={[
                  ...entry.reasons,
                  assessment.readySkills.includes(entry.skillId) ? "holding" : null,
                  assessment.selfSustaining.includes(entry.skillId) ? "held without practice" : null,
                ]}
              />
            </li>
          );
        })}
      </ul>

      {incidental.length > 0 ? (
        <details className="mt-4 border-t pt-4" style={{ borderColor: "var(--border)" }}>
          <summary className="cursor-pointer text-sm" style={{ color: "var(--text-muted)" }}>
            {incidental.length} skill{incidental.length === 1 ? "" : "s"} explored but not counted
          </summary>
          <p className="mt-2 text-xs" style={{ color: "var(--text-faint)" }}>
            You have touched these but never practised them. They are yours to try; they are not
            part of the judgement.
          </p>
          <p className="mt-2 text-sm leading-relaxed" style={{ color: "var(--text-muted)" }}>
            {incidentalNames.join(", ") || incidental.join(", ")}
          </p>
        </details>
      ) : null}

      {trained.some((entry) => entry.skillId) ? (
        <p className="mt-4 text-sm">
          <Link
            href="/progress"
            className="inline-flex items-center gap-1 underline"
            style={{ color: "var(--accent)" }}
          >
            See the evidence behind each one <ArrowRight size={14} aria-hidden="true" />
          </Link>
        </p>
      ) : null}
    </Card>
  );
}
