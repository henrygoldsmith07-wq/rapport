import { getSkill, skillsInDomain } from "./skills";
import { SITUATIONS } from "./situations";
import { behaviourForSkill } from "./behaviours";
import type { Id, IsoInstant, Skill, TrainingContext, UserSkillState } from "./types";

// ---------------------------------------------------------------------------
// Upcoming situation preparation.
//
// Everything else in Rapport trains a skill in the abstract: "you are working on
// follow-up questions, here is a room to try them in". The one thing it cannot
// see is the conversation the user already knows is coming — the presentation
// next Thursday, the ask-for-help tomorrow, the party this weekend. Those are
// the moments the user actually feels the nerves, and they are the highest-stakes
// test of whether the training transfers.
//
// This module turns a sentence about the future into a preparation pathway, and
// tracks the situation from preparation → event → outcome, so a real attempt the
// user prepared for counts as real-world evidence for the skills it exercised.
//
// What it counts as is deliberately narrow. A recorded situation feeds the
// real-world landing count — the same self-reported transfer evidence a
// completed mission produces — and it clears the same bar: the behaviours were
// actually used, and the moment was not rated as hard. It does NOT move the
// skill estimate. A one-tap self-report about a single conversation is not a
// graded performance, and treating it as one would let the user raise their own
// mastery by answering a question. The landing rule itself lives in
// real-world-mission.ts, because only one module may define "landed".
//
// Two constraints from the rest of the architecture carry over unchanged.
//
// Classification is deterministic and local. No model call, no network. The
// keyword vocabulary lives below and is validated by test, so the same sentence
// always produces the same plan — and a sentence nothing matches is told so,
// rather than being forced onto the nearest skill. A user who types "presentation"
// and gets assertiveness drills has learned the app does not listen.
//
// Preparation is scoped by time. The plan sizes itself to the days available:
// a fortnight out earns the full pathway, tomorrow earns the single highest-value
// half hour. Practising a full curriculum the night before an event is planning
// theatre, and the user knows it.
// ---------------------------------------------------------------------------

/** A real situation the user knows is coming, in their own words. */
export interface UpcomingSituation {
  id: Id;
  userId: Id;
  /** The user's own words. Never rewritten by the system. */
  description: string;
  /** Day the situation happens, as "YYYY-MM-DD" in the user's local calendar. */
  happensOn: string;
  /** Best-guess room for the situation, from the description. Revisable. */
  context: TrainingContext;
  /** Skills the description pointed at, resolved at creation. Revisable. */
  skillIds: Id[];
  createdAt: IsoInstant;
  /** Set once the situation is marked happened, or cancelled outright. */
  resolvedAt?: IsoInstant;
  outcome?: SituationOutcome;
}

/** What actually happened, in the user's own words, after the situation. */
export interface SituationOutcome {
  /** Did the prepared behaviours actually happen in the moment? */
  usedTheSkills: "yes" | "partly" | "no" | "not-needed";
  /**
   * 1–5, how hard the moment felt. Only asked, and only meaningful, when the
   * behaviours were actually used — a difficulty rating for a conversation that
   * never happened would be a number about nothing.
   *
   * It exists so a situation can be judged by the same bar as a mission. Without
   * it there is no way to tell a moment that landed from one that was survived,
   * and assuming the kind reading is how a "landed" count becomes vanity.
   */
  difficulty?: number;
  /** Free text. Kept under the same retention policy as reflections. */
  notes: string;
  recordedAt: IsoInstant;
}

// ---------------------------------------------------------------------------
// Deterministic classification.
// ---------------------------------------------------------------------------

/**
 * A pattern that maps the user's words onto skills. Deliberately coarse: a few
 * strong, distinct keywords beat a fuzzy net over everything, because a wrong
 * match trains the user to ignore the plan.
 */
interface SituationPattern {
  id: string;
  /** Words that signal this situation. Matched case-insensitively on word stems. */
  keywords: string[];
  /** Skills this situation will exercise, strongest first. */
  skillIds: Id[];
  /** Where this situation usually happens, if the words say. */
  context?: TrainingContext;
}

const SITUATION_PATTERNS: SituationPattern[] = [
  {
    id: "presentation",
    keywords: ["presentation", "present", "pitch", "talk in front", "speaking in front", "keynote", "demo", "show and tell", "viva"],
    skillIds: ["nv.vocal-clarity", "nv.pace", "nv.eye-contact", "conf.groups"],
    context: "work",
  },
  {
    id: "interview",
    keywords: ["interview", "oral exam", "viva voce", "panel"],
    skillIds: ["conv.start", "nv.vocal-clarity", "conf.groups", "conf.opinions"],
    context: "work",
  },
  {
    id: "difficult-conversation",
    keywords: ["difficult conversation", "hard conversation", "confront", "complaint", "raise an issue", "address the problem", "awkward conversation", "tough talk"],
    skillIds: ["asrt.requests", "diff.conflict", "conv.active-listening"],
    context: "work",
  },
  {
    id: "asking-for-help",
    keywords: ["ask for help", "ask my teacher", "ask the teacher", "ask my boss", "extension", "favour", "favor"],
    skillIds: ["asrt.requests", "conf.opinions", "conv.active-listening"],
    context: "study",
  },
  {
    id: "saying-no",
    keywords: ["say no", "saying no", "decline", "turn down", "refuse", "push back", "pushback", "boundary", "boundaries", "stand up for"],
    skillIds: ["asrt.no", "asrt.boundaries", "diff.conflict"],
    context: "family",
  },
  {
    id: "feedback",
    keywords: ["feedback", "criticise", "criticize", "criticism", "appraisal", "performance review", "give notes"],
    skillIds: ["lead.constructive-feedback", "asrt.feedback", "diff.criticism"],
    context: "work",
  },
  {
    id: "meeting-new-people",
    keywords: ["meet new", "meeting new", "party", "mixer", "networking", "freshers", "orientation", "new people", "icebreaker", "first date", "date"],
    skillIds: ["conv.start", "conv.follow-up", "conf.joining"],
    context: "social",
  },
  {
    id: "group-discussion",
    keywords: ["group discussion", "seminar", "group project", "team meeting", "standup", "workshop", "book club", "debate", "meeting the new team", "new team", "team", "check-in", "catch up"],
    skillIds: ["grp.contributing", "grp.no-interrupt", "conf.groups"],
    context: "work",
  },
  {
    id: "leadership",
    keywords: ["lead", "leading", "chair", "chairing", "facilitate", "run the meeting", "debrief", "run a session"],
    skillIds: ["grp.facilitate", "grp.include", "lead.decisions"],
    context: "work",
  },
  {
    id: "online-communication",
    keywords: ["message", "text them", "dm", "email", "reply to", "linkedin message", "slack", "whatsapp", "comment"],
    skillIds: ["dig.messaging", "dig.tone", "conv.follow-up"],
    context: "online",
  },
  {
    id: "apology",
    keywords: ["apologise", "apologize", "apology", "say sorry", "make amends", "own up"],
    skillIds: ["diff.apologising", "emp.perspective", "diff.conflict"],
    context: "family",
  },
  {
    id: "reconnecting",
    keywords: ["catch up with", "reconnect", "reach out to", "get back in touch", "old friend"],
    skillIds: ["rel.contact", "conv.follow-up", "conv.open-questions"],
    context: "social",
  },
];

/**
 * Rooms keyed by a single telling word. Weaker than the situation patterns —
 * applied only when the pattern itself carries no context hint.
 */
const CONTEXT_HINTS: [TrainingContext, string[]][] = [
  ["work", ["work", "boss", "manager", "colleague", "client", "customer", "office", "job", "standup", "interview", "meeting", "professional", "linkedin"]],
  ["study", ["school", "class", "teacher", "professor", "lecture", "seminar", "university", "college", "exam", "viva", "homework", "assignment", "dorm", "flatmate", "course"]],
  ["family", ["mum", "dad", "mom", "parent", "parents", "brother", "sister", "family", "grandma", "grandpa", "aunt", "uncle", "cousin", "in-laws", "partner", "husband", "wife", "son", "daughter"]],
  ["social", ["friend", "friends", "party", "date", "dating", "drinks", "pub", "bar", "club", "social", "weekend", "birthday", "wedding", "hangout"]],
  ["strangers", ["stranger", "strangers", "new people", "never met", "first time meeting"]],
  ["online", ["online", "discord", "slack", "zoom", "teams", "video call", "voice call", "twitch", "gaming", "gamer"]],
];

export interface SituationAnalysis {
  /** Which patterns matched, strongest first. Empty means: ask the user. */
  matches: { pattern: SituationPattern; score: number }[];
  /** Skills worth preparing, strongest first. Empty when nothing matched. */
  skillIds: Id[];
  /** Room the words point at, or null to let the user pick. */
  context: TrainingContext | null;
}

/**
 * Classify a description the user typed. Deterministic: same words in, same plan
 * out, forever. Scores by how many keywords each pattern shares with the text.
 */
export function analyseDescription(description: string): SituationAnalysis {
  const text = " " + description.toLowerCase().replace(/[^a-z0-9' ]+/g, " ").replace(/\s+/g, " ").trim() + " ";
  const matches: { pattern: SituationPattern; score: number }[] = [];

  for (const pattern of SITUATION_PATTERNS) {
    let score = 0;
    for (const keyword of pattern.keywords) {
      if (text.includes(" " + keyword + " ")) {
        score += keyword.includes(" ") ? 2 : 1;
      }
    }
    if (score > 0) {
      matches.push({ pattern, score });
    }
  }
  matches.sort((a, b) => b.score - a.score || a.pattern.id.localeCompare(b.pattern.id));

  // Skills strongest-first, de-duplicated, validated against the catalogue.
  const skillIds: Id[] = [];
  for (const match of matches) {
    for (const skillId of match.pattern.skillIds) {
      if (!skillIds.includes(skillId) && getSkill(skillId)) skillIds.push(skillId);
    }
  }

  let context: TrainingContext | null = null;
  for (const match of matches) {
    if (match.pattern.context) {
      context = match.pattern.context;
      break;
    }
  }
  if (!context) {
    for (const [room, words] of CONTEXT_HINTS) {
      if (words.some((word) => text.includes(" " + word + " "))) {
        context = room;
        break;
      }
    }
  }

  return { matches, skillIds, context };
}

// ---------------------------------------------------------------------------
// When it happens. "Next Thursday" must mean the user's next Thursday.
// ---------------------------------------------------------------------------

/**
 * Parse a day mention into a local day stamp. Accepts:
 *   - explicit dates: "2026-10-15"
 *   - weekdays: "next tuesday", "on friday", "this saturday"
 *   - offsets: "tomorrow", "today", "in 3 days", "next week"
 *
 * Returns null when nothing parses — the UI then asks for a date rather than
 * guessing, because preparing for the wrong day is worse than asking.
 */
export function parseWhen(phrase: string, now: Date): string | null {
  const text = phrase.toLowerCase().trim();

  const iso = text.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;

  if (/\b(tomorrow|today|tonight)\b/.test(text)) {
    const d = new Date(now);
    d.setDate(d.getDate() + (text.includes("tomorrow") ? 1 : 0));
    return toLocalDate(d);
  }

  const inDays = text.match(/\bin (\d+|one|two|three|four|five|six|seven|ten) (day|days|week|weeks)\b/);
  if (inDays?.[1] && inDays[2]) {
    const count = wordToNumber(inDays[1]);
    const multiplier = inDays[2].startsWith("week") ? 7 : 1;
    const d = new Date(now);
    d.setDate(d.getDate() + count * multiplier);
    return toLocalDate(d);
  }

  const days = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
  const weekday = text.match(/\b(next|this|on)?\s*(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/);
  if (weekday?.[2]) {
    const target = days.indexOf(weekday[2]);
    const d = new Date(now);
    // Days ahead, in the user's own week. "This/next Thursday" said on a
    // Wednesday means tomorrow; said on a Thursday it means a week away.
    let delta = (target - d.getDay() + 7) % 7;
    if (delta === 0) delta = 7; // never "today": a weekday mention means the coming one
    if (weekday[1] === "next" && delta < 7) {
      // "Next Thursday" points into the following week even when this week's
      // Thursday is still ahead — otherwise "next" would be a no-op word.
      delta += delta <= 6 ? 7 : 0;
    }
    d.setDate(d.getDate() + delta);
    return toLocalDate(d);
  }

  if (/\bnext week\b/.test(text)) {
    const d = new Date(now);
    d.setDate(d.getDate() + 7);
    return toLocalDate(d);
  }

  return null;
}

function wordToNumber(word: string): number {
  const map: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, ten: 10 };
  if (map[word] !== undefined) return map[word];
  const parsed = Number.parseInt(word, 10);
  return Number.isFinite(parsed) ? parsed : 0;
}

/** Local-calendar day stamp, which is what "Thursday" means to the user. */
function toLocalDate(d: Date): string {
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/** Whole days between two local day stamps — negative when the day has passed. */
export function daysUntil(happensOn: string, today: string): number {
  const a = Date.parse(happensOn + "T00:00:00Z");
  const b = Date.parse(today + "T00:00:00Z");
  if (Number.isNaN(a) || Number.isNaN(b)) return 0;
  return Math.round((a - b) / 86_400_000);
}

// ---------------------------------------------------------------------------
// The preparation pathway.
// ---------------------------------------------------------------------------

/** How much runway the situation has, which sizes the whole plan. */
export type PrepUrgency = "imminent" | "soon" | "comfortable";

export function prepUrgency(days: number): PrepUrgency {
  if (days <= 1) return "imminent";
  if (days <= 4) return "soon";
  return "comfortable";
}

/** One step of preparation. Ordered; each has a concrete finish line. */
export interface PrepStep {
  id: string;
  /** What to do, in one imperative sentence. */
  title: string;
  /** Why this step, for this situation, for this user. */
  rationale: string;
  /** Rough minutes, so the plan is honest about its own cost. */
  minutes: number;
  /**
   * Deep link into the app where the step happens.
   *
   * Absent for steps that happen outside the app. The final step of a plan is
   * the real thing, and pointing that at a practice conversation would claim
   * the app can rehearse the thing the app exists to help you do for real.
   */
  href?: string;
}

export interface PrepFocusSkill {
  skill: Skill;
  /** Current mastery estimate, or null when the app has never measured it. */
  mastery: number | null;
  /** Why this skill is on the list, given the user's own numbers. */
  reason: string;
  /** Situations from the catalogue that rehearse this skill in this room. */
  rehearsal: { situationId: string; label: string; mission: string }[];
}

export interface PreparationPlan {
  situation: UpcomingSituation;
  urgency: PrepUrgency;
  /** Days until it happens; negative once it has passed. */
  daysAway: number;
  /** Skills to work, strongest-first, each with the user's own numbers. */
  focusSkills: PrepFocusSkill[];
  /** Ordered steps sized to the time available. */
  steps: PrepStep[];
  /** What "ready" means, in the user's own terms. */
  successDefinition: string;
}

/**
 * Build the pathway for a situation the user told us about.
 *
 * The plan is honest about two things the user already knows: that a skill they
 * have never practised will not be fixed by Thursday, and that the night before
 * is for one rehearsal, not a curriculum. Steps are chosen by what the user's
 * states actually say — an untrained skill earns its lesson; a trained-but-shaky
 * one earns a rehearsal; a strong one is named as an asset and left alone.
 */
export function buildPreparationPlan(input: {
  situation: UpcomingSituation;
  states: UserSkillState[];
  today: string;
}): PreparationPlan {
  const { situation, states, today } = input;
  const daysAway = daysUntil(situation.happensOn, today);
  const urgency = prepUrgency(daysAway);

  const focusSkills: PrepFocusSkill[] = situation.skillIds
    .map((skillId) => getSkill(skillId))
    .filter((skill): skill is Skill => Boolean(skill))
    .map((skill) => {
      const state = states.find((item) => item.skillId === skill.id);
      const mastery = state?.lastPractisedAt ? state.mastery : null;
      const behaviour = behaviourForSkill(skill.id);
      const rehearsal = SITUATIONS.filter(
        (s) => s.skillId === skill.id || (behaviour !== undefined && s.behaviour === behaviour),
      )
        .filter((s) => (s.contexts as readonly TrainingContext[]).includes(situation.context))
        .slice(0, 2)
        .map((s) => ({ situationId: s.id, label: s.label, mission: s.mission }));

      let reason: string;
      if (mastery === null) {
        reason = "Not practised yet — worth one lesson and one rehearsal before the real thing.";
      } else if (mastery < 0.45) {
        reason = `Currently around ${Math.round(mastery * 100)}% — shaky. A rehearsal here beats another lesson.`;
      } else {
        reason = `Around ${Math.round(mastery * 100)}% — treat as an asset for this situation, not a project.`;
      }
      return { skill, mastery, reason, rehearsal };
    });

  // A situation with no recognisable skills still deserves a plan: the general
  // path is the weakest conversation skills that fit the chosen room.
  const effectiveSkills =
    focusSkills.length > 0 ? focusSkills : fallbackSkills(states, situation.context);

  const steps: PrepStep[] = [];
  const urgencyLabel =
    urgency === "imminent" ? "one focused session" : urgency === "soon" ? "a short daily session" : "a steady plan";

  steps.push({
    id: "read-the-plan",
    title: "Read the plan and pick your one behaviour",
    rationale: `"${situation.description}" — the plan below is sized for ${urgencyLabel}. Choose the behaviour you most want to have used when it is over.`,
    minutes: 3,
    href: "/practise",
  });

  // Untrained skills earn their lesson; shaky ones a rehearsal; strong ones nothing.
  //
  // How many of those earn a step is a function of the runway. A fortnight out
  // can carry the whole pathway. Tomorrow cannot: the plan for an imminent
  // situation is deliberately the shortest useful one, because three lessons the
  // night before an event is theatre, and a user who is told to do it learns
  // that the product does not understand what is at stake.
  const maxSkillSteps = urgency === "comfortable" ? 4 : urgency === "soon" ? 2 : 1;
  let skillSteps = 0;

  for (const focus of effectiveSkills) {
    if (skillSteps >= maxSkillSteps) break;
    if (focus.mastery === null) {
      steps.push({
        id: `lesson-${focus.skill.id}`,
        title: `Lesson: ${focus.skill.name}`,
        rationale: `${focus.reason} The lesson is the fastest way to know what "doing it" actually means.`,
        minutes: 5,
        href: `/skills/${focus.skill.id}`,
      });
      skillSteps += 1;
    } else if (focus.mastery < 0.45) {
      const rehearsalSituation = focus.rehearsal[0];
      steps.push({
        id: `rehearse-${focus.skill.id}`,
        title: rehearsalSituation ? `Rehearse: ${rehearsalSituation.label}` : `Rehearse: ${focus.skill.name}`,
        rationale: rehearsalSituation
          ? `${focus.reason} "${rehearsalSituation.mission}" in the simulator first — one clean run beats three rushed ones.`
          : `${focus.reason} One simulator run at a difficulty you can mostly handle.`,
        minutes: 8,
        href: "/practise",
      });
      skillSteps += 1;
    } else {
      // A strength is named, but never spends one of the scarce pre-event slots.
      steps.push({
        id: `asset-${focus.skill.id}`,
        title: `Asset: ${focus.skill.name}`,
        rationale: `${focus.reason} No prep needed — listed so you walk in knowing your strengths.`,
        minutes: 0,
        href: `/skills/${focus.skill.id}`,
      });
    }
  }

  // When the runway was too short to cover every skill, say so rather than
  // letting the plan look complete.
  const unplanned = effectiveSkills.length - Math.min(effectiveSkills.length, maxSkillSteps);
  if (unplanned > 0) {
    steps.push({
      id: "out-of-time",
      title: `${unplanned} more skill${unplanned === 1 ? "" : "s"} this plan did not have room for`,
      rationale:
        "There is not enough time before this to prepare all of them, and pretending otherwise would not help. The one above is the best use of what you have. The rest still matter — they just belong to a quieter week.",
      minutes: 0,
      href: "/skills",
    });
  }

  // Anything imminent with a practised strength earns one full dress rehearsal.
  if (urgency === "imminent" && effectiveSkills.some((f) => f.mastery !== null && f.mastery >= 0.45)) {
    steps.push({
      id: "final-rehearsal",
      title: "One full rehearsal in the real room",
      rationale:
        "A run at the difficulty you expect, in the room it will happen in. Stop after one — over-rehearsing the night before adds nerves, not skill.",
      minutes: 10,
      href: "/practise",
    });
  }

  steps.push({
    id: "the-real-thing",
    title: "The real thing",
    rationale: `This is the test the training is for. Afterwards, record what you did — not how it felt — so the outcome counts as evidence for ${effectiveSkills
      .map((f) => f.skill.name)
      .join(", ")}.`,
    minutes: 0,
    // No link: this step happens in the room, not in the app.
  });

  const successDefinition =
    `You used ${effectiveSkills[0]?.skill.name ?? "your chosen behaviour"} in the moment, at least once, on purpose.` +
    " How they responded is recorded but is not the pass mark — doing the behaviour is.";

  return {
    situation: { ...situation },
    urgency,
    daysAway,
    focusSkills: effectiveSkills,
    steps,
    successDefinition,
  };
}

function fallbackSkills(states: UserSkillState[], context: TrainingContext): PrepFocusSkill[] {
  const candidates = skillsInDomain("conversation").filter((skill) => skill.contexts.includes(context));
  const scored = candidates
    .map((skill) => {
      const state = states.find((item) => item.skillId === skill.id);
      return { skill, mastery: state?.mastery ?? 0 };
    })
    .sort((a, b) => a.mastery - b.mastery);
  return scored.slice(0, 2).map(({ skill, mastery }) => ({
    skill,
    mastery: mastery > 0 ? mastery : null,
    reason: "No specific skill matched your words — this is the general-purpose path for the room you picked.",
    rehearsal: [],
  }));
}

/** All situations not yet resolved, soonest first — the ones to prepare for now. */
export function activeUpcoming(situations: UpcomingSituation[]): UpcomingSituation[] {
  return situations
    .filter((s) => !s.resolvedAt)
    .sort((a, b) => a.happensOn.localeCompare(b.happensOn) || a.id.localeCompare(b.id));
}

/** The one situation worth surfacing on Today, if any. */
export function nextUpcoming(situations: UpcomingSituation[]): UpcomingSituation | null {
  return activeUpcoming(situations)[0] ?? null;
}
