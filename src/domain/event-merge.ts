// ---------------------------------------------------------------------------
// Deterministic event-log merge.
//
// Rapport is event-sourced: skill states are a projection of the log. That
// makes sync a set-union problem, not a last-writer-wins problem:
//
//   Device A events ─┐
//                    ├─ deterministic merge → dedupe → recompute projections
//   Device B events ─┘
//
// Rules:
//   * Events are immutable once appended, so union cannot conflict.
//   * Identity is the event's content hash — the same log re-imported twice
//     dedupes to one copy regardless of transport ordering.
//   * Merged logs stay ordered by `at`, then by hash, so every device folds
//     them into identical projections.
//
// Deletions and retention need special care because they are NOT events yet:
// they edit rows directly. Sync payloads therefore also carry tombstones —
// ids removed since the sender's last sync. A tombstone removes matching
// items during merge unless the item was re-created later (newer createdAt),
// which is how "edit on A while deleting on B" resolves conservatively in
// favour of the surviving edit only when it postdates the deletion.
// ---------------------------------------------------------------------------

import type { DomainEvent } from "./events";
import type { Id } from "./types";

export interface DeletionTombstone {
  collection: string;
  id: Id;
  /** When the deletion happened on the deleting device. */
  deletedAt: string;
}

/** Stable content identity for an event (transport-independent). */
export function eventKey(event: DomainEvent): string {
  return stableStringify(event);
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`;
}

/**
 * Union of two event logs, deduplicated by content and ordered deterministically.
 * Commutative and associative: any merge order yields the same log.
 */
export function mergeEventLogs(logA: DomainEvent[], logB: DomainEvent[]): { merged: DomainEvent[]; addedFromB: number; addedFromA: number } {
  const seen = new Map<string, DomainEvent>();
  let addedFromB = 0;
  for (const event of logA) seen.set(eventKey(event), event);
  for (const event of logB) {
    const key = eventKey(event);
    if (!seen.has(key)) {
      seen.set(key, event);
      addedFromB += 1;
    }
  }
  const merged = [...seen.values()].sort((a, b) => a.at.localeCompare(b.at) || eventKey(a).localeCompare(eventKey(b)));
  // Count symmetric difference for honest reporting.
  const bKeys = new Set(logB.map(eventKey));
  const addedFromA = logA.filter((e) => !bKeys.has(eventKey(e))).length;
  return { merged, addedFromB, addedFromA };
}

/**
 * Merge an id-keyed collection with tombstones. An item is dropped when a
 * tombstone exists whose deletedAt is NEWER than the item's own timestamp —
 * otherwise the newer of local/remote wins (item-level LWW, safe because the
 * underlying writes are app-driven single-field edits).
 */
export function mergeWithTombstones<T extends { id: Id }>(
  localItems: T[],
  remoteItems: T[],
  itemTimestamp: (item: T) => string | undefined,
  tombstones: DeletionTombstone[],
): T[] {
  const tombstonedAt = new Map<string, string>();
  for (const t of tombstones) tombstonedAt.set(`${t.collection}:${t.id}`, t.deletedAt);

  const remoteById = new Map(remoteItems.map((item) => [item.id, item]));
  const out: T[] = [];

  for (const localItem of localItems) {
    const remoteItem = remoteById.get(localItem.id);
    if (remoteItem) {
      const lt = itemTimestamp(localItem) ?? "";
      const rt = itemTimestamp(remoteItem) ?? "";
      out.push(rt > lt ? remoteItem : localItem);
      continue;
    }
    // Missing remotely: either never synced there, or deleted there.
    const deletedAt = tombstonedAt.get(`*:${localItem.id}`) ?? [...tombstonedAt.entries()].find(([k]) => k.endsWith(`:${localItem.id}`))?.[1];
    if (deletedAt && deletedAt >= (itemTimestamp(localItem) ?? "")) continue; // deleted remotely after last edit
    out.push(localItem);
  }
  for (const remoteItem of remoteItems) {
    if (localItems.some((l) => l.id === remoteItem.id)) continue;
    const deletedAt = tombstonedAt.get(`*:${remoteItem.id}`) ?? [...tombstonedAt.entries()].find(([k]) => k.endsWith(`:${remoteItem.id}`))?.[1];
    if (deletedAt && deletedAt >= (itemTimestamp(remoteItem) ?? "")) continue;
    out.push(remoteItem);
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}
