import "server-only";
import { checkAiBoundary } from "@/domain/ai-boundaries";
import { checkCriticismBalance, checkFeedbackLanguage, checkGeneratedContent } from "@/domain/safety";
import type { BehaviourKey } from "@/domain/types";
import * as cache from "./cache";
import { JSON_HINTS, MAX_TOKENS, PROMPT_VERSIONS, SYSTEM_PROMPTS, TEMPERATURES } from "./prompts";
import { completeWithRetry, extractJson, getProvider } from "./provider";
import type { CompletionRequest } from "./provider";
import * as telemetry from "./telemetry";
import { RESPONSE_SCHEMAS } from "./types";
import type { AiEnvelope, AiRequest, AiTask } from "./types";

// ---------------------------------------------------------------------------
// Task runner.
//
// One pipeline for every AI task:
//
//   rate limit → cache → provider (with retry) → JSON extract → schema
//   validate → safety gate → return; and at any failure, fall back.
//
// The fallback is not an error path. It is the deterministic implementation of
// the same task, supplied by the caller, and it is what runs whenever the model
// is absent, slow, malformed or unsafe. The user gets a working product in all
// four cases and is told which one they are looking at.
// ---------------------------------------------------------------------------

export interface RunOptions<T> {
  request: AiRequest;
  /** Deterministic result, computed before the model is called. Never optional. */
  fallback: T;
  /** Caller identity for rate limiting — an IP hash or session id, never a user id. */
  rateLimitKey: string;
  /** Extra validation for this specific task, run on the model's output. */
  validate?: (value: T) => boolean;
}

/**
 * Single-flight for identical provider calls. Cache lookup and cache set are
 * separated by the awaited provider call, so N simultaneous requests with the
 * same payload would all miss, all burn rate-limit budget, and all pay the
 * provider. Sharing one in-flight promise collapses them into one call.
 * Cacheable tasks only: simulate-turn is deliberately uncached for product
 * reasons, so it keeps one call per request.
 */
const inFlight = new Map<string, Promise<unknown>>();

function dedupe<T>(key: string, execute: () => Promise<T>): Promise<T> {
  const existing = inFlight.get(key) as Promise<T> | undefined;
  if (existing) return existing;
  const promise = execute().finally(() => inFlight.delete(key));
  inFlight.set(key, promise);
  return promise;
}

/**
 * Provider errors are untrusted: several echo part of the request, which for
 * `summarise-reflection` is the user's private writing. Keep only a coarse
 * category so a failure note can never carry request content back to the UI.
 */
export function failureNote(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  let category = "the provider did not respond";
  if (error instanceof Error && error.name === "AbortError") category = "the call timed out";
  else if (/\b429\b/.test(message)) category = "the provider is rate-limiting";
  else if (/\b5\d\d\b/.test(message)) category = "the provider is unavailable";
  else if (/\b4\d\d\b/.test(message)) category = "the provider rejected the request";
  return `AI call failed (${category}). Showing the built-in version.`;
}

export async function run<T>(options: RunOptions<T>): Promise<AiEnvelope<T>> {
  const { request, fallback, rateLimitKey } = options;
  const task = request.task as AiTask;
  const promptVersion = PROMPT_VERSIONS[task];
  const started = Date.now();

  const limit = cache.checkRateLimit(rateLimitKey);
  if (!limit.allowed) {
    telemetry.record({
      task,
      provider: null,
      model: null,
      promptVersion,
      outcome: "rate-limited",
      latencyMs: 0,
      at: new Date().toISOString(),
    });
    return {
      data: fallback,
      source: "fallback",
      note: `Hourly AI limit reached (resets in ${Math.ceil(limit.resetsInSeconds / 60)} minutes). Showing the built-in version.`,
    };
  }

  const key = cache.hashKey(task, request);
  const cached = cache.get<T>(task, key);
  if (cached) {
    telemetry.record({
      task,
      provider: null,
      model: null,
      promptVersion,
      outcome: "cache-hit",
      latencyMs: Date.now() - started,
      at: new Date().toISOString(),
    });
    return { data: cached, source: "ai", promptVersion, note: "Reused a recent response.", latencyMs: Date.now() - started };
  }

  const provider = getProvider();
  if (!provider) {
    telemetry.record({
      task,
      provider: null,
      model: null,
      promptVersion,
      outcome: "fallback",
      latencyMs: Date.now() - started,
      at: new Date().toISOString(),
    });
    return { data: fallback, source: "fallback", note: "Showing the built-in version — no model is configured, so wording is simpler." };
  }

  try {
    const requestPayload: CompletionRequest = {
      system: SYSTEM_PROMPTS[task],
      messages: [{ role: "user", content: JSON.stringify(stripForPrompt(request)) }],
      temperature: TEMPERATURES[task],
      maxTokens: MAX_TOKENS[task],
      jsonHint: JSON_HINTS[task],
    };
    const call = () => completeWithRetry(provider, requestPayload);
    const result = await (cache.isCacheable(task) ? dedupe(`call:${key}`, call) : call());

    const parsed = extractJson<unknown>(result.text);
    const schema = RESPONSE_SCHEMAS[task];
    const validated = parsed === null ? null : schema.safeParse(parsed);

    if (!validated || !validated.success) {
      telemetry.record({
        task,
        provider: provider.name,
        model: provider.model,
        promptVersion,
        outcome: "invalid-schema",
        latencyMs: Date.now() - started,
        inputTokens: result.usage?.inputTokens,
        outputTokens: result.usage?.outputTokens,
        estimatedCostUsd: telemetry.estimateCost(provider.model, result.usage?.inputTokens, result.usage?.outputTokens),
        at: new Date().toISOString(),
      });
      return { data: fallback, source: "fallback", note: "The model's reply did not match the expected shape." };
    }

    const data = validated.data as T;

    const safety = safetyCheck(task, data);
    if (safety) {
      telemetry.record({
        task,
        provider: provider.name,
        model: provider.model,
        promptVersion,
        outcome: "unsafe-output",
        latencyMs: Date.now() - started,
        at: new Date().toISOString(),
      });
      return { data: fallback, source: "fallback", note: safety };
    }

    // The documented third enforcement layer: schema shape is not enough, and
    // the content checks above do not look for invented numbers. checkAiBoundary
    // rejects an AI reply that carries a score absent from the deterministic
    // evidence, or that drifts away from the behaviour that was actually
    // flagged. It was written for exactly this pipeline and had no caller, so
    // the runtime layer the architecture describes was not actually running.
    const boundary = checkAiBoundary(task, data, deterministicBoundaryEvidence(request));
    if (!boundary.ok) {
      telemetry.record({
        task,
        provider: provider.name,
        model: provider.model,
        promptVersion,
        outcome: "unsafe-output",
        latencyMs: Date.now() - started,
        at: new Date().toISOString(),
      });
      return { data: fallback, source: "fallback", note: boundary.fallbackMessage };
    }

    if (options.validate && !options.validate(data)) {
      telemetry.record({
        task,
        provider: provider.name,
        model: provider.model,
        promptVersion,
        outcome: "invalid-schema",
        latencyMs: Date.now() - started,
        at: new Date().toISOString(),
      });
      return { data: fallback, source: "fallback", note: "The model's reply failed this task's checks." };
    }

    cache.set(task, key, data);
    const latencyMs = Date.now() - started;
    telemetry.record({
      task,
      provider: provider.name,
      model: provider.model,
      promptVersion,
      outcome: "ai",
      latencyMs,
      inputTokens: result.usage?.inputTokens,
      outputTokens: result.usage?.outputTokens,
      estimatedCostUsd: telemetry.estimateCost(provider.model, result.usage?.inputTokens, result.usage?.outputTokens),
      at: new Date().toISOString(),
    });
    return { data, source: "ai", provider: provider.name, promptVersion, latencyMs };
  } catch (error) {
    telemetry.record({
      task,
      provider: provider.name,
      model: provider.model,
      promptVersion,
      outcome: "error",
      latencyMs: Date.now() - started,
      at: new Date().toISOString(),
    });
    return {
      data: fallback,
      source: "fallback",
      note: failureNote(error),
    };
  }
}

/**
 * Every string a model produced is checked before display. The gates differ by
 * task because the failure modes differ: feedback can drift into character
 * judgements, coaching into persuasion technique.
 */
function safetyCheck(task: AiTask, data: unknown): string | null {
  const text = collectStrings(data).join("\n");

  const generated = checkGeneratedContent(text);
  if (generated.verdict !== "ok") return generated.message ?? "Generated content failed the safety check.";

  if (task === "phrase-feedback" || task === "coach-explain" || task === "explain-insight") {
    const language = checkFeedbackLanguage(text);
    if (language.verdict !== "ok") return language.message ?? "Generated feedback failed the language check.";
  }

  if (task === "phrase-feedback") {
    const value = data as { whatWorked?: string[] };
    const balance = checkCriticismBalance(value.whatWorked ?? [], 1);
    if (balance.verdict !== "ok") return balance.message ?? "Feedback was unbalanced.";
  }

  if (task === "explain-insight") {
    const value = data as { possibleExplanation?: string };
    // The hedge is the entire point of this field; an unhedged causal claim
    // presented as an insight is the failure this check exists to catch.
    if (value.possibleExplanation && !/\b(one|a possible|possibly|may|might|could|perhaps|it may be)\b/i.test(value.possibleExplanation)) {
      return "The explanation was not appropriately hedged.";
    }
  }

  return null;
}

function collectStrings(value: unknown, depth = 0): string[] {
  if (depth > 6) return [];
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap((item) => collectStrings(item, depth + 1));
  if (value && typeof value === "object") return Object.values(value).flatMap((item) => collectStrings(item, depth + 1));
  return [];
}

/** The task discriminator is carried in the system prompt; sending it twice wastes tokens. */
function stripForPrompt(request: AiRequest): Record<string, unknown> {
  const rest: Record<string, unknown> = { ...(request as Record<string, unknown>) };
  delete rest.task;
  return rest;
}

/**
 * The deterministic evidence the model was given, in the shape checkAiBoundary
 * needs to judge whether a reply stayed inside it. Only the tasks that carry
 * measurable evidence expose any: the others legitimately have none, and the
 * boundary check treats an absent source as "nothing to contradict".
 */
function deterministicBoundaryEvidence(request: AiRequest): {
  behaviour?: BehaviourKey;
  evidence?: string;
  scores?: { key: BehaviourKey; score: number }[];
} {
  if (request.task === "phrase-feedback") {
    return {
      behaviour: request.improvement.behaviour,
      evidence: request.improvement.observation,
      scores: request.scores.map((score) => ({ key: score.key, score: score.score })),
    };
  }
  if (request.task === "explain-insight") {
    return { evidence: request.observation };
  }
  return {};
}

export { telemetry };
