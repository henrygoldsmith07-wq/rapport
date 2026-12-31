"use client";

import Link from "next/link";
import { useState } from "react";
import { contextLine, route } from "@/domain/coach";
import type { CoachRouting } from "@/domain/coach";
import { getSkill } from "@/domain/skills";
import { activeChallengeAttempt } from "@/domain/training";
import { Button, Card, Hedged, PageHeader, SourceNote, TextArea } from "@/components/ui";
import { useStore } from "@/state/store";

// ---------------------------------------------------------------------------
// The coach.
//
// It does not answer "what should I say". Every question is routed to the
// underlying skill, the principle is explained, and practice is offered — which
// is the difference between a training system and a tool people end up needing
// in order to have conversations.
//
// The routing is deterministic (src/domain/coach.ts). A model, where available,
// rewrites the explanation in the user's terms; it cannot change the routing or
// turn the answer into a script.
// ---------------------------------------------------------------------------

const SUGGESTIONS = [
  "My conversations keep dying after a couple of exchanges.",
  "I never speak up in meetings.",
  "I can't say no without over-explaining.",
  "I don't know what to say when someone's upset.",
  "I want to make friends at work but it stays at small talk.",
];

export default function CoachPage() {
  const store = useStore();
  const [question, setQuestion] = useState("");
  const [routing, setRouting] = useState<CoachRouting | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [explanation, setExplanation] = useState<{ explanation: string; example: string } | null>(null);
  const [source, setSource] = useState<"ai" | "fallback">("fallback");
  const [note, setNote] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const activeMission = activeChallengeAttempt(store.attempts);

  const ask = async (text: string) => {
    // One request at a time: two overlapping answers would race their
    // setRouting/setExplanation and the older could overwrite the newer.
    if (busy) return;
    setBusy(true);
    setRefusal(null);
    setExplanation(null);
    const result = route(text, store.states);
    if (result.kind === "refused") {
      setRefusal(result.message);
      setRouting(null);
      setBusy(false);
      return;
    }
    setRouting(result.routing);

    try {
      const response = await fetch("/api/ai", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          request: {
            task: "coach-explain",
            question: text,
            skillName: getSkill(result.routing.skillId)?.name ?? "this skill",
            diagnosis: result.routing.diagnosis,
            technique: result.routing.technique,
            context: contextLine(result.routing.skillId, store.states),
          },
        }),
      });
      const payload = (await response.json()) as {
        data?: { explanation: string; example: string };
        source?: "ai" | "fallback";
        note?: string;
        refused?: boolean;
        message?: string;
      };
      if (payload.refused) {
        setRefusal(payload.message ?? "I can't help with that one.");
        setRouting(null);
      } else if (payload.data) {
        setExplanation(payload.data);
        setSource(payload.source ?? "fallback");
        setNote(payload.note);
      } else {
        // The request landed (200 OK, parseable) but returned no feedback and no
        // refusal — an envelope shape the routing did not expect. Never render a
        // blank explanation: treat it the same as a transport failure and show
        // the deterministic fallback so the user still gets the principle they
        // asked for. Mirrors the catch below so the two cannot drift.
        setExplanation({
          explanation: [result.routing.diagnosis, result.routing.technique, contextLine(result.routing.skillId, store.states)].filter(Boolean).join(" "),
          example: "",
        });
        setSource("fallback");
        setNote("Showing the built-in explanation — the request did not return feedback.");
      }
      } catch {
      // Transport failed (connection refused, no provider reachable, aborted).
      // The server's model path never ran, so the deterministic fallback has
      // to happen here — the routing is still in hand and is the single
      // source of truth for what to show. This mirrors the server-side
      // fallbackFor("coach-explain") so the two cannot drift.
      setExplanation({
        explanation: [result.routing.diagnosis, result.routing.technique, contextLine(result.routing.skillId, store.states)].filter(Boolean).join(" "),
        example: "",
      });
      setSource("fallback");
      setNote("Offline — showing the built-in explanation.");
    }
    setBusy(false);
  };

  const skill = routing ? getSkill(routing.skillId) : null;

  return (
    <>
      <PageHeader
        title="Coach"
        subtitle="Describe what is going wrong. You will get the skill underneath it and the principle — not a line to memorise."
      />

      <Card>
        <label htmlFor="question" className="font-display text-[24px] leading-tight font-semibold tracking-tight">What is happening?</label>
        <div className="mt-2">
          <TextArea
            id="question"
            rows={3}
            value={question}
            onChange={(event) => setQuestion(event.target.value)}
            placeholder="e.g. Conversations with new people dry up after a minute."
          />
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button onClick={() => void ask(question)} disabled={busy || question.trim().length < 6}>
            {busy ? "Thinking…" : "Ask"}
          </Button>
        </div>
        {routing ? null : (
        <div className="mt-4 flex flex-wrap gap-2">
          {SUGGESTIONS.map((item) => (
            <button
              key={item}
              disabled={busy}
              onClick={() => {
                setQuestion(item);
                void ask(item);
              }}
              className="min-h-[44px] rounded-full border px-4 py-2 text-left text-[13px] leading-snug disabled:opacity-50"
              style={{ borderColor: "var(--border-strong)", color: "var(--text-muted)" }}
            >
              {item}
            </button>
          ))}
        </div>
        )}
      </Card>

      {refusal ? (
        <Card className="mt-4">
          <p className="text-[15px] leading-relaxed">{refusal}</p>
        </Card>
      ) : null}

      {routing && skill ? (
        <Card className="mt-4 rise">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-xs font-medium" style={{ color: "var(--accent)" }}>Underlying skill:</p>
              <h2 className="mt-0.5 font-display text-[28px] leading-[1.1] font-semibold tracking-tight">{skill.name}</h2>
            </div>
            <Link
              href={`/skills/${encodeURIComponent(routing.skillId)}`}
              className="inline-flex min-h-[40px] shrink-0 items-center rounded-full border px-3.5 text-xs font-medium"
              style={{ borderColor: "var(--border-strong)", color: "var(--text-muted)" }}
            >
              Skill page
            </Link>
          </div>

          <section className="mt-4 rounded-[14px] px-4 py-4" style={{ background: "var(--accent-soft)" }}>
            <h2 className="text-[11px] font-semibold tracking-wide uppercase" style={{ color: "var(--accent)" }}>The technique</h2>
            <p className="mt-1.5 font-display text-[22px] leading-[1.25] font-semibold">{routing.technique}</p>
          </section>

          <section className="mt-4">
            <h2 className="text-sm font-semibold">What is probably going on</h2>
            <p className="mt-1.5 text-[15px] leading-relaxed" style={{ color: "var(--text-muted)" }}>{routing.diagnosis}</p>
          </section>

          {explanation?.explanation ? (
            <section className="mt-4 border-t pt-4" style={{ borderColor: "var(--border)" }}>
              <h2 className="text-sm font-semibold">In your situation</h2>
              <p className="mt-1.5 text-[15px] leading-relaxed">{explanation.explanation}</p>
              {explanation.example ? (
                <Hedged label="One illustration">{explanation.example}</Hedged>
              ) : null}
            </section>
          ) : null}

          {routing.foundation ? (
            <Hedged label="Worth knowing">
              This builds on {getSkill(routing.foundation.skillId)?.name ?? routing.foundation.skillId}, which does not
              look settled yet. {routing.foundation.rationale}{" "}
              <Link href={`/skills/${encodeURIComponent(routing.foundation.skillId)}`} className="underline">
                Look at that first
              </Link>
              .
            </Hedged>
          ) : null}

          {/* The route, made explicit: problem → skill → principle → a tiny
              rehearsal → one real-world mission. The coach does not stop at an
              explanation; it lands in training. */}
          <section className="mt-5 border-t pt-4" style={{ borderColor: "var(--border)" }}>
            <h2 className="text-sm font-semibold">From this to a real conversation</h2>
            <ol className="mt-3 space-y-3">
              {[
                "Your problem, restated as a skill",
                "The principle behind the technique",
                "A two-minute rehearsal",
                "One specific real-world mission",
                "A follow-up, so it counts as evidence",
              ].map((step, index) => (
                <li key={step} className="flex items-baseline gap-3">
                  <span
                    className="font-display text-[22px] leading-none font-semibold tabular-nums"
                    style={{ color: index === 0 ? "var(--accent)" : "var(--text-faint)" }}
                  >
                    {index + 1}
                  </span>
                  <span className="text-sm leading-snug" style={{ color: index === 0 ? "var(--text)" : "var(--text-muted)" }}>
                    {step}
                  </span>
                </li>
              ))}
            </ol>
            <div className="mt-3">
              <Button
                variant="secondary"
                onClick={async () => {
                  await store.setFocus(routing.skillId);
                  await store.assignChallenge(routing.skillId);
                }}
              >
                Make this my training path
              </Button>
              <p className="mt-2 text-xs" style={{ color: "var(--text-faint)" }}>
                Today focuses on this skill. An active mission stays until you swap or complete it; you can change
                either at any time.
              </p>
            </div>
          </section>

          <div className="mt-5 flex flex-wrap gap-2">
            {routing.practiceScenario ? (
              <Link href={`/practise/${encodeURIComponent(routing.practiceScenario.id)}`}>
                <Button>Practise this now</Button>
              </Link>
            ) : null}
            <Link href={`/skills/${encodeURIComponent(routing.skillId)}`}>
              <Button variant="secondary">Open the skill</Button>
            </Link>
            {activeMission ? (
              <Link href="/">
                <Button variant="ghost">Continue active mission</Button>
              </Link>
            ) : (
              <Button variant="ghost" onClick={() => void store.assignChallenge(routing.skillId)}>
                Give me a real-world version
              </Button>
            )}
          </div>

          {activeMission ? (
            <p className="mt-4 text-xs" style={{ color: "var(--text-muted)" }}>
              One mission is already active: {activeMission.challenge.objective}
            </p>
          ) : null}
          <p className="mt-2 text-xs" style={{ color: "var(--text-muted)" }}>
            {contextLine(routing.skillId, store.states)}
          </p>
          <SourceNote source={source} note={note} />
        </Card>
      ) : null}
    </>
  );
}
