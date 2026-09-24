export const ONBOARDING_DRAFT_KEY = "rapport:onboarding-draft:v1";

export interface OnboardingDraft {
  index: number;
  answers: Record<string, string[]>;
  statement: string;
}

/**
 * Parse the best-effort onboarding recovery draft without trusting browser
 * storage. Session storage can contain an older app shape, manual edits, or a
 * partially-written value after a crash. Invalid drafts are discarded rather
 * than being allowed to crash onboarding on the next load.
 */
export function parseOnboardingDraft(raw: string, questionCount: number): OnboardingDraft | null {
  if (!Number.isInteger(questionCount) || questionCount <= 0) return null;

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

  if (typeof index !== "number" || !Number.isInteger(index) || index < 0 || index >= questionCount) {
    return null;
  }
  if (!answers || typeof answers !== "object" || Array.isArray(answers)) return null;
  if (typeof statement !== "string") return null;

  const safeAnswers: Record<string, string[]> = {};
  for (const [questionId, selected] of Object.entries(answers)) {
    if (!Array.isArray(selected) || !selected.every((item) => typeof item === "string")) return null;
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
