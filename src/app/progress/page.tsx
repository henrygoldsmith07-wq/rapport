"use client";

import { useMemo, useState } from "react";
import { Check, Info, X } from "lucide-react";
import { confidenceLabel } from "@/domain/analytics";
import { recomputeStates } from "@/domain/events";
import { countActivity, difficultyTrends, easierTrends, harderTrends, skillProgress } from "@/domain/progress";
import type { DifficultyTrend } from "@/domain/progress";
import { getSkill } from "@/domain/skills";
import { analyse, EXPERIMENT_TEMPLATES, createExperiment, progressOf, MEASURE_LABELS } from "@/domain/experiments";
import { buildEvidenceLedger } from "@/domain/evidence";
import { DURABILITY_GAP_DAYS } from "@/domain/independence";
import { overFormulaicTrend } from "@/domain/transfer";
import { Button, Card, EmptyState, Evidence, Hedged, Meter, PageHeader, Skeleton } from "@/components/ui";
import { EvidenceLedger } from "@/components/evidence-ledger";
import { InsightExplanation } from "@/components/insight-explanation";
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
// So the default view is that question, answered in six plain blocks: what you
// are working on, what has been tried in real life, whether it is getting
// easier, whether the app is helping less, what is holding without the app, and
// the single most useful thing to try next.
//
// The machinery — evidence ledgers, loop methodology, the judged-skill list —
// is all still here, behind "Why does Rapport think this?". Nothing is deleted;
// nobody has to read it.
//
// There is no overall score anywhere on this page. There never will be.
// ---------------------------------------------------------------------------

const TABS = ["Real situations", "Skills", "Activity", "Insights", "Review", "Experiments"] as const;
type Tab = (typeof TABS)[number];

export default function ProgressPage() {
  const store = useStore();
  const [tab, setTab] = useState<Tab>("Real situations");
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
      <div className="mb-5 flex gap-0.5 overflow-x-auto" role="group" aria-label="Progress sections">
        {TABS.map((item) => (
          <button
            key={item}
            aria-pressed={tab === item}
            onClick={() => setTab(item)}
            className="whitespace-nowrap rounded-full px-3 py-1.5 text-sm font-medium transition-colors"
            style={{
              background: tab === item ? "var(--accent-soft)" : "transparent",
              color: tab === item ? "var(--accent)" : "var(--text-muted)",
            }}
          >
            {item}
          </button>
        ))}
      </div>

      {tab === "Real situations" ? <RealSituationsTab /> : null}
      {tab === "Skills" ? (
        <div className="space-y-4">
          {progress.length === 0 ? (
            <EmptyState
              title="Nothing measured yet"
              body="Skill movement appears once you have practised something. One session is enough to start."
            />
          ) : (
            <Card>
              <h2 className="font-display text-[20px] leading-tight font-semibold tracking-tight">What you do, and how it feels</h2>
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
              <h2 className="font-display text-[20px] leading-tight font-semibold tracking-tight">How hard it feels over time</h2>
              <p className="mt-1 text-sm" style={{ color: "var(--text-muted)" }}>
                From your own 1–5 ratings after each real attempt — reported by you, not inferred.
              </p>
              <Evidence items={trends.filter((trend) => trend.statement).map((trend) => trend.statement as string)} />
            </Card>
          ) : null}

          {/* Rising formulaicity is the failure mode this product is most
              exposed to: rehearsing a small set of coached phrases until they
              come out fluently is not the same as learning to judge what to
              say. The index is a transcript heuristic, so it is shown as one. */}
          <FormulaicityCard />
        </div>
      ) : null}

      {tab === "Activity" ? <ActivityTab /> : null}

      {tab === "Insights" ? (
        <div className="space-y-3">
          {store.insights.length === 0 ? (
            <EmptyState
              title="No patterns yet"
              body="There isn't enough evidence to identify a pattern yet. Two more real attempts in different situations would be more useful than extra simulations."
            />
          ) : (
            store.insights.map((insight) => (
              <Card key={insight.id}>
                <div className="flex items-start justify-between gap-3">
                  <p className="text-xs" style={{ color: "var(--text-faint)" }}>
                    {confidenceLabel(insight)}
                  </p>
                  <button
                    onClick={() => void store.dismissInsight(insight.id)}
                    aria-label="Dismiss insight"
                    style={{ color: "var(--text-faint)" }}
                  >
                    <X size={16} aria-hidden="true" />
                  </button>
                </div>
                <p className="mt-2 text-[15px] leading-relaxed font-medium">{insight.observation}</p>
                <Evidence items={insight.evidence} />
                <Hedged>{insight.possibleExplanation}</Hedged>
                <p className="mt-3 text-sm">
                  <span className="font-medium">Suggested: </span>
                  {insight.recommendedAction}
                </p>
                <InsightExplanation insight={insight} />
              </Card>
            ))
          )}
        </div>
      ) : null}

      {tab === "Review" ? <ReviewTab /> : null}
      {tab === "Experiments" ? <Experiments /> : null}

      {tab !== "Real situations" ? (
        <div className="mt-8 border-t pt-4" style={{ borderColor: "var(--border)" }}>
          <EvidenceLedger profiles={evidenceLedger} />
        </div>
      ) : null}
    </>
  );
}

/**
 * The headline tab: real situations, measured without the app.
 *
 * Six blocks, in the order the question needs them. Everything technical sits
 * behind "Why does Rapport think this?" at the bottom.
 */
function RealSituationsTab() {
  const store = useStore();
  const { independence, transfer, todayPlan } = store;
  const counts = countActivity(store.events);
  const focusSkillId = todayPlan?.session.focusSkillId;
  const focusSkill = focusSkillId ? getSkill(focusSkillId) : undefined;
  const trends = difficultyTrends(store.attempts);
  const evidenceLedger = buildEvidenceLedger({
    evaluations: store.evaluations,
    simulations: store.simulations,
    attempts: store.attempts,
    states: store.states,
  });

  return (
    <div className="space-y-4">
      <IndependenceSummary assessment={independence} />

      {/* 1 · Current focus */}
      <Card as="section">
        <h2 className="font-display text-[20px] leading-tight font-semibold tracking-tight">What you are working on</h2>
        <p className="mt-1.5 text-[15px] font-medium">{focusSkill?.name ?? "Nothing in particular yet"}</p>
        <p className="mt-1 text-sm leading-relaxed" style={{ color: "var(--text-muted)" }}>
          {todayPlan?.session.focusReason ?? "Set a goal or pick a skill and the day builds itself around it."}
        </p>
      </Card>

      {/* 2 · Real-world evidence */}
      <Card as="section">
        <div className="flex flex-wrap items-baseline gap-2">
          <h2 className="font-display text-[20px] leading-tight font-semibold tracking-tight">Tried in real life</h2>
          <span className="text-xs" style={{ color: "var(--text-faint)" }}>Based on your own report</span>
        </div>
        <p className="mt-1 text-sm" style={{ color: "var(--text-muted)" }}>
          Attempts, where it has landed, and how many different parts of your life it has been tried in.
        </p>

        <dl className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-4">
          <Stat label="Real-world attempts" value={counts.challengesAttempted} hint="you reported attempting them" />
          <Stat label="Missions landed" value={transfer.landings} hint="done, and not rated hard" />
          <Stat label="Used unprompted" value={countUnprompted(independence)} hint="confirmed at a later check-in" />
          <Stat label="Checked by a person" value={transfer.validatedLoops} hint="human raters: none" />
        </dl>

        <p className="mt-4 text-sm leading-relaxed" style={{ color: "var(--text-muted)" }}>
          {transfer.note}
        </p>

        {/* A week where the situation never came up is silence, not failure — and
            it is shown, because a gap the user can see is one they can judge. */}
        {store.missionEvidence.noOpportunity > 0 ? (
          <p className="mt-2 text-sm leading-relaxed" style={{ color: "var(--text-muted)" }}>
            {store.missionEvidence.noOpportunity} check-in
            {store.missionEvidence.noOpportunity === 1 ? "" : "s"} reported the situation never arose.
            That is recorded as silence, not as a failed attempt, and it does not lower any estimate.
          </p>
        ) : null}

        <BehaviourRows />

        {/* The honesty note is part of the measurement, not a footnote to it. */}
        <p
          className="mt-4 flex items-start gap-2 rounded-[10px] px-3 py-2.5 text-xs leading-relaxed"
          style={{ background: "var(--surface-sunken)", color: "var(--text-faint)" }}
        >
          <Info size={14} aria-hidden="true" className="mt-0.5 shrink-0" />
          <span>
            Every number on this card is your own recollection or Rapport&rsquo;s own scoring. No person has
            checked this result. That is weaker evidence than an observer&rsquo;s would be, and it is labelled
            accordingly throughout.
          </span>
        </p>
      </Card>

      {/* 3 · Getting easier? */}
      <GettingEasierCard trends={trends} />

      {/* A trend that went the other way is still worth showing — but under its
          own heading, so that "Getting easier?" only ever answers its question. */}
      <GettingHarderCard trends={trends} />

      {/* 4 · Less support */}
      <Card as="section">
        <h2 className="font-display text-[20px] leading-tight font-semibold tracking-tight">Less help from Rapport</h2>
        <p className="mt-1 text-sm" style={{ color: "var(--text-muted)" }}>
          Hints and rehearsal reduce themselves as the evidence builds. This is the app&rsquo;s own assist
          setting on your recent practice conversations.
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
            Not enough practice conversations yet to say anything about hints. Rapport isn&rsquo;t sure yet.
          </p>
        )}
        {todayPlan?.fading && todayPlan.fading.headline ? (
          <p className="mt-4 text-sm leading-relaxed">
            <span className="font-medium">{todayPlan.fading.headline}</span>{" "}
            <span style={{ color: "var(--text-muted)" }}>{todayPlan.fading.detail}</span>
          </p>
        ) : null}
      </Card>

      {/* 5 · Holding without Rapport */}
      <Card as="section">
        <h2 className="flex items-center gap-1.5 font-display text-[20px] leading-tight font-semibold tracking-tight">
          {independence.selfSustaining.length > 0 ? (
            <Check size={15} aria-hidden="true" style={{ color: "var(--accent)" }} />
          ) : null}
          Holding without Rapport
        </h2>
        {independence.selfSustaining.length > 0 ? (
          <>
            <p className="mt-1 text-sm" style={{ color: "var(--text-muted)" }}>
              Still holding after {Math.round(DURABILITY_GAP_DAYS / 7)} weeks without practising them here.
            </p>
            <ul className="mt-2 space-y-1">
              {independence.selfSustaining.map((skillId) => (
                <li key={skillId} className="text-sm">
                  {getSkill(skillId)?.name ?? skillId}
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p className="mt-2 text-sm" style={{ color: "var(--text-faint)" }}>
            Nothing has survived a long gap yet. A behaviour needs weeks without practice before it can show this.
          </p>
        )}
      </Card>

      {/* 6 · Next test */}
      <NextTestCard />

      {/* The machinery, available and out of the way. */}
      <details className="rounded-[12px] border px-4 py-3" style={{ borderColor: "var(--border)" }}>
        <summary className="cursor-pointer text-sm font-medium">Why does Rapport think this?</summary>
        <p className="mt-2 text-xs leading-relaxed" style={{ color: "var(--text-faint)" }}>
          The stages above are summaries of stored evidence, not scores. These are the exact quantities behind
          them. Rapport&rsquo;s own scoring has never been checked against a person&rsquo;s judgement of a real
          conversation — the numbers here are the app measuring itself.
        </p>
        <div className="mt-3">
          <EvidenceLedger profiles={evidenceLedger} />
        </div>
        <div className="mt-4 border-t pt-4" style={{ borderColor: "var(--border)" }}>
          <TrainedSetPanel assessment={independence} />
        </div>
      </details>
    </div>
  );
}

function countUnprompted(independence: { evidence: { label: string; value: string }[] }): number {
  const line = independence.evidence.find((item) => item.label === "Used without prompting");
  const parsed = line ? Number.parseInt(line.value, 10) : 0;
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * "Getting easier?"
 *
 * The card answers one question, so it can only show the trends that answer it.
 * A trend that got harder is a true and useful thing to say — but not under
 * this heading, so it gets its own card instead.
 *
 * The copy describes what the trend actually is: attempts grouped by skill, so
 * one skill counts across several situations, and four attempts of that skill
 * before there is anything to say.
 */
export function GettingEasierCard({ trends }: { trends: DifficultyTrend[] }) {
  const reported = trends.filter((trend) => trend.statement);
  const easier = easierTrends(reported);
  const harder = harderTrends(reported);
  return (
    <Card as="section">
      <h2 className="font-display text-[20px] leading-tight font-semibold tracking-tight">Getting easier?</h2>
      <p className="mt-1 text-sm" style={{ color: "var(--text-muted)" }}>
        Whether the skills you are working on are feeling less effortful — from your own 1–5 ratings after
        each real attempt, not inferred.
      </p>
      <p className="mt-1 text-xs" style={{ color: "var(--text-faint)" }}>
        Attempts are grouped by skill, so the same skill counts across different situations.
      </p>
      {easier.length > 0 ? (
        <Evidence items={easier.map((trend) => trend.statement as string)} />
      ) : harder.length > 0 ? (
        <p className="mt-3 text-sm" style={{ color: "var(--text-faint)" }}>
          Nothing has got easier yet — your recent attempts have felt harder. That is shown below.
        </p>
      ) : trends.length > 0 ? (
        <p className="mt-3 text-sm" style={{ color: "var(--text-faint)" }}>
          Your difficulty has not moved far enough to say anything about it yet.
        </p>
      ) : (
        <p className="mt-3 text-sm" style={{ color: "var(--text-faint)" }}>
          Not enough real attempts yet to see a trend. Four attempts of the same skill will start one — they
          do not have to be the same situation.
        </p>
      )}
    </Card>
  );
}

/**
 * The other direction.
 *
 * A trend that got harder is worth knowing, and hiding it would be its own
 * kind of dishonesty — so it is shown, under a heading that says what it is.
 */
export function GettingHarderCard({ trends }: { trends: DifficultyTrend[] }) {
  const harder = harderTrends(trends.filter((trend) => trend.statement));
  if (harder.length === 0) return null;
  return (
    <Card as="section">
      <h2 className="font-display text-[20px] leading-tight font-semibold tracking-tight">Getting harder?</h2>
      <p className="mt-1 text-sm" style={{ color: "var(--text-muted)" }}>
        Where your recent attempts felt harder than the earlier ones — from your own 1–5 ratings, and only
        from attempts that actually happened.
      </p>
      <Evidence items={harder.map((trend) => trend.statement as string)} />
    </Card>
  );
}

/**
 * Whether the user's own replies are drifting toward a template.
 *
 * This is the last unwired guard in `transfer.ts`, and arguably the one closest
 * to the product's own thesis: rehearsing coached phrases until they come out
 * fluently produces a high score here while changing nothing outside the app.
 * The index is a transcript heuristic — opener repetition, stock-marker density
 * and reply-length uniformity — and the copy says so, because a number derived
 * from that must never read as a judgement of the person.
 *
 * Rendered only when there is a pattern to report, so it stays out of the way
 * for the majority of histories.
 */
function FormulaicityCard() {
  const { simulations } = useStore();
  const trend = overFormulaicTrend(simulations);

  if (trend.direction === "unknown") return null;
  if (!trend.flagged && trend.direction === "stable") return null;

  return (
    <Card as="section">
      <div className="flex flex-wrap items-baseline gap-2">
        <h2 className="font-display text-[20px] leading-tight font-semibold tracking-tight">Replies are getting more templated</h2>
        <span className="text-xs" style={{ color: trend.flagged ? "var(--warn)" : "var(--text-faint)" }}>
          Transcript heuristic
        </span>
      </div>
      <p className="mt-1.5 text-sm leading-relaxed" style={{ color: "var(--text-muted)" }}>
        {trend.note}
      </p>
      <p className="mt-2 text-xs leading-relaxed" style={{ color: "var(--text-faint)" }}>
        Measured from your own words across practice conversations — how often replies open the same way,
        how often they reach for a stock phrase, and how similar they are in length. It describes the
        transcripts, not you, and a rising number is a prompt to vary the examples rather than a score.
      </p>
    </Card>
  );
}

/**
 * The behaviour × context map: where each behaviour actually holds.
 *
 * Everything here is the user's own report, and every row says so. This is the
 * only place in the product where the claim "it transferred" comes from the
 * person who was actually in the conversation.
 */
function BehaviourRows() {
  const { behaviourMap } = useStore();

  const rows = behaviourMap.filter((row) =>
    row.contexts.some((context) => context.status !== "not-tested"),
  );
  const untestedRows = behaviourMap.filter((row) =>
    row.contexts.every((context) => context.status === "not-tested"),
  );

  return (
    <div className="mt-5 border-t pt-4" style={{ borderColor: "var(--border)" }}>
      <h3 className="text-sm font-semibold">Where it holds</h3>
      {rows.length === 0 ? (
        <p className="mt-2 text-sm leading-relaxed" style={{ color: "var(--text-muted)" }}>
          You haven&rsquo;t tried a skill outside Rapport yet. Try one small real-world mission — the map fills
          from what you report back, and it is the difference between &ldquo;worked once&rdquo; and &ldquo;works
          in my life&rdquo;.
        </p>
      ) : (
        <ul className="mt-3 space-y-3">
          {rows.map((row) => (
            <li key={row.behaviour}>
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="text-sm font-medium capitalize">{row.label}</span>
                <span className="text-xs" style={{ color: "var(--text-faint)" }}>{row.summary}</span>
              </div>
              <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-xs">
                {row.contexts.map((context) => (
                  <span
                    key={context.situationId}
                    style={{ color: context.status === "holding" ? "var(--text)" : "var(--text-muted)" }}
                    title={`${context.detail} — ${context.provenanceLabel}`}
                  >
                    {context.label}: {context.statusLabel.toLowerCase()}
                  </span>
                ))}
              </div>
            </li>
          ))}
        </ul>
      )}
      {untestedRows.length > 0 ? (
        <p className="mt-3 text-xs leading-relaxed" style={{ color: "var(--text-faint)" }}>
          {untestedRows.length} behaviour{untestedRows.length === 1 ? "" : "s"} not tried outside Rapport yet —
          that is what the next missions are for.
        </p>
      ) : null}
    </div>
  );
}

/** The single most useful situation to try next. */
function NextTestCard() {
  const store = useStore();
  const { bridge, missionCheckIns, todayPlan } = store;
  const plan = todayPlan?.missionPlan ?? null;

  return (
    <Card as="section">
      <h2 className="font-display text-[20px] leading-tight font-semibold tracking-tight">The next useful test</h2>
      {bridge ? (
        <>
          <p className="mt-2 text-sm font-medium">{bridge.situation.label}</p>
          <p className="mt-1 text-sm" style={{ color: "var(--text-muted)" }}>{bridge.reason}</p>
          <p className="mt-2 text-xs leading-relaxed" style={{ color: "var(--text-faint)" }}>
            {bridge.situation.mission}
          </p>
        </>
      ) : plan ? (
        <>
          <p className="mt-2 text-sm font-medium">{plan.situation.label}</p>
          <p className="mt-1 text-sm" style={{ color: "var(--text-muted)" }}>{plan.reason}</p>
        </>
      ) : (
        <p className="mt-2 text-sm" style={{ color: "var(--text-muted)" }}>
          One small real-world mission is the next useful thing — it is what turns practice into evidence.
        </p>
      )}
      {missionCheckIns.length > 0 ? (
        <p className="mt-3 text-sm">
          <span className="font-medium">{missionCheckIns.length} follow-up{missionCheckIns.length === 1 ? "" : "s"} waiting on Today.</span>{" "}
          <span style={{ color: "var(--text-muted)" }}>They are how one good attempt turns into evidence that it stuck.</span>
        </p>
      ) : null}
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
        <h2 className="font-display text-[20px] leading-tight font-semibold tracking-tight">App usage</h2>
        <p className="mt-1 text-sm" style={{ color: "var(--text-muted)" }}>
          What you did in Rapport, and nothing more. None of this is a score, and none of it is the
          product working.
        </p>
        <dl className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-3">
          <Stat label="Skills practised" value={counts.skillsPractised} />
          <Stat label="Practice conversations" value={counts.simulations} />
          <Stat label="Challenges logged" value={counts.challengesLogged} hint="every check-in, done or not" />
          <Stat label="Challenges completed" value={counts.challengesCompleted} hint="you said you did it" />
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
      <h2 className="font-display text-[20px] leading-tight font-semibold tracking-tight">Week of {latestReview.weekStart}</h2>

      {latestReview.strongestEvidence ? (
        <section className="mt-5">
          <h2 className="font-display text-[18px] leading-tight font-semibold tracking-tight">Strongest evidence</h2>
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
        <h2 className="font-display text-[20px] leading-tight font-semibold tracking-tight">Run an experiment</h2>
        <p className="mt-1.5 text-sm" style={{ color: "var(--text-muted)" }}>
          Test one change to how you communicate, and compare the occasions where you applied it with the
          ones where you did not. The comparison is weak evidence by design — it is your own rating of your
          own conversations — and the result says so.
        </p>
        <ul className="mt-4 space-y-2">
          {EXPERIMENT_TEMPLATES.map((template) => (
            <li key={template.question}>
              <button
                type="button"
                className="flex w-full items-start justify-between gap-3 rounded-[10px] border px-3 py-2.5 text-left transition-colors hover:bg-[var(--surface-sunken)]"
                style={{ borderColor: "var(--border)", background: "var(--bg)" }}
                onClick={() => void store.startExperiment(createExperiment("local", template, new Date().toISOString()))}
              >
                <span className="text-sm">{template.question}</span>
                <span className="shrink-0 text-xs" style={{ color: "var(--text-muted)" }}>Start</span>
              </button>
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
            <p className="text-xs" style={{ color: "var(--text-faint)" }}>Running</p>
            <h3 className="mt-1 text-base font-semibold">{experiment.question}</h3>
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
