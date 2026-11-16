"use client";

import { useState } from "react";
import type { SimulationScenario, SimulatedCharacter } from "@/domain/types";
import { Button } from "./ui";

// ---------------------------------------------------------------------------
// Personalising a built scenario.
//
// When the user describes their own situation, the deterministic builder gets
// the important things right without any model: which skills are involved, the
// difficulty, the objective and the evaluation criteria. What it cannot do is
// invent the people. It reuses the characters from the template it matched, so
// describing "a hard conversation with my sister" could hand back a scenario
// whose counterpart is still called Jo from the Bristol office, talking about
// cycling.
//
// This fills that gap and only that gap. The model is handed the description,
// the objective, the difficulty and the *styles* the builder already chose, and
// it may return names, roles, background facts and interests. It cannot touch
// the skills, the objective, the criteria or the styles — the boundary check in
// src/ai/tasks.ts and the response schema both enforce that, and this component
// re-applies the styles and the openness/reciprocity numbers itself so a model
// reply cannot quietly make the practice easier or harder.
//
// The authored scenario is never destroyed. The deterministic version is what
// was saved and what the page shows; enrichment is an explicit second step, and
// when there is no model configured the deterministic characters stay.
// ---------------------------------------------------------------------------

/** The fields the model may change, merged onto the authored characters. */
export function applyEnrichment(
  scenario: SimulationScenario,
  enriched: { title: string; context: string; characters: { name: string; role: string; background: string[]; interests: string[] }[] },
): SimulationScenario {
  // Style, openness and reciprocity come from the authored scenario, never from
  // the reply: they are what makes the practice a particular difficulty, and a
  // model that could set them could set the practice to easy.
  const source = scenario.characters;
  // Map over the authored characters, not the reply. A short reply must not
  // drop one: a two-person scene stays two-person, with the missing character's
  // authored fields preserved. An over-long reply cannot add one either.
  const characters: SimulatedCharacter[] =
    source.length > 0
      ? source.map((template, index) => {
          const item = enriched.characters[index];
          if (!item) return { ...template };
          return {
            ...template,
            name: item.name,
            role: item.role,
            background: item.background,
            interests: item.interests.length > 0 ? item.interests : template.interests,
          };
        })
      : enriched.characters.map((item, index) => ({
          id: `ch.enriched.${index}`,
          name: item.name,
          style: "friendly" as const,
          role: item.role,
          background: item.background,
          interests: item.interests,
          openness: 0.5,
          reciprocity: 0.5,
        }));

  return {
    ...scenario,
    title: enriched.title,
    context: enriched.context,
    characters: characters.length > 0 ? characters : scenario.characters,
    // `authoredBy` stays as it was. It answers "whose scenario is this in the
    // library", not "who typed the last sentence" — the user described it, and
    // it has to keep its badge and its delete button.
  };
}

export function ScenarioEnrichment({
  scenario,
  onEnriched,
}: {
  scenario: SimulationScenario;
  onEnriched: (next: SimulationScenario) => void | Promise<void>;
}) {
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  const enrich = async () => {
    if (busy || done) return;
    setBusy(true);
    setNote(null);
    try {
      const response = await fetch("/api/ai", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          request: {
            task: "enrich-scenario",
            description: scenario.context.slice(0, 600),
            objective: scenario.objective.slice(0, 300),
            difficulty: scenario.difficulty,
            styles: [...new Set(scenario.characters.map((item) => item.style))].slice(0, 3),
          },
        }),
      });
      const payload = (await response.json()) as {
        data?: { title: string; context: string; characters: { name: string; role: string; background: string[]; interests: string[] }[] };
        source?: "ai" | "fallback";
        note?: string;
        refused?: boolean;
        message?: string;
      };

      if (payload.refused) {
        setNote(payload.message ?? "That one can't be personalised here.");
      } else if (payload.data && payload.source === "ai") {
        await onEnriched(applyEnrichment(scenario, payload.data));
        setDone(true);
      } else if (payload.data) {
        // No model answered, so the reply is the deterministic fallback, which
        // carries no personalisation at all. Keep the authored characters.
        setNote(payload.note ?? "No model is configured, so the characters stay as they are.");
      } else {
        setNote("The request did not come back with anything to apply.");
      }
    } catch {
      setNote("Offline — the scenario keeps its own characters.");
    }
    setBusy(false);
  };

  if (done) {
    return (
      <p className="mt-3 text-xs" style={{ color: "var(--text-muted)" }}>
        Personalised with your description. The skills, difficulty and criteria are unchanged.
      </p>
    );
  }

  return (
    <div className="mt-3">
      <Button size="sm" variant="secondary" onClick={() => void enrich()} disabled={busy}>
        {busy ? "Personalising…" : "Use my situation's people"}
      </Button>
      {note ? (
        <p className="mt-2 text-xs leading-relaxed" style={{ color: "var(--text-muted)" }}>
          {note}
        </p>
      ) : null}
    </div>
  );
}