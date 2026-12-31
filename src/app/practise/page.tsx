"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import {
  browseScenarios,
  buildScenario,
  PRACTICE_REQUEST_EXAMPLES,
  recentCompletedScenarioIds,
  SCENARIOS,
  type ScenarioDifficultyBand,
  type ScenarioInterpretation,
} from "@/domain/scenarios";
import { getSkill } from "@/domain/skills";
import type { SimulationScenario } from "@/domain/types";
import { Button, Card, EmptyState, Field, PageHeader, Skeleton, TextArea, TextInput } from "@/components/ui";
import { TrainingPlan } from "@/components/training-plan";
import { ScenarioEnrichment } from "@/components/scenario-enrichment";
import { useStore } from "@/state/store";
import * as repo from "@/data/repository";
import { Meta } from "@/components/meta";

// ---------------------------------------------------------------------------
// Practise: the scenario library and the builder.
//
// The builder is deterministic — a description maps to skills, a template and
// evaluation criteria before any model is involved. A refused description gets
// a specific explanation and a suggested rewrite rather than a generic error,
// because the most common refusal here is someone phrasing a legitimate goal
// ("get them to agree") in terms the product will not train.
// ---------------------------------------------------------------------------

export default function PractisePage() {
  const store = useStore();
  const [description, setDescription] = useState("");
  const [difficulty, setDifficulty] = useState<1 | 2 | 3 | 4 | 5>(3);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [builtScenario, setBuiltScenario] = useState<SimulationScenario | null>(null);
  const [interpretation, setInterpretation] = useState<ScenarioInterpretation | null>(null);
  const [libraryMode, setLibraryMode] = useState<"recommended" | "all">("recommended");
  const [libraryQuery, setLibraryQuery] = useState("");
  const [difficultyBand, setDifficultyBand] = useState<ScenarioDifficultyBand>("any");
  const [savedScenarios, setSavedScenarios] = useState<SimulationScenario[]>([]);
  const [savedLoadError, setSavedLoadError] = useState(false);

  useEffect(() => {
    let cancelled = false;
    repo
      .all("scenarios")
      .then((items) => {
        if (!cancelled) setSavedScenarios(items);
      })
      .catch(() => {
        if (!cancelled) setSavedLoadError(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const focusSkillId = store.todayPlan?.session.focusSkillId;
  const focusState = store.states.find((item) => item.skillId === focusSkillId);
  const recentScenarioIds = recentCompletedScenarioIds(store.simulations, 6);
  const scenarioLibrary = [
    ...SCENARIOS,
    ...savedScenarios.filter((scenario) => !SCENARIOS.some((builtIn) => builtIn.id === scenario.id)),
  ];
  const visibleScenarios = browseScenarios({
    query: libraryQuery,
    library: scenarioLibrary,
    difficultyBand,
    focusSkillId: libraryMode === "recommended" ? focusSkillId : undefined,
    focusDifficulty: libraryMode === "recommended" ? focusState?.difficultyTolerance : undefined,
    recentScenarioIds: libraryMode === "recommended" ? recentScenarioIds : [],
  });
  const recentSet = new Set(recentScenarioIds);

  const build = async (correction?: { skillId: string }) => {
    setRefusal(null);
    setBuiltScenario(null);
    const result = buildScenario({
      description,
      difficulty,
      now: new Date().toISOString(),
      ...(correction ? { correction } : {}),
    });
    if (!result.ok) {
      setRefusal(result.message);
      return;
    }
    await repo.put("scenarios", result.scenario);
    setSavedScenarios((current) => [
      result.scenario,
      ...current.filter((scenario) => scenario.id !== result.scenario.id),
    ]);
    setBuiltScenario(result.scenario);
    setInterpretation(result.interpretation);
  };

  // Enrichment rewrites the same scenario id, so the saved copy the simulation
  // page loads is the personalised one. The deterministic version it replaced
  // had the template's characters in it, which is the thing being fixed.
  const enrichScenario = async (next: SimulationScenario) => {
    await repo.put("scenarios", next);
    setSavedScenarios((current) => [
      next,
      ...current.filter((scenario) => scenario.id !== next.id),
    ]);
    setBuiltScenario(next);
  };

  const removeSavedScenario = async (scenarioId: string) => {
    await repo.remove("scenarios", scenarioId);
    setSavedScenarios((current) => current.filter((scenario) => scenario.id !== scenarioId));
    setBuiltScenario((current) => (current?.id === scenarioId ? null : current));
  };

  return (
    <>
      <PageHeader title="Practise" />

      <TrainingPlan />

      <Card as="section">
        <h2 className="text-base font-semibold">Describe a situation</h2>
        <div className="mt-3">
          <Field id="description" label="What do you want to practise?" hint="e.g. I need to contribute more during a group project.">
            <TextArea
              id="description"
              rows={3}
              value={description}
              onChange={(event) => {
                setDescription(event.target.value);
                setBuiltScenario(null);
                setRefusal(null);
              }}
            />
          </Field>
        </div>
        <fieldset className="mt-3">
          <legend className="text-sm font-medium">How hard should it be?</legend>
          <div className="mt-2 flex gap-2">
            {([1, 2, 3, 4, 5] as const).map((value) => (
              <Button
                key={value}
                size="sm"
                variant={difficulty === value ? "primary" : "secondary"}
                aria-pressed={difficulty === value}
                onClick={() => setDifficulty(value)}
                className="w-11"
              >
                {value}
              </Button>
            ))}
          </div>
        </fieldset>
        <div className="mt-4 flex flex-wrap gap-2">
          <Button onClick={() => void build()} disabled={description.trim().length < 8}>Build it</Button>
        </div>
        {builtScenario ? (
          <div
            className="mt-4 rounded-[10px] border p-4"
            style={{ borderColor: "var(--accent)", background: "var(--accent-soft)" }}
            role="status"
          >
            <Meta
              className="text-xs"
              style={{ color: "var(--text-muted)" }}
              items={[
                `Difficulty ${builtScenario.difficulty}/5`,
                ...builtScenario.skillIds.slice(0, 2).map((skillId) => getSkill(skillId)?.name ?? skillId),
              ]}
            />
            <h3 className="mt-1.5 font-display text-[22px] leading-[1.2] font-semibold tracking-tight">{builtScenario.title}</h3>
            <p className="mt-1.5 text-sm leading-relaxed" style={{ color: "var(--text-muted)" }}>
              {builtScenario.objective}
            </p>

            {interpretation ? (
              <>
                <p className="mt-3 text-sm leading-relaxed">{interpretation.explanation}</p>
                {/* A correction rebuilds the practice — it is not a rename. */}
                {interpretation.skillOptions.length > 1 ? (
                  <div className="mt-3">
                    <p className="text-xs font-medium" style={{ color: "var(--text-muted)" }}>
                      Not the hard part? Rebuild around a different skill
                    </p>
                    <div className="mt-2 flex flex-wrap gap-2">
                      {interpretation.skillOptions.map((option) => (
                        <Button
                          key={option.skillId}
                          size="sm"
                          variant={builtScenario.skillIds[0] === option.skillId ? "primary" : "secondary"}
                          onClick={() => void build({ skillId: option.skillId })}
                        >
                          {option.name}
                        </Button>
                      ))}
                    </div>
                  </div>
                ) : null}
                <div className="mt-3 border-t pt-3" style={{ borderColor: "var(--border)" }}>
                  <p className="text-xs font-medium" style={{ color: "var(--text-muted)" }}>
                    The real-world version
                  </p>
                  <p className="mt-1.5 text-sm leading-relaxed">{interpretation.realWorldMission}</p>
                </div>
              </>
            ) : null}

            <div className="mt-3 flex flex-wrap gap-2">
              <Link href={`/practise/${encodeURIComponent(builtScenario.id)}`}>
                <Button size="sm">Start this practice</Button>
              </Link>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => void store.assignChallenge(builtScenario.skillIds[0] ?? "")}
              >
                Give me a real-world version
              </Button>
            </div>

            {/* The builder has already decided the skills, the difficulty and
                the criteria. This is the one part it cannot write: the people. */}
            {builtScenario.authoredBy === "user" ? (
              <ScenarioEnrichment scenario={builtScenario} onEnriched={enrichScenario} />
            ) : null}
          </div>
        ) : null}
        {refusal ? (
          <div
            className="mt-4 rounded-[10px] border px-3 py-2.5 text-sm leading-relaxed"
            style={{ background: "var(--warn-soft)", borderColor: "var(--warn)", color: "var(--text)" }}
            role="status"
          >
            {refusal}
            <div className="mt-3 flex flex-wrap gap-2">
              {PRACTICE_REQUEST_EXAMPLES.slice(0, 3).map((example) => (
                <Button
                  key={example}
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    setDescription(example);
                    setRefusal(null);
                  }}
                >
                  {example.replace(/^I (?:need|want|have) to /i, "")}
                </Button>
              ))}
            </div>
          </div>
        ) : null}
      </Card>

      <section className="mt-8" aria-labelledby="scenario-library-heading">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 id="scenario-library-heading" className="text-base font-semibold">Scenario library</h2>
            {store.ready ? (
              <p className="mt-1 text-sm" style={{ color: "var(--text-muted)" }}>
                {libraryMode === "recommended" && focusSkillId
                  ? `Ordered around ${getSkill(focusSkillId)?.name ?? "your current focus"}, your current difficulty and recent practice.`
                  : "Browse built-in and saved scenarios without personalised ordering."}
              </p>
            ) : null}
          </div>
          <div className="flex gap-2" aria-label="Scenario ordering">
            <Button
              size="sm"
              variant={libraryMode === "recommended" ? "primary" : "secondary"}
              aria-pressed={libraryMode === "recommended"}
              onClick={() => setLibraryMode("recommended")}
            >
              Recommended
            </Button>
            <Button
              size="sm"
              variant={libraryMode === "all" ? "primary" : "secondary"}
              aria-pressed={libraryMode === "all"}
              onClick={() => setLibraryMode("all")}
            >
              All
            </Button>
          </div>
        </div>

        {savedLoadError ? (
          <p className="mt-3 text-xs" style={{ color: "var(--warn)" }} role="status">
            Saved scenarios could not be loaded. Built-in practice is still available.
          </p>
        ) : null}

        <Card className="mt-3">
          <div className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
            <Field id="scenario-search" label="Find a situation">
              <TextInput
                id="scenario-search"
                type="search"
                value={libraryQuery}
                placeholder="e.g. disagreement, interview, short answers"
                onChange={(event) => setLibraryQuery(event.target.value)}
              />
            </Field>
            <div>
              <p className="text-sm font-medium">Difficulty</p>
              <div className="mt-1.5 flex flex-wrap gap-2">
                {([
                  ["any", "Any"],
                  ["approachable", "1–2"],
                  ["moderate", "3"],
                  ["challenging", "4–5"],
                ] as const).map(([value, label]) => (
                  <Button
                    key={value}
                    size="sm"
                    variant={difficultyBand === value ? "primary" : "secondary"}
                    aria-pressed={difficultyBand === value}
                    onClick={() => setDifficultyBand(value)}
                  >
                    {label}
                  </Button>
                ))}
              </div>
            </div>
          </div>
        </Card>

        {!store.ready ? (
          <div className="mt-3 space-y-3" role="status" aria-live="polite" aria-busy="true" aria-label="Loading scenarios">
            {[0, 1, 2].map((item) => (
              <Card key={item}>
                <Skeleton className="h-5 w-1/2" />
                <Skeleton className="mt-2 h-4 w-full" />
                <Skeleton className="mt-1.5 h-4 w-2/3" />
              </Card>
            ))}
          </div>
        ) : visibleScenarios.length === 0 ? (
          <div className="mt-3">
            <EmptyState
              title="No scenarios match those filters"
              body="Try a broader search or a different difficulty range."
            />
          </div>
        ) : (
          <ul className="mt-3 space-y-3">
          {visibleScenarios.map((scenario) => {
          const skill = getSkill(scenario.skillIds[0] ?? "");
          const state = store.states.find((item) => item.skillId === scenario.skillIds[0]);
          const focusMatch = focusSkillId ? scenario.skillIds.includes(focusSkillId) : false;
          return (
            <Card as="li" key={scenario.id} className="group relative">
              <h3 className="font-display text-[20px] leading-[1.2] font-semibold tracking-tight">
                <Link
                  href={`/practise/${encodeURIComponent(scenario.id)}`}
                  className="after:absolute after:inset-0 group-hover:underline"
                >
                  {scenario.title}
                </Link>
              </h3>
              <Meta
                className="mt-1 text-xs"
                style={{ color: "var(--text-faint)" }}
                items={[
                  `Difficulty ${scenario.difficulty}/5`,
                  skill ? skill.name : null,
                  scenario.authoredBy === "user" ? "Saved by you" : null,
                  libraryMode === "recommended" && focusMatch ? "Current focus" : null,
                  recentSet.has(scenario.id) ? "Recently practised" : null,
                  state && state.attemptCount > 0 ? `${state.attemptCount} practised` : null,
                ]}
              />
              <p className="mt-1.5 text-sm leading-relaxed" style={{ color: "var(--text-muted)" }}>
                {scenario.context}
              </p>
              <p className="mt-2 text-sm">{scenario.objective}</p>
              {scenario.authoredBy === "user" ? (
                <div className="relative z-10 mt-3">
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => void removeSavedScenario(scenario.id)}
                    aria-label={`Delete saved scenario: ${scenario.title}`}
                  >
                    Delete saved scenario
                  </Button>
                </div>
              ) : null}
            </Card>
          );
          })}
          </ul>
        )}
      </section>
    </>
  );
}
