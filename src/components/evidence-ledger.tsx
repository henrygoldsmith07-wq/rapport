"use client";

import { behaviourLabel } from "@/domain/behaviours";
import { evidenceSourceLabel } from "@/domain/evidence";
import type { BehaviourEvidenceProfile, EvidenceSource } from "@/domain/evidence";
import { getSkill } from "@/domain/skills";
import { Badge, Card, EmptyState } from "@/components/ui";

const SOURCES: EvidenceSource[] = ["simulator", "self-reported-mission", "human-rated", "validated-transfer"];

/**
 * The ledger's confidence grade in the user's terms. "Insufficient evidence" is
 * deliberately not softened: it is the honest answer when nothing measurable
 * has happened yet, and dressing it up would be the one thing this whole screen
 * exists to avoid.
 */
function confidenceWord(level: BehaviourEvidenceProfile["confidenceLevel"]): string {
  switch (level) {
    case "high":
      return "Well supported";
    case "moderate":
      return "Some support";
    case "low":
      return "Thin evidence";
    default:
      return "Not enough yet";
  }
}

function confidenceTone(level: BehaviourEvidenceProfile["confidenceLevel"]): "accent" | "neutral" | "warn" {
  if (level === "high") return "accent";
  if (level === "moderate") return "neutral";
  return "warn";
}

export function EvidenceLedger({ profiles, title = "Evidence by behaviour", compact = false }: { profiles: BehaviourEvidenceProfile[]; title?: string; compact?: boolean }) {
  const observed = profiles
    .filter((profile) => profile.amountOfEvidence > 0 || profile.sources["validated-transfer"].count > 0)
    .sort((a, b) => b.amountOfEvidence - a.amountOfEvidence || (a.recentPerformance ?? -1) - (b.recentPerformance ?? -1));

  return (
    <Card>
      <h2 className="text-base font-semibold">{title}</h2>
      <p className="mt-1.5 text-sm leading-relaxed" style={{ color: "var(--text-muted)" }}>
        These channels stay separate: a simulator score, a mission reflection and a human rating answer different
        questions. The confidence shown here is confidence in the sample, not a personality judgement.
      </p>
      {observed.length === 0 ? (
        <div className="mt-4"><EmptyState title="No behaviour evidence yet" body="A measurable practice turn or a real-world mission will appear here without inventing a score beforehand." /></div>
      ) : (
        <div className="mt-4 space-y-3">
          {observed.slice(0, compact ? 6 : undefined).map((profile) => (
            <div key={profile.behaviour} className="rounded-[10px] border p-3" style={{ borderColor: "var(--border)", background: "var(--bg)" }}>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold">{behaviourLabel(profile.behaviour)}</h3>
                  {profile.skillId && getSkill(profile.skillId) ? <p className="mt-0.5 text-xs" style={{ color: "var(--text-faint)" }}>{getSkill(profile.skillId)?.name}</p> : null}
                </div>
                <Badge tone={profile.recentPerformance !== null && profile.recentPerformance < 0.55 ? "warn" : "neutral"}>
                  {profile.recentPerformance === null ? "No recent score" : `Recent ${Math.round(profile.recentPerformance * 100)}%`}
                </Badge>
              </div>
              <div className="mt-3 grid grid-cols-2 gap-3 text-xs sm:grid-cols-4">
                {SOURCES.map((source) => (
                  <div key={source}>
                    <p style={{ color: "var(--text-faint)" }}>{evidenceSourceLabel(source)}</p>
                    <p className="mt-0.5 font-semibold">{profile.sources[source].count || "—"}</p>
                  </div>
                ))}
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs" style={{ color: "var(--text-muted)" }}>
                <span>{profile.scenarioDiversity || "No"} simulator situations</span>
                <span>{profile.assistance ? `${profile.assistance} assistance` : "No simulator assistance record"}</span>
                <span className="flex items-center gap-1.5">
                  <Badge tone={confidenceTone(profile.confidenceLevel)}>{confidenceWord(profile.confidenceLevel)}</Badge>
                  <span>{Math.round(profile.confidence * 100)}% sample confidence</span>
                </span>
                {profile.retention !== null ? <span>{Math.round(profile.retention * 100)}% estimated retention</span> : null}
              </div>
              {/* The reasons are why the grade exists: a number alone invites the
                  reader to treat "62%" as a fact rather than as a statement
                  about how much has been measured. */}
              {profile.confidenceReasons.length > 0 ? (
                <details className="mt-2">
                  <summary className="cursor-pointer text-xs" style={{ color: "var(--text-faint)" }}>
                    Why this confidence
                  </summary>
                  <ul className="mt-1.5 space-y-1">
                    {profile.confidenceReasons.map((reason) => (
                      <li key={reason} className="text-xs leading-relaxed" style={{ color: "var(--text-muted)" }}>
                        {reason}
                      </li>
                    ))}
                  </ul>
                </details>
              ) : null}
            </div>
          ))}
        </div>
      )}
      <p className="mt-4 text-[11px] leading-relaxed" style={{ color: "var(--text-faint)" }}>
        A validated-transfer count appears only when a real-world item has an adjudicated or agreement-supported human
        rating. A self-report alone remains a self-report.
      </p>
    </Card>
  );
}

