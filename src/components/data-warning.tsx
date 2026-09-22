"use client";

import { useStore } from "@/state/store";

/**
 * IndexedDB is the source of truth for local-first progress. If it cannot be
 * opened, continuing to train without saying so would create false confidence
 * that the work was saved, so the warning stays visible on every page.
 */
export function DataWarning() {
  const { ready, loadError } = useStore();
  if (!ready || !loadError) return null;

  return (
    <div
      role="alert"
      className="mb-5 rounded-[10px] border px-4 py-3 text-sm leading-relaxed"
      style={{
        background: "var(--danger-soft)",
        borderColor: "var(--danger)",
        color: "var(--text)",
      }}
    >
      <p className="font-semibold">Progress is not being saved.</p>
      <p className="mt-1" style={{ color: "var(--text-muted)" }}>{loadError}</p>
      <p className="mt-1 text-xs" style={{ color: "var(--text-faint)" }}>
        Check that site storage is available, then reload before doing more practice.
      </p>
    </div>
  );
}
