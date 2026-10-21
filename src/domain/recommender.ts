import { confidenceGap, correctionIsFresh, effectiveMastery, stateFor } from "./mastery";
import { focusFatigue, scheduleFor, spacingScore, todayIso } from "./scheduling";
import { getSkill, requireSkill, unmetPrerequisites } from "./skills";
import { daysUntil, prepUrgency } from "./preparation";
import type {
  Goal,
  Id,
  IsoDate,
  IsoInstant,
  Preference,
  Recommendation,
  RecommendationFactor,
  SessionStepKind,
  Skill,
  TrainingContext,
  UserSkillState,
} from "./types";
import type { UpcomingSituation } from "./preparation";
import type { SkillContextRow } from "./skill-context";

// ---------------------------------------------------------------------------
// The adaptive training engine.
//
// This is deliberately a transparent weighted model rather than a learned one.
// Three reasons: it must explain itself to the user in a sentence ("why this?"
// is a first-class UI affordance); it must behave sanely on day one with almost
// no data; and a black box that tells someone what to work on socially is a
// product I would not want to ship.
//
// The balance the brief asks for — weaknesses + goals + prerequisites + spaced
// practice + challenge + variety — is expressed as competing factors, several
// of which are deliberately negative. Fatigue and variety exist to stop the
// engine grinding a weakness into the ground, which is the classic failure of
// naive "always train your worst skill" designs.
// ---------------------------------------------------------------------------

export interface RecommendationInput {
  states: UserSkillState[];
  goals: Goal[];
  preference: Preference;
  /** Recent daily focuses, for variety and fatigue. */
  focusHistory: { skillId: Id; date: IsoDate }[];
  /** Recent evidence, newest first, used for "recent progress". */
  recentEvidence: { skillId: Id; performance: number; at: IsoInstant; kind: string }[];
  now: IsoInstant;
  /** Optional: restrict to a context the user says they are in today. */
  context?: TrainingContext;
  /**
   * Situations the user has prepared for (see preparation.ts). A skill that is
   * on the runway to a real event gets a bounded urgency nudge, scaled by how
   * much room the skill still has — never an override of competence. Optional so
   * callers without upcoming situations (and the ablation benchmark) see no
   * change.
   */
  upcomingSituations?: UpcomingSituation[];
  /**
   * Where the user has actually used each skill, by room — their own record.
   *
   * Optional on purpose: with no record at all the contextual-relevance factor
   * falls back to the authoring tag, so a user who has never used the situation
   * flow sees exactly the ranking they saw before.
   */
  contextEvidence?: readonly SkillContextRow[];
}

const WEIGHTS: Record<RecommendationFactor, number> = {
  goalAlignment: 1.25,
  weakness: 0.9,
  prerequisite: 1.1,
  spacing: 0.85,
  confidenceGap: 0.55,
  variety: 0.4,
  challengeFit: 0.6,
  recentProgress: 0.45,
  contextRelevance: 0.5,
  fatigue: -1.0,
  upcomingSituation: 1.35,
};

interface FactorValue {
  key: RecommendationFactor;
  value: number;
  note: string;
}

export function recommend(
  input: RecommendationInput,
  limit = 5,
  /** Override individual factor weights. Used by the ablation benchmark; merges over WEIGHTS. */
  weightsOverride?: Partial<Record<RecommendationFactor, number>>,
): Recommendation[] {
  const weights: Record<RecommendationFactor, number> = { ...WEIGHTS, ...weightsOverride };
  const { states, goals, preference, focusHistory, now } = input;
  const today = todayIso(new Date(now));
  const byId = new Map(states.map((state) => [state.skillId, state]));
  const masteryOf = (id: Id) => byId.get(id)?.mastery ?? 0;

  const goalSkills = new Set<Id>();
  for (const goal of goals) {
    if (goal.archivedAt) continue;
    for (const id of goal.skillIds) goalSkills.add(id);
  }

  // Prerequisite pressure: a skill blocking a goal skill inherits its urgency.
  const prerequisitePressure = new Map<Id, { weight: number; blocks: Id }>();
  for (const goalSkill of goalSkills) {
    for (const dep of unmetPrerequisites(goalSkill, masteryOf)) {
      const shortfall = Math.max(0, dep.minMastery - masteryOf(dep.requires)) / Math.max(dep.minMastery, 0.01);
      const existing = prerequisitePressure.get(dep.requires);
      if (!existing || existing.weight < shortfall) {
        prerequisitePressure.set(dep.requires, { weight: Math.min(1, shortfall), blocks: goalSkill });
      }
    }
  }

  const practisedDomains = new Set(
    focusHistory.filter((entry) => entry.date >= addDaysStr(today, -7)).map((entry) => getSkill(entry.skillId)?.domain),
  );

  // Upcoming-situation runway: for each skill, the urgency of the nearest real
  // event it is prepared for. Bounded to [0,1]; a weak skill on a distant
  // runway gets a small nudge, a neglected skill about to be needed soon gets
  // more. It is scaled by the skill's remaining room when it is applied below,
  // so it acts as a tie-breaker rather than an override of competence — which
  // is what makes "what should I work on today" point at what the user actually
  // has coming up without dragging an already-mastered skill above a weak one.
  // Uses the same `today` bucket as the other day-based factors so the model
  // stays internally consistent (happensOn is a local date and the bucket
  // window is coarse, so a sub-day timezone slip does not move a skill between
  // urgency tiers).
  const upcoming = input.upcomingSituations ?? [];
  const urgencyBySkill = new Map<Id, number>();
  if (upcoming.length > 0) {
    for (const situation of upcoming) {
      if (situation.resolvedAt) continue;
      const days = daysUntil(situation.happensOn, today);
      const value = upcomingUrgencyValue(prepUrgency(days));
      for (const skillId of situation.skillIds) {
        const existing = urgencyBySkill.get(skillId);
        if (existing === undefined || value > existing) urgencyBySkill.set(skillId, value);
      }
    }
  }

  // One level of closure: a situation needs a skill, that skill builds on a
  // prerequisite, and the prerequisite is not there yet — "you cannot speak up
  // in Thursday's meeting from a weak opinion-stating base". The prerequisite
  // inherits the situation's urgency scaled by the mastery shortfall, so it
  // competes with the goal-driven pressure above on the same terms and stays
  // bounded at 1.
  for (const [skillId, urgency] of urgencyBySkill) {
    for (const dep of unmetPrerequisites(skillId, masteryOf)) {
      const shortfall = Math.max(0, dep.minMastery - masteryOf(dep.requires)) / Math.max(dep.minMastery, 0.01);
      const weight = Math.min(1, shortfall * urgency);
      const existing = prerequisitePressure.get(dep.requires);
      if (!existing || existing.weight < weight) {
        prerequisitePressure.set(dep.requires, { weight, blocks: skillId });
      }
    }
  }

  const recommendations: Recommendation[] = states.map((state) => {
    const skill = requireSkill(state.skillId);
    const schedule = scheduleFor(state, now);
    const factors: FactorValue[] = [];

    // Goal alignment. The single strongest signal — people quit training that
    // has nothing to do with what they came for.
    const isGoal = goalSkills.has(skill.id);
    factors.push({
      key: "goalAlignment",
      value: isGoal ? 1 : 0.15,
      note: isGoal ? "One of your stated goals" : "Not directly tied to a current goal",
    });

    // Weakness, but bounded. Very low mastery on a very hard skill is not the
    // place to start; that is what the prerequisite factor is for.
    const eff = effectiveMastery(skill.id, masteryOf);
    const weakness = Math.min(1, (1 - eff) * (skill.baseDifficulty <= 3 ? 1 : 0.7));
    factors.push({
      key: "weakness",
      value: weakness,
      note: `Currently ${stateFor(state.mastery)}`,
    });

    // Prerequisite pressure.
    const pressure = prerequisitePressure.get(skill.id);
    factors.push({
      key: "prerequisite",
      value: pressure?.weight ?? 0,
      note: pressure ? `Underpins ${getSkill(pressure.blocks)?.name ?? pressure.blocks}` : "No blocked skills depend on this",
    });

    // Spaced practice.
    factors.push({
      key: "spacing",
      value: spacingScore(schedule),
      note: schedule.due
        ? `Not practised recently — retention around ${Math.round(schedule.retention * 100)}%`
        : "Recently practised",
    });

    // Confidence gap. Competent-but-uncomfortable is the most trainable state
    // there is: the behaviour exists, it just needs safe repetition.
    const gap = confidenceGap(state);
    factors.push({
      key: "confidenceGap",
      value: gap < -0.12 ? Math.min(1, -gap * 2.5) : 0,
      note: gap < -0.12 ? "You do this better than it feels" : "Confidence and skill are roughly in step",
    });

    // Variety across domains, so a week of training does not become a week of
    // one domain.
    const fresh = !practisedDomains.has(skill.domain);
    factors.push({
      key: "variety",
      value: fresh ? 1 : 0.2,
      note: fresh ? "A domain you have not touched this week" : "Same domain as recent sessions",
    });

    // Challenge fit: is the difficulty this skill demands close to what the
    // user is currently handling? Too far above and it is discouraging.
    const stretch = skill.baseDifficulty - state.difficultyTolerance;
    const challengeFit = stretch <= -2 ? 0.25 : stretch <= 1 ? 1 : stretch <= 2 ? 0.5 : 0.15;
    factors.push({
      key: "challengeFit",
      value: challengeFit,
      note: stretch > 2 ? "Currently a big step up" : "About the right level of stretch",
    });

    // Recent progress: reward momentum slightly, so improving skills get
    // consolidated rather than abandoned at 60%.
    const recent = input.recentEvidence.filter((e) => e.skillId === skill.id).slice(0, 3);
    const momentum = recent.length >= 2 ? avg(recent.map((e) => e.performance)) : 0;
    factors.push({
      key: "recentProgress",
      value: momentum > 0.6 ? 0.7 : momentum > 0 ? 0.3 : 0,
      note: momentum > 0.6 ? "Going well lately — worth consolidating" : "Little recent evidence",
    });

    // Contextual relevance to where the user actually spends time.
    //
    // Two sources, and the honest one goes first. The authoring tag says where
    // a skill COULD apply; the user's own record says where it has actually
    // been used and whether it held there. The tag is too coarse to rank on —
    // every one of the 75 skills is tagged with at least one of the default
    // rooms, so on its own this factor gave every skill the same number and
    // cancelled out of the ranking entirely.
    const contexts = input.context ? [input.context] : preference.contexts;
    const relevance = contextRelevance(skill, contexts, input.contextEvidence);
    factors.push({
      key: "contextRelevance",
      value: relevance.value,
      note: relevance.note,
    });

    // Upcoming situation: a bounded nudge toward skills the user has said they
    // need soon. The value is the urgency of the nearest prepared event that
    // touches this skill (imminent > soon > comfortable), clamped to [0,1].
    //
    // The gate below is what makes the invariant in the comment real rather
    // than aspirational. Without it, `upcomingSituation` carries the largest
    // positive weight in the table (1.35, against weakness 0.90 and spacing
    // 0.85), so a skill with an event on the runway outranks a genuinely weak,
    // long-overdue one — verified empirically, and the opposite of what three
    // comments here used to assert.
    //
    // The nudge is scaled by how much room the skill still has. A skill the
    // user has already mastered gets no lift from urgency: there is nothing for
    // it to improve, and recommending it would be recommending a conversation
    // the user has already demonstrated they can hold. A skill at the floor
    // gets the full nudge. This is the same idea as the weakness bound above,
    // applied to the urgency factor instead of the other way round.
    const room = 1 - state.mastery;
    const upcomingValue = (urgencyBySkill.get(skill.id) ?? 0) * room;
    factors.push({
      key: "upcomingSituation",
      value: upcomingValue,
      note: upcomingValue > 0
        ? `You have a situation coming up that touches this (${situationUrgencyNote(urgencyBySkill.get(skill.id) ?? 0)})`
        : urgencyBySkill.get(skill.id)
          ? "You have a situation coming up, but this skill is already well practised"
          : "No upcoming situation touches this skill",
    });

    // Fatigue — negative weight.
    const fatigue = focusFatigue(focusHistory, skill.id, today);
    factors.push({
      key: "fatigue",
      value: fatigue,
      note: fatigue > 0 ? "Focused on this several times this week already" : "Not over-practised",
    });

    let score = factors.reduce((sum, factor) => sum + weights[factor.key] * factor.value, 0);

    // A fresh user correction is respected: if they just told us they are fine
    // at this, stop putting it top of the list for a while. Computed once so the
    // score and the sentence explaining it cannot disagree.
    const corrected = correctionIsFresh(state, now) && state.mastery > 0.6;
    if (corrected) score *= 0.5;

    return {
      skillId: skill.id,
      score,
      factors: factors.map((factor) => ({ ...factor, weight: weights[factor.key] })),
      reason: explain(factors, weights, skill.name, corrected),
      suggested: suggestStep(state, schedule.suggestedMode),
    };
  });

  return recommendations.sort((a, b) => b.score - a.score).slice(0, limit);
}

function suggestStep(state: UserSkillState, mode: "practise" | "apply" | "revisit"): SessionStepKind {
  if (state.attemptCount === 0) return "lesson";
  if (mode === "revisit") return "lesson";
  if (mode === "apply") return "challenge";
  return "simulation";
}

/**
 * How relevant is this skill to the rooms the user is in?
 *
 * The user's own record first, the authoring tag only where there is none.
 *
 * The evidence only ever SHARPENS the tag's answer, never contradicts it: a
 * skill that does not apply to a room the user is in stays irrelevant there,
 * however well it has gone somewhere else. Without that rule the factor would
 * start asserting relevance the product cannot support.
 *
 * The order of the three evidence-based answers is the order the product cares
 * about them in:
 *
 *   - Never tried in one of their rooms (0.95). The transfer gap. This is the
 *     thing the product exists to close, so it is not discounted.
 *   - Used in one of their rooms and it did not hold (0.9). A known problem.
 *     Also not discounted.
 *   - Holding in one of their rooms (0.6). Settled. The point of the product
 *     is to need it less, so a behaviour that already holds in the user's own
 *     life is worth less attention — and `weakness` is not the right lever for
 *     this, because mastery measures rehearsal, not the room.
 *
 * The gap between the first two is deliberately tiny. An untested room and a
 * failed room are both "in play", and the note is what tells them apart for
 * the user; the factor only has to separate in-play from settled.
 *
 * A skill with NO record at all keeps the old answer, and the old number. The
 * tag is all there is, and the tag is a statement about where a skill could
 * apply — so it says "could be relevant" and nothing more. That is also why
 * the values above sit above the tag's: we do not discount what we have not
 * measured.
 */
function contextRelevance(
  skill: Skill,
  rooms: readonly TrainingContext[],
  evidence: readonly SkillContextRow[] | undefined,
): { value: number; note: string } {
  const byTag = () => {
    const relevant = rooms.some((room) => skill.contexts.includes(room));
    return {
      value: relevant ? 1 : 0.2,
      note: relevant ? "Fits the settings you are in" : "Less relevant to your usual settings",
    };
  };

  const row = evidence?.find((item) => item.skillId === skill.id);
  // No record of this skill anywhere: the tag is all there is.
  if (!row) return byTag();

  // Rooms the user is in where this skill has actually been used.
  const used = row.contexts.filter((item) => rooms.includes(item.context) && item.opportunities > 0);
  if (used.length > 0) {
    const holding = used.filter((item) => item.status === "holding");
    if (holding.length > 0) {
      return {
        value: 0.6,
        note: `Holding in ${holding.map((item) => item.label).join(" and ")}`,
      };
    }
    return {
      value: 0.9,
      note: `Used in ${used.map((item) => item.label).join(" and ")}, where it did not hold yet`,
    };
  }

  // Rooms the user is in where this skill applies but has never been tried.
  const untested = row.contexts.filter(
    (item) =>
      rooms.includes(item.context) && item.opportunities === 0 && skill.contexts.includes(item.context),
  );
  if (untested.length > 0) {
    return {
      value: 0.95,
      note: `Never tried in ${untested.map((item) => item.label).join(" or ")}`,
    };
  }

  // It has a record, but nothing that says it is in play where the user is.
  // The tag is the better guide here, and it is the same answer as before.
  return byTag();
}

/**
 * One sentence, built from the two strongest positive factors and any active
 * brake. Users see this under every recommendation; it is the difference
 * between a training plan and an oracle.
 *
 * `weights` is the table the score was actually computed with, not the module
 * default: under a weights override (the ablation benchmark) those differ, and
 * naming a factor that contributed nothing would make the sentence a fiction.
 */
function explain(
  factors: FactorValue[],
  weights: Record<RecommendationFactor, number>,
  skillName: string,
  corrected: boolean,
): string {
  const ranked = [...factors]
    .filter((factor) => weights[factor.key] > 0 && factor.value > 0.35)
    .sort((a, b) => weights[b.key] * b.value - weights[a.key] * a.value);
  const top = ranked.slice(0, 2).map((factor) => factor.note.toLowerCase());

  // The brakes are stated, not hidden. A skill held back because the user just
  // corrected it, or because it has been drilled all week, is not "chosen on
  // its merits" — and the docstring above promises the brake is reported.
  const brakes: string[] = [];
  if (corrected) brakes.push("you marked this as one you are fine at");
  if (weights.fatigue < 0 && (factors.find((factor) => factor.key === "fatigue")?.value ?? 0) > 0) {
    brakes.push("it has had a lot of your focus this week");
  }

  const positive =
    top.length === 0
      ? `${skillName} keeps your training varied`
      : top.length === 1
        ? `${skillName}: ${top[0]}`
        : `${skillName}: ${top[0]}, and ${top[1]}`;
  return brakes.length > 0 ? `${positive} — held back because ${brakes.join(" and ")}.` : `${positive}.`;
}

function avg(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

/** Maps a prepared situation's urgency to a bounded [0,1] factor value. */
function upcomingUrgencyValue(urgency: "imminent" | "soon" | "comfortable"): number {
  // imminent (<=1 day) is a strong nudge, soon (<=4) still material, comfortable
  // (a week+) is a gentle reminder — never a hijack.
  if (urgency === "imminent") return 1;
  if (urgency === "soon") return 0.7;
  return 0.4;
}

function situationUrgencyNote(value: number): string {
  if (value >= 1) return "in the next day";
  if (value >= 0.7) return "within the week";
  return "coming up soon";
}

function addDaysStr(date: IsoDate, days: number): IsoDate {
  const d = new Date(`${date}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * The one skill today is built around. Separated from `recommend` so the UI can
 * show the runners-up and let the user override — an engine that cannot be
 * overridden is a boss, not a coach.
 */
export function selectDailyFocus(input: RecommendationInput): Recommendation | null {
  const [top] = recommend(input, 3);
  return top ?? null;
}

/**
 * Difficulty to deliver next for a skill: sit just above what the user has
 * been handling, but never more than one step above, and step down after a bad
 * run. This is the knob that keeps practice uncomfortable but not defeating.
 */
export function nextDifficulty(state: UserSkillState, recentPerformance: number[]): 1 | 2 | 3 | 4 | 5 {
  const base = state.difficultyTolerance;
  const recent = recentPerformance.slice(0, 3);
  let target = base;
  if (recent.length >= 2) {
    const mean = avg(recent);
    if (mean >= 0.75) target = base + 1;
    else if (mean < 0.4) target = base - 1;
  }
  const clamped = Math.min(5, Math.max(1, Math.round(target)));
  return clamped as 1 | 2 | 3 | 4 | 5;
}

/**
 * Assistance decays as competence rises. Scaffolding that never comes off is
 * the mechanism by which training apps create dependence, so this is computed
 * from evidence rather than left to the user to remember to turn down.
 */
export function suggestedAssistLevel(state: UserSkillState): "full" | "partial" | "minimal" | "none" {
  if (state.attemptCount < 2 || state.mastery < 0.35) return "full";
  if (state.mastery < 0.55) return "partial";
  if (state.mastery < 0.75) return "minimal";
  return "none";
}
