export const ONBOARDING_DRAFT_KEY = "rapport:onboarding-draft:v1";

export interface OnboardingDraft {
  index: number;
  answers: Record<string, string[]>;
  statement: string;
}

export interface OnboardingDraftQuestion {
  id: string;
  kind: "single" | "multi" | "text";
  maxSelections?: number;
  options?: { value: string }[];
}

/**
 * Parse the best-effort onboarding recovery draft without trusting browser
 * storage. Session storage can contain an older app shape, manual edits, or a
 * partially-written value after a crash. Validate it against the current
 * question schema so stale/unknown answers cannot leak into a restored setup.
 */
export function parseOnboardingDraft(
  raw: string,
  questions: readonly OnboardingDraftQuestion[],
): OnboardingDraft | null {
  if (questions.length === 0) return null;

  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;

  const record = value as Record<string, unknown>;
  const index = record.index;
  const answers = record.answers;
  const statement = record.statement;

  if (typeof index !== "number" || !Number.isInteger(index) || index < 0 || index >= questions.length) {
    return null;
  }
  if (!answers || typeof answers !== "object" || Array.isArray(answers)) return null;
  if (typeof statement !== "string") return null;

  const questionsById = new Map(questions.map((question) => [question.id, question]));
  const safeAnswers: Record<string, string[]> = {};
  for (const [questionId, selected] of Object.entries(answers)) {
    const question = questionsById.get(questionId);
    if (!question || question.kind === "text" || !Array.isArray(selected)) return null;
    if (!selected.every((item) => typeof item === "string")) return null;

    const unique = new Set(selected);
    if (unique.size !== selected.length) return null;
    const limit = question.kind === "single" ? 1 : (question.maxSelections ?? Number.POSITIVE_INFINITY);
    if (selected.length > limit) return null;

    const allowed = new Set(question.options?.map((option) => option.value) ?? []);
    if (selected.some((item) => !allowed.has(item))) return null;
    safeAnswers[questionId] = selected;
  }

  return { index, answers: safeAnswers, statement };
}

export function clearOnboardingDraft(): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.removeItem(ONBOARDING_DRAFT_KEY);
  } catch {
    // Draft recovery is best-effort. Restricted storage must not block a wipe.
  }
}
