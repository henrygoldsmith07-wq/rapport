import { situationLanded } from "./real-world-mission";
import type { UpcomingSituation } from "./preparation";
import { TRAINING_CONTEXTS, TRAINING_CONTEXT_LABELS } from "./types";
import type { Id, TrainingContext } from "./types";

// ---------------------------------------------------------------------------
// Skill x Context: where a skill has actually been shown to work.
//
// This is the question the product exists to answer, and the one a single
// mastery number cannot: "I can do this with friends, and I have never once done
// it with my manager." A skill that holds in one room and has never been tried in
// another is not 62% learned — it is learned somewhere, which is a different and
// more useful statement.
//
// The source of truth here is deliberately narrow. `Challenge.contexts` is a
// PERMISSION list, not a record of where something happened: most challenges
// carry every context (`ANY` in challenges.ts), because "ask one open question"
// is valid anywhere. Reading those as evidence would credit the user with six
// rooms the moment they did anything once. So the map is built only from
// `UpcomingSituation` records, which carry a single definite context, the skills
// their description pointed at, and an outcome recorded after the event.
//
// That is a real limitation and it is stated in the copy rather than hidden:
// the map fills from situations the user described in advance, so it stays
// empty for someone who never uses that flow. An empty honest map is worth more
// than a full dishonest one — this product's whole claim rests on the
// difference.
// ---------------------------------------------------------------------------

/** Where a skill stands in one room. Mirrors TransferStatus' shape and meaning. */
export type ContextStatus = "not-tested" | "first-signal" | "holding" | "mixed";

export const CONTEXT_STATUS_LABELS: Record<ContextStatus, string> = {
  "not-tested": "not tested here",
  "first-signal": "one signal",
  holding: "holding",
  mixed: "mixed",
};

export interface SkillContextEvidence {
  context: TrainingContext;
  label: string;
  status: ContextStatus;
  statusLabel: string;
  /** Resolved situations in this room whose description named this skill. */
  opportunities: number;
  /** Of those, the ones that actually landed — same bar as every other landing. */
  held: number;
  /** One plain line about this room. */
  detail: string;
}

export interface SkillContextRow {
  skillId: Id;
  /**
   * One entry per room the user said matters, plus any room with evidence.
   * Ordered tested-first, because that is the part worth reading.
   */
  contexts: SkillContextEvidence[];
  /** Where it is known to hold, in plain words. Empty when nowhere yet. */
  holdingIn: string[];
  /** Rooms the user said matter that this skill has never been tried in. */
  untestedWhereItMatters: string[];
  /** One plain line summarising the row. */
  summary: string;
}

/**
 * Build the skill x context map from prepared situations.
 *
 * `mattersIn` is the user's own answer about where their week happens (see
 * `preference.contexts`, editable in Settings). It is used only to decide which
 * rooms are worth SHOWING, never to infer that anything happened there — an
 * untested room is reported as untested, which is the point of the map.
 */
export function skillContextMap(
  situations: readonly UpcomingSituation[],
  mattersIn: readonly TrainingContext[] = [],
): SkillContextRow[] {
  // Only resolved situations say anything about the world. An unresolved one is
  // a plan, and plans are not evidence.
  const resolved = situations.filter((situation) => situation.resolvedAt && situation.outcome);

  // skill -> context -> its resolved situations
  const bySkill = new Map<Id, Map<TrainingContext, UpcomingSituation[]>>();
  for (const situation of resolved) {
    for (const skillId of situation.skillIds) {
      const perContext = bySkill.get(skillId) ?? new Map<TrainingContext, UpcomingSituation[]>();
      const list = perContext.get(situation.context) ?? [];
      list.push(situation);
      perContext.set(situation.context, list);
      bySkill.set(skillId, perContext);
    }
  }

  const rows: SkillContextRow[] = [];
  for (const [skillId, perContext] of bySkill) {
    const contexts: SkillContextEvidence[] = [];

    for (const context of TRAINING_CONTEXTS) {
      const tried = perContext.get(context) ?? [];
      const held = tried.filter(situationLanded).length;
      // A room with no evidence is only worth a row if the user said it matters.
      // Otherwise the map is six rows of "not tested", which reads as failure
      // when it is only silence.
      if (tried.length === 0 && !mattersIn.includes(context)) continue;

      const status = contextStatus(tried.length, held);
      const label = TRAINING_CONTEXT_LABELS[context];
      contexts.push({
        context,
        label,
        status,
        statusLabel: CONTEXT_STATUS_LABELS[status],
        opportunities: tried.length,
        held,
        detail: contextDetail(label, status, tried.length, held),
      });
    }

    // Tested rooms first — they are the part a person can act on or take
    // encouragement from — then the rooms they said matter and have not tried.
    contexts.sort((a, b) => {
      const tested = Number(b.opportunities > 0) - Number(a.opportunities > 0);
      if (tested !== 0) return tested;
      return TRAINING_CONTEXTS.indexOf(a.context) - TRAINING_CONTEXTS.indexOf(b.context);
    });

    const holdingIn = contexts.filter((item) => item.status === "holding").map((item) => item.label);
    const untestedWhereItMatters = contexts
      .filter((item) => item.opportunities === 0 && mattersIn.includes(item.context))
      .map((item) => item.label);

    rows.push({
      skillId,
      contexts,
      holdingIn,
      untestedWhereItMatters,
      summary: rowSummary(holdingIn, untestedWhereItMatters),
    });
  }

  return rows.sort((a, b) => b.holdingIn.length - a.holdingIn.length || a.skillId.localeCompare(b.skillId));
}

/**
 * One skill's row, or null when nothing has been recorded for it.
 *
 * Returned rather than a map so the skill page can render a single skill
 * without building the whole set.
 */
export function skillContextRow(
  skillId: Id,
  situations: readonly UpcomingSituation[],
  mattersIn: readonly TrainingContext[] = [],
): SkillContextRow | null {
  return skillContextMap(situations, mattersIn).find((row) => row.skillId === skillId) ?? null;
}

/**
 * The status for one room.
 *
 * Same thresholds as `mapStatus` in situations.ts, deliberately: "holding"
 * should mean the same thing wherever the product says it. One landing is a
 * first signal, not a hold — a behaviour seen once has not been shown to hold,
 * it has been shown to be possible.
 */
function contextStatus(opportunities: number, held: number): ContextStatus {
  if (opportunities === 0) return "not-tested";
  if (held === 1 && opportunities === 1) return "first-signal";
  if (held >= 2 && held / opportunities >= 0.5) return "holding";
  return "mixed";
}

function contextDetail(label: string, status: ContextStatus, opportunities: number, held: number): string {
  const times = opportunities === 1 ? "once" : `${opportunities} times`;
  switch (status) {
    case "not-tested":
      return `You have not recorded a ${label.toLowerCase()} situation for this yet.`;
    case "first-signal":
      return `It showed up in the one ${label.toLowerCase()} situation you recorded. One more would say whether it holds.`;
    case "holding":
      return `It held in ${held} of the ${times} you recorded a ${label.toLowerCase()} situation.`;
    default:
      return `Mixed in ${label.toLowerCase()} — it landed in ${held} of the ${times} you recorded. Worth one more small try rather than a new room.`;
  }
}

function rowSummary(holdingIn: string[], untestedWhereItMatters: string[]): string {
  const parts: string[] = [];
  if (holdingIn.length > 0) parts.push(`holding in ${holdingIn.join(" and ")}`);
  if (untestedWhereItMatters.length > 0) {
    parts.push(
      untestedWhereItMatters.length === 1
        ? `never tried in ${untestedWhereItMatters[0]}`
        : `never tried in ${untestedWhereItMatters.join(" or ")}`,
    );
  }
  return parts.length > 0 ? parts.join(" · ") : "No real-world evidence yet.";
}
