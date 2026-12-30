"use client";

import { AlertTriangle, CheckCircle2 } from "lucide-react";
import { Badge, Card, Meter } from "@/components/ui";
import { Meta } from "@/components/meta";
import type { EvidenceSufficiency } from "@/domain/evidence-sufficiency";

// ---------------------------------------------------------------------------
// The standing answer to "can Rapport say its evaluator works?"
//
// This sits above everything else in the Evidence Lab, permanently, because the
// failure it prevents is the quiet one: a coloured agreement figure, a
// reliability number, a behaviour with a green badge — all of which look like
// evidence and none of which mean anything until people have judged real
// conversations independently.
//
// So the banner states the verdict in plain language, names exactly what is
// missing, and states both what the product may currently say and what it is
// forbidden to say. The forbidden line is the one that matters: it is written so
// that the constraint survives the next person who wants to soften the copy.
// ---------------------------------------------------------------------------

const TONE: Record<EvidenceSufficiency["verdict"], "warn" | "neutral" | "accent"> = {
  "no-corpus": "warn",
  unrated: "warn",
  insufficient: "warn",
  sufficient: "accent",
};

const SHORT: Record<EvidenceSufficiency["verdict"], string> = {
  "no-corpus": "No human evidence",
  unrated: "Unratified",
  insufficient: "Not yet sufficient",
  sufficient: "Independently rated",
};

export function SufficiencyBanner({ sufficiency }: { sufficiency: EvidenceSufficiency }) {
  const good = sufficiency.verdict === "sufficient";
  const Icon = good ? CheckCircle2 : AlertTriangle;

  return (
    <Card as="section" className="mb-5">
      <div className="flex items-start justify-between gap-3">
        <h2
          className="font-display text-[30px] leading-[1.05] font-semibold tracking-tight"
          style={{ color: good ? "var(--accent)" : "var(--warn)" }}
        >
          {SHORT[sufficiency.verdict]}
        </h2>
        <Badge tone={TONE[sufficiency.verdict]}>{good ? "Sufficient" : "Not yet"}</Badge>
      </div>

      <Meta
        className="mt-2 text-xs"
        style={{ color: "var(--text-faint)" }}
        items={[
          sufficiency.items + (sufficiency.items === 1 ? " real conversation" : " real conversations"),
          sufficiency.raters + (sufficiency.raters === 1 ? " independent rater" : " independent raters"),
          sufficiency.behavioursWithEvidence + " of " + sufficiency.perBehaviour.length + " behaviours adequately rated",
        ]}
      />

      <p className="mt-3 flex items-start gap-2 text-[15px] font-medium leading-relaxed">
        <Icon
          size={17}
          aria-hidden="true"
          className="mt-0.5 shrink-0"
          style={{ color: good ? "var(--accent)" : "var(--warn)" }}
        />
        <span>{sufficiency.headline}</span>
      </p>

      {/* What is missing, itemised. A vague disclaimer cannot be acted on; a
          list of shortfalls can. */}
      {sufficiency.gaps.length > 0 ? (
        <div className="mt-4">
          <div className="flex items-baseline justify-between gap-3">
            <h3 className="text-sm font-semibold">What is missing</h3>
            <span className="text-xs" style={{ color: "var(--text-faint)" }}>
              {Math.round(sufficiency.progress * 100)}% of the way there
            </span>
          </div>
          <div className="mt-2">
            <Meter value={sufficiency.progress} label="Corpus sufficiency" />
          </div>
          <ul className="mt-3 space-y-1.5">
            {sufficiency.gaps.slice(0, 8).map((gap) => (
              <li key={gap.label} className="flex flex-wrap items-baseline justify-between gap-x-3 text-sm">
                <span className="font-medium">{gap.label}</span>
                <span className="tabular-nums" style={{ color: "var(--text-muted)" }}>
                  {gap.have} / {gap.need}
                </span>
                <span className="w-full text-xs" style={{ color: "var(--text-faint)" }}>
                  {gap.detail}
                </span>
              </li>
            ))}
          </ul>
          {sufficiency.gaps.length > 8 ? (
            <p className="mt-2 text-xs" style={{ color: "var(--text-faint)" }}>
              and {sufficiency.gaps.length - 8} further behaviours below their floor.
            </p>
          ) : null}
        </div>
      ) : null}

      {/* The two lines that keep the product honest. Rendered as a pair so the
          permission and the prohibition are read together. */}
      <dl
        className="mt-5 grid gap-4 border-t pt-4 sm:grid-cols-2"
        style={{ borderColor: "var(--border)" }}
      >
        <div>
          <dt className="text-xs font-semibold" style={{ color: "var(--text-muted)" }}>
            Rapport may say
          </dt>
          <dd className="mt-1 text-sm leading-relaxed">{sufficiency.permitted}</dd>
        </div>
        <div>
          <dt className="text-xs font-semibold" style={{ color: "var(--text-muted)" }}>
            Rapport may not say
          </dt>
          <dd className="mt-1 text-sm leading-relaxed">{sufficiency.forbidden}</dd>
        </div>
      </dl>
    </Card>
  );
}
