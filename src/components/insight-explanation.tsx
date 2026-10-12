"use client";

import { useState } from "react";
import { getSkill } from "@/domain/skills";
import type { Insight } from "@/domain/types";
import { Button, Hedged, SourceNote } from "./ui";

// ---------------------------------------------------------------------------
// "Explain another way".
//
// The insight engine writes a careful interpretation for every pattern it
// finds, and that deterministic copy is always shown — it is not waiting to be
// replaced. What it cannot do is change its phrasing for the person reading it,
// and a reader who did not connect with one phrasing is currently stuck with
// it. This is the one place a model earns its keep: re-phrase an explanation
// the deterministic engine already produced.
//
// The boundary is the same one the coach uses. The model receives the
// observation, the evidence and the confidence, and `checkAiBoundary` (see
// src/ai/tasks.ts) rejects a reply that drifts from that evidence or invents a
// number. The suggestion is supplementary: it is rendered beside the original,
// never in place of it, and the original is what the page shows when there is
// no provider, no network, or a malformed reply.
//
// Three failure modes, all handled explicitly, because a silently empty card
// after a click is the failure this whole product is designed against:
// refused by the safety gate, and a 200 that carries neither answer.
// ---------------------------------------------------------------------------

/** Trim an insight down to what the /api/ai contract accepts, so the request cannot 400. */
export function insightExplanationRequest(insight: Insight): {
  task: "explain-insight";
  observation: string;
  evidence: string[];
  confidence: number;
  skillNames: string[];
} {
  return {
    task: "explain-insight",
    observation: insight.observation.slice(0, 400),
    evidence: insight.evidence.slice(0, 6).map((item) => item.slice(0, 300)),
    confidence: insight.confidence,
    skillNames: insight.skillIds
      .map((id) => getSkill(id)?.name ?? "")
      .filter((name) => name.length > 0)
      .slice(0, 6),
  };
}

export function InsightExplanation({ insight }: { insight: Insight }) {
  const [alternative, setAlternative] = useState<string | null>(null);
  const [note, setNote] = useState<string | undefined>();
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const explain = async () => {
    if (busy) return;
    setBusy(true);
    setAlternative(null);
    setMessage(null);
    setNote(undefined);

    try {
      const response = await fetch("/api/ai", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ request: insightExplanationRequest(insight) }),
      });
      const payload = (await response.json()) as {
        data?: { possibleExplanation: string; recommendedAction: string };
        source?: "ai" | "fallback";
        note?: string;
        refused?: boolean;
        message?: string;
      };

      if (payload.refused) {
        setMessage(payload.message ?? "I can't help with that one.");
      } else if (payload.data) {
        if (payload.source === "ai") {
          // A model answered: show the re-phrasing beside the original.
          setAlternative(
            [payload.data.possibleExplanation, payload.data.recommendedAction].filter(Boolean).join(" "),
          );
          setNote(payload.note);
        } else {
          // No model (or one that failed its checks): the deterministic answer
          // this task falls back to is boilerplate about "ordinary variation",
          // which is vaguer than the interpretation already on screen. Showing
          // it would make the card worse, so the reason is shown instead.
          setMessage(payload.note ?? "No model answered, so the interpretation above stands.");
        }
      } else {
        // 200 OK with neither answer nor refusal — the same envelope gap that
        // left the coach blank. Keep the user's own copy and say so plainly.
        setMessage("The request did not come back with anything to show.");
      }
    } catch {
      setMessage("Offline — the interpretation above is the one computed on this device.");
    }
    setBusy(false);
  };

  return (
    <div className="mt-3">
      {alternative ? (
        <div className="rise">
          <Hedged label="Another way to read it">
            {alternative}
          </Hedged>
          <SourceNote source="ai" note={note} />
        </div>
      ) : null}

      {message ? (
        <p className="mt-2 text-xs" style={{ color: "var(--text-muted)" }}>
          {message}
        </p>
      ) : null}

      {alternative ? null : (
        <Button
          variant="secondary"
          onClick={() => void explain()}
          disabled={busy}
        >
          {busy ? "Asking…" : "Explain another way"}
        </Button>
      )}
    </div>
  );
}
