"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Mic, Send, Square } from "lucide-react";
import { Badge, Button, Card, Evidence, Hedged, SourceNote, TextArea } from "@/components/ui";
import { useStore } from "@/state/store";
import { nowIso } from "@/state/clock";
import { getSkill } from "@/domain/skills";
import { composeReply, newMemory, planTurn, rebuildMemory, seededRng, shouldEnd, updateEngagement } from "@/domain/simulator";
import { floorSnapshot, maxConsecutiveCharacterTurns, nextSpeaker } from "@/domain/floor";
import { namesAddressed } from "@/domain/addressing";
import type { CharacterMemory } from "@/domain/simulator";
import { analyseTurn, feedbackFor, voiceTrendLines, wordsFromTranscript } from "@/domain/voice";
import type {
  AssistLevel,
  Simulation,
  SimulationEvaluation,
  SimulationScenario,
  SimulationTurn,
  VoiceTurnMetrics,
} from "@/domain/types";
import { FeedbackPanel } from "@/components/feedback-panel";
import { ConversationReplay } from "@/components/conversation-replay";
import * as repo from "@/data/repository";
import { Meta } from "./meta";

// ---------------------------------------------------------------------------
// The practice conversation.
//
// The engine (src/domain/simulator.ts) decides what kind of turn the character
// takes — how long, whether it volunteers anything, whether it asks back — and
// the model, if one is configured, only writes the words. That split is what
// keeps difficulty controllable: a model asked to "be a quiet person" drifts
// helpful within three turns, whereas a turn plan does not.
//
// Hints fade as competence rises (see suggestedAssistLevel). At "none" the user
// gets nothing but the conversation, which is the state the product is trying
// to reach.
// ---------------------------------------------------------------------------

interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  start(): void;
  stop(): void;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onend: (() => void) | null;
}

const HINTS: Record<string, string[]> = {
  "conv.follow-up": [
    "Pick one specific noun from their last line and ask about it.",
    "Explore before you relate — their detail first, yours after.",
  ],
  "conv.open-questions": ["Start with what, how or which.", "One question at a time."],
  "conv.balance": ["If you have had two turns, hand the floor back with a question."],
  "asrt.no": ["Decline in the first sentence.", "One reason is enough."],
  "emp.validation": ["Say the reaction makes sense before anything else.", "No 'but', no 'at least'."],
  "conf.groups": ["Build on something someone already said.", "Short enough to hand back."],
  default: ["Reply to the last thing they said before adding anything new."],
};

export function SimulationRunner({
  scenario: initialScenario,
  assistLevel: initialAssistLevel,
  difficulty: initialDifficulty,
}: {
  scenario: SimulationScenario;
  /** Captured when the conversation starts; later changes are ignored. */
  assistLevel: AssistLevel;
  difficulty: number;
}) {
  const store = useStore();
  const [scenario, setScenario] = useState(initialScenario);
  // Difficulty and assistance are fixed at the moment the conversation begins.
  // Finishing one updates the user's difficulty tolerance, and letting that
  // flow back in mid-session would change the exercise underneath them — and,
  // when it fed a React key, discard the transcript and the feedback with it.
  const [difficulty, setDifficulty] = useState(initialDifficulty);
  const [assistLevel, setAssistLevel] = useState(initialAssistLevel);
  const [turns, setTurns] = useState<SimulationTurn[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [ended, setEnded] = useState(false);
  const [evaluation, setEvaluation] = useState<SimulationEvaluation | null>(null);
  const [aiNote, setAiNote] = useState<string | null>(null);
  const [voiceMetrics, setVoiceMetrics] = useState<VoiceTurnMetrics[]>([]);
  const [listening, setListening] = useState(false);
  const [resumeChecked, setResumeChecked] = useState(false);
  const [resumedDraft, setResumedDraft] = useState(false);
  const memories = useRef(new Map<string, CharacterMemory>());
  const speechStartedAt = useRef<number>(0);
  const recognition = useRef<SpeechRecognitionLike | null>(null);
  const transcriptEnd = useRef<HTMLDivElement | null>(null);
  const feedbackHeading = useRef<HTMLHeadingElement | null>(null);
  // Mirror of `draft` for event handlers that fire outside React's lifecycle
  // (speech onend), so they read the current text without a stale closure.
  const draftRef = useRef("");
  const applyDraft = useCallback((value: string) => {
    draftRef.current = value;
    setDraft(value);
  }, []);

  // Leaving the page must release the microphone.
  useEffect(
    () => () => {
      recognition.current?.stop();
      recognition.current = null;
    },
    [],
  );

  // The feedback branch replaces the conversation tree, so focus cannot stay
  // on the button that ended it. Move it to the feedback heading as soon as
  // the result exists, which also gives screen readers a clear announcement.
  useEffect(() => {
    if (ended && evaluation) feedbackHeading.current?.focus();
  }, [ended, evaluation]);

  const character = scenario.characters[0];
  // Fixed when the component mounts, not re-read from the shared clock. The
  // identity can be replaced once if an unfinished local simulation is found.
  const [identity, setIdentity] = useState(() => {
    const startedAt = nowIso();
    return { startedAt, simulationId: `sim.${scenario.id}.${startedAt}` };
  });
  const { startedAt, simulationId } = identity;
  const rng = useMemo(() => seededRng(simulationId), [simulationId]);

  useEffect(() => {
    for (const item of scenario.characters) {
      if (!memories.current.has(item.id)) memories.current.set(item.id, newMemory(item));
    }
  }, [scenario.characters]);

  useEffect(() => {
    let cancelled = false;
    repo
      .all("simulations")
      .then((items) => {
        if (cancelled) return;
        const unfinished = items
          .filter((item) => item.scenarioId === scenario.id && !item.endedAt && item.turns.length > 0)
          .sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0];
        if (!unfinished) return;

        setIdentity({ startedAt: unfinished.startedAt, simulationId: unfinished.id });
        setScenario(unfinished.scenario);
        setDifficulty(unfinished.deliveredDifficulty);
        setAssistLevel(unfinished.assistLevel);
        setTurns(unfinished.turns);
        setVoiceMetrics(unfinished.turns.flatMap((turn) => (turn.voice ? [turn.voice] : [])));
        memories.current = rebuildMemory(unfinished);
        setResumedDraft(true);
      })
      .catch(() => {
        // Practice still works if draft recovery fails; the global data warning
        // covers a wider IndexedDB failure.
      })
      .finally(() => {
        if (!cancelled) setResumeChecked(true);
      });
    return () => {
      cancelled = true;
    };
  }, [scenario.id]);

  useEffect(() => {
    transcriptEnd.current?.scrollIntoView({ block: "nearest" });
  }, [turns.length]);

  /** The in-progress simulation, so the floor engine and the evaluator see the same object. */
  const asSimulation = useCallback(
    (turnList: SimulationTurn[]): Simulation => ({
      id: simulationId,
      userId: "local",
      scenarioId: scenario.id,
      scenario,
      mode: voiceMetrics.length > 0 ? "voice" : "text",
      startedAt,
      deliveredDifficulty: difficulty,
      assistLevel,
      turns: turnList,
    }),
    [assistLevel, difficulty, scenario, simulationId, startedAt, voiceMetrics.length],
  );

  useEffect(() => {
    if (!resumeChecked || ended || turns.length === 0) return;
    void repo.put("simulations", asSimulation(turns));
  }, [asSimulation, ended, resumeChecked, turns]);

  const skill = getSkill(scenario.skillIds[0] ?? "");
  const hints = HINTS[scenario.skillIds[0] ?? ""] ?? HINTS.default ?? [];
  const visibleHints = assistLevel === "full" ? hints : assistLevel === "partial" ? hints.slice(0, 1) : [];

  const discardDraft = useCallback(async () => {
    await repo.remove("simulations", simulationId);
    const nextStartedAt = nowIso();
    setIdentity({ startedAt: nextStartedAt, simulationId: `sim.${scenario.id}.${nextStartedAt}` });
    setTurns([]);
    setVoiceMetrics([]);
    setAiNote(null);
    setResumedDraft(false);
    memories.current = new Map(scenario.characters.map((item) => [item.id, newMemory(item)]));
  }, [scenario, simulationId]);

  const send = useCallback(
    async (text: string, voice?: VoiceTurnMetrics) => {
      if (!text.trim() || busy || !character) return;
      setBusy(true);
      applyDraft("");

      const userTurn: SimulationTurn = {
        id: `${simulationId}.${turns.length}`,
        simulationId,
        index: turns.length,
        speaker: "user",
        text: text.trim(),
        createdAt: nowIso(),
        voice,
      };
      const withUser = [...turns, userTurn];
      setTurns(withUser);
      if (voice) setVoiceMetrics((current) => [...current, voice]);

      const lastCharacter = [...turns].reverse().find((turn) => turn.speaker === "character");

      // Everyone's engagement moves, but not equally: a turn aimed at one
      // person is not aimed at the others. With one character this reduces
      // exactly to the previous behaviour.
      const named = namesAddressed(userTurn.text, scenario);
      const groupSize = scenario.characters.length;
      for (const item of scenario.characters) {
        const previous = memories.current.get(item.id) ?? newMemory(item);
        memories.current.set(
          item.id,
          updateEngagement(previous, userTurn.text, lastCharacter?.text ?? null, {
            addressed: named.length > 0 ? named.includes(item.id) : lastCharacter?.characterId === item.id,
            addressedAnyone: named.length > 0,
            groupSize,
          }),
        );
      }

      // The group may take several turns before the floor comes back. This is
      // the loop that makes a group conversation a group conversation: who
      // speaks is decided by the floor engine, not by "the first character".
      let working = withUser;
      const budget = maxConsecutiveCharacterTurns(difficulty);

      for (let taken = 0; taken < budget; taken += 1) {
        const snapshot = floorSnapshot(asSimulation(working));
        const next = nextSpeaker(scenario, memories.current, snapshot, difficulty, rng);
        if (next.speaker === "user") break;
        const speaker = scenario.characters.find((item) => item.id === next.speaker);
        if (!speaker) break;

        const memory = memories.current.get(speaker.id) ?? newMemory(speaker);
        const plan = planTurn(speaker, memory, working.length, difficulty, rng);

        let reply = "";
        try {
          const response = await fetch("/api/ai", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              request: {
                task: "simulate-turn",
                character: {
                  name: speaker.name,
                  style: speaker.style,
                  role: speaker.role,
                  background: speaker.background,
                  interests: speaker.interests,
                },
                scenarioContext:
                  groupSize > 1
                    ? `${scenario.context} Also present: ${scenario.characters
                        .filter((item) => item.id !== speaker.id)
                        .map((item) => `${item.name} (${item.role})`)
                        .join(", ")}.`
                    : scenario.context,
                plan,
                // Character lines are prefixed with the speaker's name in a
                // group. Without it the model sees an undifferentiated wall of
                // "character" turns and cannot tell who said what, which is
                // exactly what makes a group read as one person with mood
                // swings. Prefixing keeps the request schema unchanged.
                transcript: working.slice(-12).map((turn) => ({
                  speaker: turn.speaker,
                  text:
                    groupSize > 1 && turn.speaker === "character"
                      ? `${scenario.characters.find((item) => item.id === turn.characterId)?.name ?? "Someone"}: ${turn.text}`
                      : turn.text,
                })),
              },
            }),
          });
          const payload = (await response.json()) as {
            data?: { reply?: string; newFact?: string };
            source?: string;
            note?: string;
          };
          reply = payload.data?.reply ?? "";
          if (payload.note) setAiNote(payload.note);
          if (payload.data?.newFact) {
            memories.current.set(speaker.id, {
              ...memory,
              statedFacts: [...memory.statedFacts, payload.data.newFact],
            });
          }
        } catch {
          reply = "";
          setAiNote("Offline — using the built-in character engine.");
        }

        if (!reply) {
          reply = composeReply(speaker, memory, plan, userTurn.text, rng);
          setAiNote((current) => current ?? "Offline — using the built-in character engine.");
        }

        const characterTurn: SimulationTurn = {
          id: `${simulationId}.${working.length}`,
          simulationId,
          index: working.length,
          speaker: "character",
          characterId: speaker.id,
          text: reply,
          createdAt: nowIso(),
        };
        working = [...working, characterTurn];
        setTurns(working);
      }

      setBusy(false);
    },
    [applyDraft, asSimulation, busy, character, difficulty, rng, scenario, simulationId, turns],
  );

  const finish = useCallback(async () => {
    if (!character) return;
    setBusy(true);
    const simulation: Simulation = {
      ...asSimulation(turns),
      endedAt: nowIso(),
    };
    const result = await store.saveSimulation(simulation);
    setEvaluation(result);
    setEnded(true);
    setBusy(false);
  }, [asSimulation, character, store, turns]);

  // Voice input. Optional, opt-in, and used only for pace/filler/pause
  // measurement — the audio itself is never stored or transmitted.
  const toggleVoice = () => {
    if (listening) {
      recognition.current?.stop();
      return;
    }
    const ctor =
      (window as unknown as { SpeechRecognition?: new () => SpeechRecognitionLike }).SpeechRecognition ??
      (window as unknown as { webkitSpeechRecognition?: new () => SpeechRecognitionLike }).webkitSpeechRecognition;
    if (!ctor) {
      setAiNote("Speech recognition is not available in this browser. Typing works exactly the same.");
      return;
    }
    const instance = new ctor();
    instance.continuous = true;
    instance.interimResults = false;
    instance.lang = "en-GB";
    instance.onresult = (event) => {
      const text = Array.from(event.results)
        .map((result) => result[0]?.transcript ?? "")
        .join(" ")
        .trim();
      applyDraft(text);
    };
    instance.onend = () => {
      setListening(false);
      const durationMs = Date.now() - speechStartedAt.current;
      const current = draftRef.current;
      if (current.trim()) {
        const metrics = analyseTurn(wordsFromTranscript(current, durationMs), durationMs);
        setVoiceMetrics((existing) => [...existing, metrics]);
      }
    };
    recognition.current = instance;
    speechStartedAt.current = Date.now();
    instance.start();
    setListening(true);
  };

  if (!character) {
    return <Card>This scenario has no characters configured.</Card>;
  }

  if (!resumeChecked) {
    return (
      <Card role="status" aria-live="polite">
        Checking for unfinished practice…
      </Card>
    );
  }

  if (ended && evaluation) {
    const voice = voiceMetrics.length > 0 ? feedbackFor(voiceMetrics) : null;
    const trendLines = voice ? voiceTrendLines(voiceMetrics) : [];
    return (
      <>
        {/* Ending the exercise unmounts the "End" button, which would leave
            keyboard focus on <body> at the exact moment feedback appears. Move
            it to a heading and announce the change. */}
        <h2 ref={feedbackHeading} tabIndex={-1} className="text-lg font-semibold">
          Your feedback is ready
        </h2>
        <p className="sr-only" role="status" aria-live="polite">
          The conversation has ended. Your feedback follows.
        </p>
        <FeedbackPanel evaluation={evaluation} skillName={skill?.name ?? "this skill"} />
        <ConversationReplay evaluation={evaluation} />
        {voice ? (
          <Card className="mt-4">
            <h3 className="text-base font-semibold">How you sounded</h3>
            {/* The plain sentences come first: "your answers became shorter"
                changes behaviour, a table of speech statistics does not. */}
            {trendLines.length > 0 ? (
              <ul className="mt-3 space-y-1.5">
                {trendLines.map((line) => (
                  <li key={line} className="text-[15px] leading-relaxed">{line}</li>
                ))}
              </ul>
            ) : null}
            {/* When the transcript covers too little of the turn, the caveat
                belongs above the numbers rather than inside the disclosure:
                a figure the user cannot trust should not be read as fact
                before they open it. */}
            {voice.thin ? (
              <p
                className="mt-3 rounded-[10px] border px-3 py-2.5 text-sm leading-relaxed"
                style={{ borderColor: "var(--warn)", background: "var(--bg)" }}
              >
                There was not enough transcribed speech here for a reliable pace reading. The figures below are a
                rough indication only, so no suggestion is being made from them.
              </p>
            ) : null}
            <details className="mt-3" open={voice.thin}>
              <summary className="cursor-pointer text-sm" style={{ color: "var(--text-muted)" }}>
                Show the measurements
              </summary>
              <div className="mt-2">
                <Evidence items={voice.observations} />
                {voice.suggestion ? <Hedged label="Worth trying">{voice.suggestion}</Hedged> : null}
              </div>
            </details>
            <p className="mt-3 text-[11px]" style={{ color: "var(--text-faint)" }}>
              Measured from the transcript and its timings only. No audio was stored, and nothing here infers
              anything about you beyond pace, fillers and pauses.
            </p>
          </Card>
        ) : null}
      </>
    );
  }

  const canEnd = turns.filter((turn) => turn.speaker === "user").length >= 2;

  return (
    <>
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold">{scenario.title}</h2>
          {resumedDraft ? <Badge tone="accent">Resumed draft</Badge> : null}
        </div>
        <Meta
          className="mt-1 text-xs"
          style={{ color: "var(--text-faint)" }}
          items={[`Difficulty ${Math.round(difficulty)}/5`, character.name, character.style]}
        />
        <p className="mt-3 text-sm leading-relaxed" style={{ color: "var(--text-muted)" }}>{scenario.context}</p>
        <p className="mt-2 text-sm font-medium">Your objective: {scenario.objective}</p>
        {resumedDraft ? (
          <div className="mt-3">
            <Button size="sm" variant="ghost" onClick={() => void discardDraft()} disabled={busy}>
              Discard saved draft
            </Button>
          </div>
        ) : null}
      </Card>

      {visibleHints.length > 0 ? (
        <Card className="mt-3">
          <span className="text-xs font-medium" style={{ color: "var(--text-faint)" }}>
            Prompts ({assistLevel})
          </span>
          <Evidence items={visibleHints} />
          <p className="mt-2 text-[11px]" style={{ color: "var(--text-faint)" }}>
            These reduce automatically as the evidence for this skill builds.
          </p>
        </Card>
      ) : null}

      <div
        className="mt-4 space-y-3"
        role="log"
        aria-live="polite"
        aria-label="Conversation transcript"
      >
        {turns.length === 0 ? (
          <Card>
            <p className="text-sm" style={{ color: "var(--text-muted)" }}>
              You speak first. {character.name} is {character.role}.
            </p>
          </Card>
        ) : null}
        {turns.map((turn) => (
          <div
            key={turn.id}
            className={`max-w-[85%] rounded-[var(--radius)] px-4 py-3 text-[15px] leading-relaxed ${turn.speaker === "user" ? "ml-auto" : ""}`}
            style={{
              background: turn.speaker === "user" ? "var(--accent-soft)" : "var(--surface)",
              color: "var(--text)",
              border: `1px solid ${turn.speaker === "user" ? "transparent" : "var(--border)"}`,
            }}
          >
            <span className="mb-1 block text-xs font-medium" style={{ color: "var(--text-faint)" }}>
              {turn.speaker === "user"
                ? "You"
                : scenario.characters.find((item) => item.id === turn.characterId)?.name ?? character.name}
            </span>
            {turn.text}
          </div>
        ))}
        {busy ? (
          <div className="text-sm" style={{ color: "var(--text-faint)" }} aria-live="polite">
            {character.name} is replying…
          </div>
        ) : null}
        <div ref={transcriptEnd} />
      </div>

      <div className="mt-4">
        <label htmlFor="reply" className="sr-only">Your reply</label>
        <TextArea
          id="reply"
          rows={3}
          value={draft}
          onChange={(event) => applyDraft(event.target.value)}
          placeholder="Type what you would actually say…"
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) void send(draft);
          }}
        />
        <div className="mt-2 flex flex-wrap items-center gap-2">
          {/* With voice on, speaking is the primary way to take a turn — it is
              how the real conversation will actually go. Text stays fully
              supported either way. */}
          {store.preference.voiceEnabled ? (
            <Button onClick={toggleVoice} aria-pressed={listening}>
              {listening ? <Square size={15} aria-hidden="true" /> : <Mic size={15} aria-hidden="true" />}
              {listening ? "Stop" : "Speak"}
            </Button>
          ) : null}
          <Button variant={store.preference.voiceEnabled ? "secondary" : "primary"} onClick={() => void send(draft)} disabled={busy || !draft.trim()}>
            <Send size={15} aria-hidden="true" /> Send
          </Button>
          <Button variant="ghost" onClick={() => void finish()} disabled={!canEnd || busy}>
            End &amp; get feedback
          </Button>
          {shouldEnd({ turns } as Simulation) ? (
            <span className="text-xs" style={{ color: "var(--text-faint)" }}>
              {character.name} is wrapping up.
            </span>
          ) : null}
        </div>
        {!canEnd ? (
          <p className="mt-2 text-[11px]" style={{ color: "var(--text-faint)" }}>
            A couple of exchanges are needed before feedback means anything.
          </p>
        ) : null}
        {aiNote ? <SourceNote source="fallback" note={aiNote} /> : null}
      </div>
    </>
  );
}

