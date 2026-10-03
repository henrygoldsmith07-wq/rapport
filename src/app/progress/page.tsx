"use client";

import { useMemo, useState } from "react";
import { Check, Info, X } from "lucide-react";
import { confidenceLabel } from "@/domain/analytics";
import { recomputeStates } from "@/domain/events";
import { countActivity, difficultyTrends, skillProgress } from "@/domain/progress";
import { getSkill } from "@/domain/skills";
import { analyse, EXPERIMENT_TEMPLATES, createExperiment, progressOf, MEASURE_LABELS } from "@/domain/experiments";
import { buildEvidenceLedger } from "@/domain/evidence";
import { Badge, Button, Card, EmptyState, Evidence, Hedged, Meter, PageHeader, Skeleton } from "@/components/ui";
import { EvidenceLedger } from "@/components/evidence-ledger";
import { IndependenceSummary, TrainedSetPanel } from "@/components/independence-summary";
import { useStore } from "@/state/store";
import { useNow } from "@/state/clock";

// ---------------------------------------------------------------------------
// Progress.
//
// The question this screen exists to answer is one sentence long:
//
//     Am I handling real situations better, with less help from Rapport?
//
// So the default tab is that question, answered with real-world missions,
// closed transfer loops, how hard things feel, and how far the skills have held
// without the app. App usage is demoted to a single quiet tab at the back,
// because a session count is not progress and presenting it as the headline is
// how this product would quietly turn into a productivity tracker.
//
// There is no overall score anywhere on this page. There never will be.
// ---------------------------------------------------------------------------

const TABS = ["Transfer", "Skills", "Activity", "Insights", "Review", "Experiments"] as const;
type Tab = (typeof TABS)[number];

export default function ProgressPage() {
  const store = useStore();
  const [tab, setTab] = useState<Tab>("Transfer");
  const now = useNow();

  const hourBucket = useMemo(() => now.slice(0, 13), [now]);
  const previousStates = useMemo(() => {
    const weekAgo = new Date(new Date(`${hourBucket}:00:00.000Z`).getTime() - 7 * 86_400_000).toISOString();
    return recomputeStates("local", store.events.filter((event) => event.at < weekAgo), weekAgo);
  }, [store.events, hourBucket]);

  if (!store.ready) {
    return (
      <div className="space-y-3">
        <Skeleton className="h-8 w-40" />
        <Skeleton className="h-32 w-full" />
      </div>
    );
  }

  const progress = skillProgress(store.states, previousStates);
  const trends = difficultyTrends(store.attempts);
  const evidenceLedger = buildEvidenceLedger({
    evaluations: store.evaluations,
    simulations: store.simulations,
    attempts: store.attempts,
    states: store.states,
  });
  return (
    <>
      <PageHeader
        title="Progress"
        subtitle="Whether real conversations are going better with less help from Rapport."
      />

      {/* Toggle group, not ARIA tabs — see the note in evidence/page.tsx. */}
      <div className="mb-5 flex gap-1 overflow-x-auto" role="group" aria-label="Progress sections">
        {TABS.map((item) => (
          <button
            key={item}
            aria-pressed={tab === item}
            onClick={() => setTab(item)}
            className="whitespace-nowrap rounded-full px-3.5 py-1.5 text-sm font-medium transition-colors"
            style={{
              background: tab === item ? "var(--accent-soft)" : "transparent",
              color: tab === item ? "var(--accent)" : "var(--text-muted)",
            }}
          >
            {item}
          </button>
        ))}
      </div>

      {tab === "Transfer" ? <TransferTab /> : null}
      {tab === "Skills" ? (
        <div className="space-y-4">
          {progress.length === 0 ? (
            <EmptyState
              title="Nothing measured yet"
              body="Skill movement appears once you have practised something. One session is enough to start."
            />
          ) : (
            <Card>
              <h2 className="text-base font-semibold">What you do, and how it feels</h2>
              <p className="mt-1 text-sm" style={{ color: "var(--text-muted)" }}>
                Competence and confidence are tracked separately. A skill can be reliable and still feel
                hard; the gap between the two bars is the thing worth noticing.
              </p>
              <ul className="mt-4 space-y-4">
                {progress.slice(0, 8).map((item) => (
                  <li key={item.skillId}>
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="text-sm font-medium">{item.name}</span>
                      <span className="text-xs" style={{ color: "var(--text-faint)" }}>
                        {item.confidentEstimate ? item.state : "estimating"}
                        {item.masteryDelta !== 0
                          ? ` · ${item.masteryDelta > 0 ? "+" : ""}${(item.masteryDelta * 100).toFixed(0)}pp`
                          : ""}
                      </span>
                    </div>
                    <div className="mt-1.5 space-y-1.5">
                      <Meter value={item.mastery} uncertainty={0} label="What you do" />
                      <Meter value={item.confidence} uncertainty={0} label="How it feels" />
                    </div>
                  </li>
                ))}
              </ul>
            </Card>
          )}

          {trends.some((trend) => trend.statement) ? (
            <Card>
              <h2 className="text-base font-semibold">How hard it feels over time</h2>
              <p className="mt-1 text-sm" style={{ color: "var(--text-muted)" }}>
                From your own 1–5 ratings after each real attempt — reported by you, not inferred.
              </p>
              <Evidence items={trends.filter((trend) => trend.statement).map((trend) => trend.statement as string)} />
            </Card>
          ) : null}
        </div>
      ) : null}

      {tab === "Activity" ? <ActivityTab /> : null}

      {tab === "Insights" ? (
        <div className="space-y-3">
          {store.insights.length === 0 ? (
            <EmptyState
              title="No patterns yet"
              body="Insights appear once there is enough data to compare. Nothing is generated from two or three sessions — that would be noise with a confident sentence attached."
            />
          ) : (
            store.insights.map((insight) => (
              <Card key={insight.id}>
                <div className="flex items-start justify-between gap-3">
                  <Badge tone={insight.kind === "observation" ? "accent" : "neutral"}>
                    {confidenceLabel(insight)}
                  </Badge>
                  <button
                    onClick={() => void store.dismissInsight(insight.id)}
                    aria-label="Dismiss insight"
                    style={{ color: "var(--text-faint)" }}
                  >
                    <X size={16} aria-hidden="true" />
                  </button>
                </div>
                <p className="mt-3 text-[15px] leading-relaxed font-medium">{insight.observation}</p>
                <Evidence items={insight.evidence} />
                <Hedged>{insight.possibleExplanation}</Hedged>
                <p className="mt-3 text-sm">
                  <span className="font-medium">Suggested: </span>
                  {insight.recommendedAction}
                </p>
              </Card>
            ))
          )}
        </div>
      ) : null}

      {tab === "Review" ? <ReviewTab /> : null}
      {tab === "Experiments" ? <Experiments /> : null}

      {tab !== "Transfer" ? (
        <div className="mt-8 border-t pt-4" style={{ borderColor: "var(--border)" }}>
          <EvidenceLedger profiles={evidenceLedger} />
        </div>
      ) : null}
    </>
  );
}

/**
 * The headline tab: real situations, measured without the app.
 */
function TransferTab() {
  const store = useStore();
  const { independence, transfer } = store;
  const counts = countActivity(store.events);

  return (
    <div className="space-y-4">
      <IndependenceSummary assessment={independence} />

      <Card as="section">
        <h2 className="text-base font-semibold">Real-world transfer</h2>
        <p className="mt-1 text-sm" style={{ color: "var(--text-muted)" }}>
          A transfer loop needs all three: a practice conversation, a real mission, and a later practice
          conversation on a <em>different</em> scenario — so the change is not memory of the first one.
        </p>

        <dl className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-4">
          {/* The denominator comes first: how many were tried, before any of the
              stricter counts beside it. Without it the two numbers below look like
              a rate with no visible population. */}
          <Stat label="Real-world attempts" value={counts.challengesAttempted} />
          <Stat label="Missions landed" value={transfer.landings} hint="done, and not rated hard" />
          <Stat label="Loops closed" value={transfer.closedLoops} hint="practise → mission → new practise" />
          <Stat label="Checked by a person" value={transfer.validatedLoops} hint="human raters: none" />
        </dl>

        <p className="mt-4 text-sm leading-relaxed" style={{ color: "var(--text-muted)" }}>
          {transfer.note}
        </p>

        {/* The honesty note is part of the measurement, not a footnote to it. */}
        <p
          className="mt-4 flex items-start gap-2 rounded-[10px] px-3 py-2.5 text-xs leading-relaxed"
          style={{ background: "var(--surface-sunken)", color: "var(--text-faint)" }}
        >
          <Info size={14} aria-hidden="true" className="mt-0.5 shrink-0" />
          <span>
            Rapport&rsquo;s own scoring has never been checked against a person&rsquo;s judgement of a real
            conversation. The numbers above are the app measuring itself.
          </span>
        </p>
      </Card>

      <Card as="section">
        <h2 className="text-base font-semibold">Needing Rapport less</h2>
        <p className="mt-1 text-sm" style={{ color: "var(--text-muted)" }}>
          The hint level drops as evidence builds. This is the app&rsquo;s own assist setting on your recent
          practice conversations.
        </p>
        {independence.assistance.reliable ? (
          <div className="mt-4">
            <Meter
              value={independence.assistance.unassistedShare}
              label="Recent practice with no hints"
              sublabel={
                independence.assistance.unassistedShare === 1
                  ? "unassisted"
                  : independence.assistance.unassistedShare === 0
                    ? "all assisted so far"
                    : "mixed"
              }
            />
          </div>
        ) : (
          <p className="mt-3 text-sm" style={{ color: "var(--text-faint)" }}>
            Not enough practice conversations yet to say anything about hints.
          </p>
        )}
        {independence.selfSustaining.length > 0 ? (
          <div className="mt-4 border-t pt-4" style={{ borderColor: "var(--border)" }}>
            <h3 className="flex items-center gap-1.5 text-sm font-semibold">
              <Check size={14} aria-hidden="true" style={{ color: "var(--accent)" }} />
              Holding without app practice
            </h3>
            <p className="mt-1 text-sm" style={{ color: "var(--text-muted)" }}>
              These went {independence.selfSustaining.length > 1 ? "weeks" : "a stretch"} without opening
              Rapport and are still solid.
            </p>
            <ul className="mt-2 space-y-1">
              {independence.selfSustaining.map((skillId) => (
                <li key={skillId} className="text-sm">
                  {getSkill(skillId)?.name ?? skillId}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </Card>

      <SituationalPanel />

      <TrainedSetPanel assessment={independence} />
    </div>
  );
}

/**
 * Where each behaviour actually holds.
 *
 * Everything here comes from the user's own check-ins, and the panel says so in
 * the same weight as the numbers. That is the point: this is the only place in
 * the product where the claim "it transferred" comes from the person who was
 * actually in the conversation, and it would be dishonest to present that
 * quietly next to the app's own measurements.
 */
function SituationalPanel() {
  const { situational, situationMap, bridge } = useStore();

  return (
    <Card as="section">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-base font-semibold">Where it holds</h2>
        <Badge tone="neutral">Self-reported</Badge>
      </div>
      <p className="mt-1.5 text-sm leading-relaxed" style={{ color: "var(--text-muted)" }}>
        After a real mission you answer three questions: did the moment come up, did you try it, and did
        the conversation keep going. Nobody else was in the room, so this is your recollection — which is
        as fallible as anyone&rsquo;s, and worth less than an observer&rsquo;s would be.
      </p>

      <dl className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-4">
        <Stat label="Check-ins" value={situational.checkinCount} hint="filed" />
        <Stat label="Opportunities" value={situational.opportunityCount} hint="the moment arose" />
        <Stat label="Held" value={situational.heldCount} hint="tried and continued" />
        <Stat
          label="Held rate"
          value={situational.holdRate === null ? 0 : Math.round(situational.holdRate * 100)}
          hint={situational.holdRate === null ? "not enough yet" : "percent of opportunities"}
        />
      </dl>

      <ul className="mt-5 space-y-3">
        {situationMap.map((item) => (
          <li key={item.situation.id} className="border-t pt-3" style={{ borderColor: "var(--border)" }}>
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <span className="text-sm font-medium">{item.situation.label}</span>
              <span className="text-xs" style={{ color: "var(--text-maint)" }}>
                {item.statusLabel}
              </span>
            </div>
            <p className="mt-1 text-xs leading-relaxed" style={{ color: "var(--text-muted)" }}>
              {item.detail}
            </p>
          </li>
        ))}
      </ul>

      {bridge ? (
        <div className="mt-5 border-t pt-4" style={{ borderColor: "var(--border)" }}>
          <h3 className="text-sm font-semibold">Worth trying next</h3>
          <p className="mt-1.5 text-sm font-medium">{bridge.situation.label}</p>
          <p className="mt-1 text-sm" style={{ color: "var(--text-muted)" }}>{bridge.reason}</p>
          <p className="mt-2 text-xs leading-relaxed" style={{ color: "var(--text-faint)" }}>
            {bridge.situation.mission}
          </p>
        </div>
      ) : null}

      <div className="mt-5 border-t pt-4" style={{ borderColor: "var(--border)" }}>
        <h3 className="text-sm font-semibold">{situational.modeLabel}</h3>
        <p className="mt-1 text-sm" style={{ color: "var(--text-muted)" }}>{situational.modeDetail}</p>
      </div>
    </Card>
  );
}

/**
 * App usage, kept available and kept quiet.
 *
 * Counts are here because they are cheap and occasionally useful, not because
 * they are the point. Nothing on this tab unlocks anything or is congratulated.
 */
function ActivityTab() {
  const store = useStore();
  const counts = countActivity(store.events);
  const offsets = store.user?.timezoneOffsetMinutes ?? 0;

  return (
    <div className="space-y-4">
      <Card as="section">
        <h2 className="text-base font-semibold">App usage</h2>
        <p className="mt-1 text-sm" style={{ color: "var(--text-muted)" }}>
          What you did in Rapport, and nothing more. None of this is a score, and none of it is the
          product working.
        </p>
        <dl className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-3">
          <Stat label="Skills practised" value={counts.skillsPractised} />
          <Stat label="Practice conversations" value={counts.simulations} />
          <Stat label="Real-world attempts" value={counts.challengesAttempted} />
          <Stat label="Missions completed" value={counts.challengesCompleted} />
          <Stat label="Lessons read" value={counts.lessons} />
          <Stat label="Reflections" value={counts.reflections} />
        </dl>
        <p className="mt-4 text-xs" style={{ color: "var(--text-faint)" }}>
          Days on this device are counted in your own calendar{offsets ? "" : " (currently UTC)"}.
        </p>
      </Card>
    </div>
  );
}

function ReviewTab() {
  const store = useStore();
  const latestReview = [...store.reviews].sort((a, b) => b.weekStart.localeCompare(a.weekStart))[0];

  if (!latestReview) {
    return (
      <EmptyState
        title="No weekly review yet"
        body="A review is generated automatically at the start of each week, from that week's training."
      />
    );
  }

  return (
    <Card as="section">
      <Badge tone="accent">Week of {latestReview.weekStart}</Badge>

      {latestReview.strongestEvidence ? (
        <section className="mt-5">
          <h2 className="text-sm font-semibold">Strongest evidence</h2>
          <p className="mt-1.5 text-[15px] leading-relaxed">{latestReview.strongestEvidence.statement}</p>
          <Evidence items={latestReview.strongestEvidence.evidence} />
        </section>
      ) : (
        <p className="mt-4 text-sm leading-relaxed" style={{ color: "var(--text-muted)" }}>
          Not enough happened this week to point at anything specific. That is a fact about the week, not
          about you.
        </p>
      )}

      {latestReview.needsReinforcement.length > 0 ? (
        <section className="mt-5 border-t pt-4" style={{ borderColor: "var(--border)" }}>
          <h3 className="text-sm font-semibold">Worth reinforcing</h3>
          <ul className="mt-2 space-y-1.5">
            {latestReview.needsReinforcement.map((item) => (
              <li key={item.skillId} className="text-sm">
                <span className="font-medium">{getSkill(item.skillId)?.name ?? item.skillId}</span>
                <span className="block text-xs" style={{ color: "var(--text-muted)" }}>{item.reason}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {latestReview.difficultyProgression.length > 0 ? (
        <section className="mt-5 border-t pt-4" style={{ borderColor: "var(--border)" }}>
          <h3 className="text-sm font-semibold">Difficulty progression</h3>
          <Evidence
            items={latestReview.difficultyProgression.map(
              (item) => `${getSkill(item.skillId)?.name ?? item.skillId}: ${item.from}/5 → ${item.to}/5`,
            )}
          />
        </section>
      ) : null}

      <section className="mt-5 border-t pt-4" style={{ borderColor: "var(--border)" }}>
        <h3 className="text-sm font-semibold">Next week</h3>
        <p className="mt-1.5 text-[15px]">
          {getSkill(latestReview.nextFocus.skillId)?.name ?? latestReview.nextFocus.skillId}
        </p>
        <p className="mt-1 text-sm" style={{ color: "var(--text-muted)" }}>{latestReview.nextFocus.reason}</p>
      </section>
    </Card>
  );
}

function Stat({ label, value, hint }: { label: string; value: number; hint?: string }) {
  return (
    <div>
      <dt className="text-xs" style={{ color: "var(--text-muted)" }}>{label}</dt>
      <dd className="mt-0.5 text-2xl font-semibold tabular-nums">{value}</dd>
      {hint ? (
        <p className="text-[11px]" style={{ color: "var(--text-faint)" }}>
          {hint}
        </p>
      ) : null}
    </div>
  );
}

function Experiments() {
  const store = useStore();
  const active = store.experiments.filter((item) => !item.endedAt);

  return (
    <div className="space-y-4">
      <Card as="section">
        <h2 className="text-base font-semibold">Run an experiment</h2>
        <p className="mt-1.5 text-sm" style={{ color: "var(--text-muted)" }}>
          Test one change to how you communicate, and compare the occasions where you applied it with the
          ones where you did not. The comparison is weak evidence by design — it is your own rating of your
          own conversations — and the result says so.
        </p>
        <ul className="mt-4 space-y-2">
          {EXPERIMENT_TEMPLATES.map((template) => (
            <li key={template.question} className="flex items-start justify-between gap-3">
              <span className="text-sm">{template.question}</span>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => void store.startExperiment(createExperiment("local", template, new Date().toISOString()))}
              >
                Start
              </Button>
            </li>
          ))}
        </ul>
      </Card>

      {active.map((experiment) => {
        const observations = store.observations.filter((item) => item.experimentId === experiment.id);
        const result = analyse(experiment, observations);
        const status = progressOf(experiment, observations);
        const measure = MEASURE_LABELS[experiment.measure];
        return (
          <Card key={experiment.id} as="section">
            <Badge tone="accent">Running</Badge>
            <h3 className="mt-3 text-base font-semibold">{experiment.question}</h3>
            <p className="mt-1.5 text-sm" style={{ color: "var(--text-muted)" }}>{experiment.plan}</p>
            <p className="mt-3 text-xs" style={{ color: "var(--text-faint)" }}>
              {status.recorded} occasions recorded · {status.ready ? "enough to compare" : "not comparable yet"}
            </p>

            <div className="mt-4 border-t pt-4" style={{ borderColor: "var(--border)" }}>
              <p className="text-sm font-medium">{measure.question}</p>
              <div className="mt-2 flex flex-wrap gap-2">
                {[1, 2, 3, 4, 5].map((value) => (
                  <Button
                    key={value}
                    size="sm"
                    variant="secondary"
                    aria-label={`Applied the change, rated ${value}`}
                    onClick={() =>
                      void store.recordObservation({
                        id: `obs.${Date.now()}.${value}`,
                        experimentId: experiment.id,
                        applied: true,
                        value,
                        createdAt: new Date().toISOString(),
                      })
                    }
                    className="w-11"
                  >
                    {value}
                  </Button>
                ))}
              </div>
              <p className="mt-2 text-xs" style={{ color: "var(--text-faint)" }}>
                Above: occasions where you applied the change. Below: occasions where you did not.
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                {[1, 2, 3, 4, 5].map((value) => (
                  <Button
                    key={value}
                    size="sm"
                    variant="ghost"
                    aria-label={`Did not apply the change, rated ${value}`}
                    onClick={() =>
                      void store.recordObservation({
                        id: `obs.${Date.now()}.n${value}`,
                        experimentId: experiment.id,
                        applied: false,
                        value,
                        createdAt: new Date().toISOString(),
                      })
                    }
                    className="w-11"
                  >
                    {value}
                  </Button>
                ))}
              </div>
            </div>

            <div className="mt-4 border-t pt-4" style={{ borderColor: "var(--border)" }}>
              <p className="text-sm leading-relaxed">{result.summary}</p>
              <Hedged label="What this cannot tell you">{result.caveat}</Hedged>
              <p className="mt-3 text-sm">
                <span className="font-medium">Next: </span>
                {result.recommendation}
              </p>
              <div className="mt-3">
                <Button size="sm" variant="ghost" onClick={() => void store.endExperiment(experiment.id)}>
                  End experiment
                </Button>
              </div>
            </div>
          </Card>
        );
      })}
    </div>
  );
}
