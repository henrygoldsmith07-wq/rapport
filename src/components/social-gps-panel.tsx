"use client";

import Link from "next/link";
import { ArrowRight, Check, Compass, X } from "lucide-react";
import { useMemo, useState } from "react";
import {
  getSocialGpsSituation,
  nextSocialGpsBridge,
  SOCIAL_GPS_SITUATIONS,
  socialGpsMetrics,
  socialGpsTransferMap,
} from "@/domain/social-gps";
import type { SocialGpsSituationId, SocialGpsTransferStatus } from "@/domain/social-gps";
import { useStore } from "@/state/store";
import { Badge, Button, Card, Evidence, Meter } from "@/components/ui";
import { ReflectionForm } from "@/components/reflection-form";

const DEFAULT_SITUATION_ID: SocialGpsSituationId = "meeting-new";

function percentage(value: number | null): string {
  return value === null ? "—" : `${Math.round(value * 100)}%`;
}

function averageEase(value: number | null): string {
  return value === null ? "—" : `${value.toFixed(1)}/5`;
}

function mapTone(status: SocialGpsTransferStatus): "neutral" | "accent" | "warn" {
  if (status === "holding") return "accent";
  if (status === "bridge-next") return "warn";
  return "neutral";
}

/**
 * The real-world stage of Today. One mission is the unit of the product: a
 * situation, a single behavioural nudge, then a short reflection that teaches
 * Rapport what actually transferred for this person.
 */
export function SocialGpsPanel() {
  const store = useStore();
  const [draft, setDraft] = useState<SocialGpsSituationId | null>(null);
  const [reflectingOn, setReflectingOn] = useState<string | null>(null);
  const [assigning, setAssigning] = useState(false);

  const gpsAttempts = useMemo(
    () => store.attempts.filter((attempt) => attempt.source === "social-gps").sort((a, b) => a.assignedAt.localeCompare(b.assignedAt)),
    [store.attempts],
  );
  const activeAttempt = [...gpsAttempts].reverse().find((attempt) => !attempt.completedAt && !attempt.skippedAt);
  const latestCompleted = [...gpsAttempts].reverse().find((attempt) => attempt.completedAt && !attempt.skippedAt);
  const metrics = useMemo(() => socialGpsMetrics(store.attempts, store.reflections), [store.attempts, store.reflections]);
  const transferMap = useMemo(() => socialGpsTransferMap(store.attempts, store.reflections), [store.attempts, store.reflections]);
  const nextBridge = useMemo(() => nextSocialGpsBridge(store.attempts, store.reflections), [store.attempts, store.reflections]);
  const testedSituationCount = transferMap.filter((item) => item.checkinCount > 0).length;
  const activeSituation = getSocialGpsSituation(activeAttempt?.situationId ?? store.socialGpsSituationId);
  const draftedSituation = getSocialGpsSituation(draft);

  const plan = async (situationId: SocialGpsSituationId) => {
    if (assigning) return;
    setAssigning(true);
    try {
      await store.planSocialGps(situationId);
      setDraft(null);
    } finally {
      setAssigning(false);
    }
  };

  if (!store.ready) return null;

  if (activeAttempt) {
    return (
      <Card className="mt-4 rise">
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone="accent">3 · Social GPS</Badge>
          <Badge>1 mission only</Badge>
          {activeSituation ? <Badge>{activeSituation.label}</Badge> : null}
        </div>
        <div className="mt-3 flex items-start gap-3">
          <div className="mt-0.5 rounded-full p-2" style={{ background: "var(--accent-soft)", color: "var(--accent)" }}>
            <Compass size={18} aria-hidden="true" />
          </div>
          <div>
            <h2 className="text-lg font-semibold tracking-tight">Your one mission</h2>
            <p className="mt-1 text-sm leading-relaxed" style={{ color: "var(--text-muted)" }}>
              {activeSituation?.description ?? "Take one small behaviour into a real conversation."}
            </p>
          </div>
        </div>
        <p className="mt-4 text-[15px] leading-relaxed">{activeAttempt.challenge.objective}</p>
        <Evidence items={activeAttempt.challenge.completionCriteria} />
        <div className="mt-4 flex flex-wrap gap-2">
          {reflectingOn === activeAttempt.id ? null : (
            <Button onClick={() => setReflectingOn(activeAttempt.id)}>
              <Check size={16} aria-hidden="true" /> Log what happened
            </Button>
          )}
          <Button
            variant="ghost"
            onClick={() => {
              void store.skipChallenge(activeAttempt.id, "not today");
              setReflectingOn(null);
            }}
          >
            <X size={15} aria-hidden="true" /> Not today
          </Button>
        </div>
        {reflectingOn === activeAttempt.id ? (
          <div className="mt-4">
            <ReflectionForm
              attemptId={activeAttempt.id}
              mode="social-gps"
              onDone={() => setReflectingOn(null)}
            />
          </div>
        ) : (
          <p className="mt-3 text-[11px] leading-relaxed" style={{ color: "var(--text-faint)" }}>
            Try it in the world, then come back with what you noticed. Rapport is measuring transfer, not the other person’s performance.
          </p>
        )}
      </Card>
    );
  }

  if (draftedSituation) {
    return (
      <Card className="mt-4 rise">
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone="accent">3 · Social GPS</Badge>
          <Badge>One mission</Badge>
        </div>
        <h2 className="mt-3 text-lg font-semibold tracking-tight">{draftedSituation.label}</h2>
        <p className="mt-1.5 text-sm leading-relaxed" style={{ color: "var(--text-muted)" }}>
          {draftedSituation.description}
        </p>
        <div className="mt-4 rounded-[10px] border px-4 py-3" style={{ borderColor: "var(--accent)", background: "var(--accent-soft)" }}>
          <p className="text-[15px] font-medium leading-relaxed">{draftedSituation.mission}</p>
          <Evidence items={draftedSituation.completionCriteria} />
        </div>
        <div className="mt-4 flex flex-wrap gap-2">
          <Button onClick={() => void plan(draftedSituation.id)} disabled={assigning}>
            {assigning ? "Setting…" : "Set this mission"} <ArrowRight size={16} aria-hidden="true" />
          </Button>
          <Button variant="ghost" onClick={() => setDraft(null)}>Choose another</Button>
        </div>
      </Card>
    );
  }

  return (
    <>
      <Card className="mt-4 rise">
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone="accent">3 · Social GPS</Badge>
          <Badge>One mission, then less coaching</Badge>
        </div>
        <h2 className="mt-3 text-xl font-semibold tracking-tight">What’s coming up?</h2>
        <p className="mt-1.5 max-w-xl text-sm leading-relaxed" style={{ color: "var(--text-muted)" }}>
          Pick the next real moment. Rapport will give you exactly one behaviour to try — no script and no pile of advice.
        </p>

        <div className="mt-4 grid gap-2 sm:grid-cols-2" role="group" aria-label="Upcoming situations">
          {SOCIAL_GPS_SITUATIONS.map((situation) => (
            <button
              key={situation.id}
              type="button"
              aria-pressed={false}
              onClick={() => setDraft(situation.id)}
              className="rounded-[10px] border px-3.5 py-3 text-left transition-colors"
              style={{ background: "var(--surface)", borderColor: "var(--border-strong)" }}
            >
              <span className="block text-sm font-semibold">{situation.label}</span>
              <span className="mt-1 block text-xs leading-relaxed" style={{ color: "var(--text-muted)" }}>
                {situation.description}
              </span>
            </button>
          ))}
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-3">
          <Button onClick={() => void plan(DEFAULT_SITUATION_ID)} disabled={assigning}>
            {assigning ? "Setting…" : "Take this one"} <ArrowRight size={16} aria-hidden="true" />
          </Button>
          <span className="text-xs" style={{ color: "var(--text-faint)" }}>
            Not sure? Start with one follow-up question.
          </span>
        </div>
        <p className="mt-3 text-[11px] leading-relaxed" style={{ color: "var(--text-faint)" }}>
          One mission is enough. Skipping or changing context is useful data, never a failure.
        </p>
      </Card>

      {metrics.checkedInCount > 0 ? (
        <Card className="mt-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <Badge>{metrics.modeLabel}</Badge>
              <h3 className="mt-2 text-base font-semibold">What Rapport is learning</h3>
            </div>
            {latestCompleted ? <span className="text-xs" style={{ color: "var(--text-faint)" }}>Last mission logged</span> : null}
          </div>
          <p className="mt-2 text-sm leading-relaxed" style={{ color: "var(--text-muted)" }}>{metrics.modeDetail}</p>
          <div className="mt-4 grid grid-cols-3 gap-3">
            <div>
              <p className="text-xl font-semibold">{metrics.checkedInCount}</p>
              <p className="text-xs" style={{ color: "var(--text-faint)" }}>check-ins</p>
            </div>
            <div>
              <p className="text-xl font-semibold">{percentage(metrics.transferRate)}</p>
              <p className="text-xs" style={{ color: "var(--text-faint)" }}>held + continued</p>
            </div>
            <div>
              <p className="text-xl font-semibold">{averageEase(metrics.averageEase)}</p>
              <p className="text-xs" style={{ color: "var(--text-faint)" }}>ease trend</p>
            </div>
          </div>
          {metrics.transferRate !== null ? (
            <div className="mt-4">
              <Meter value={metrics.transferRate} label="Observed transfer" sublabel="self-reported" />
            </div>
          ) : null}

          <div className="mt-5 border-t pt-4" style={{ borderColor: "var(--border)" }}>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <Compass size={15} aria-hidden="true" style={{ color: "var(--accent)" }} />
                  <h4 className="text-sm font-semibold">Your transfer map</h4>
                </div>
                <p className="mt-1 text-xs leading-relaxed" style={{ color: "var(--text-muted)" }}>
                  Progress is where the behaviour holds — not one score for every situation.
                </p>
              </div>
              <Badge>{testedSituationCount}/{transferMap.length} contexts tested</Badge>
            </div>

            <div className="mt-3 grid gap-2 sm:grid-cols-2" aria-label="Social GPS transfer map">
              {transferMap.map((item) => (
                <article
                  key={item.situation.id}
                  className="rounded-[10px] border px-3 py-2.5"
                  style={{ background: "var(--bg)", borderColor: "var(--border)" }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-sm font-medium">{item.situation.label}</span>
                    <Badge tone={mapTone(item.status)}>{item.statusLabel}</Badge>
                  </div>
                  <p className="mt-1.5 text-xs leading-relaxed" style={{ color: "var(--text-muted)" }}>
                    {item.detail}
                  </p>
                </article>
              ))}
            </div>

            {nextBridge ? (
              <div
                className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-[10px] border px-3.5 py-3"
                style={{ borderColor: "var(--accent)", background: "var(--accent-soft)" }}
              >
                <div className="min-w-0">
                  <p className="text-[11px] font-semibold uppercase tracking-wide" style={{ color: "var(--accent)" }}>
                    Next bridge
                  </p>
                  <p className="mt-1 text-sm font-medium">Try {nextBridge.situation.label}</p>
                  <p className="mt-0.5 text-xs leading-relaxed" style={{ color: "var(--text-muted)" }}>
                    {nextBridge.reason}
                  </p>
                </div>
                <Button size="sm" variant="secondary" onClick={() => void plan(nextBridge.situation.id)} disabled={assigning}>
                  {assigning ? "Setting…" : "Plan bridge"} <ArrowRight size={14} aria-hidden="true" />
                </Button>
              </div>
            ) : (
              <p className="mt-3 text-xs leading-relaxed" style={{ color: "var(--text-faint)" }}>
                Every context has a repeated signal. Rapport can step back now — choose your next mission when you want one.
              </p>
            )}
          </div>

          <Link href="/progress" className="mt-4 inline-flex items-center gap-1 text-sm font-medium underline" style={{ color: "var(--accent)" }}>
            See the evidence <ArrowRight size={14} aria-hidden="true" />
          </Link>
        </Card>
      ) : null}
    </>
  );
}
