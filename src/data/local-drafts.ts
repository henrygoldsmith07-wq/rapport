export const ONBOARDING_DRAFT_KEY = "rapport:onboarding-draft:v1";

export function clearOnboardingDraft(): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.removeItem(ONBOARDING_DRAFT_KEY);
  } catch {
    // Draft recovery is best-effort. Restricted storage must not block a wipe.
  }
}
