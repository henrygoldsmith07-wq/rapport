import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { countActivity, difficultyTrends } from "@/domain/progress";
import { GettingEasierCard } from "@/app/progress/page";
import type { DifficultyTrend } from "@/domain/progress";
import type { DomainEvent } from "@/domain/events";
import type { ChallengeAttempt, ChallengeOutcome } from "@/domain/types";

// ---------------------------------------------------------------------------
// The Progress screen's "Real situations" tab.
//
// Three claims it used to make that the code did not support:
//
//   1. "Real-world attempts" counted check-ins the user answered "no" to —
//      moments they had just told the app they did not have.
//   2. The "Getting easier?" trend mixed in moments that never happened: the
//      store records a 1-5 rating for every check-in, including the ones where
//      the situation never arose, and nothing filtered those out.
//   3. The card's copy described something the code does not do — it grouped by
//      skill (across different situations), it needed four attempts rather than
//      two, and it rendered trends that had got *harder* under a heading that
//      asks whether things are getting easier.
//
// The product's own rule is that a moment that never happened is silence, not
// a failed attempt. Silence must not be counted here either.
// ---------------------------------------------------------------------------

const NOW = "2026-03-20T09:00:00.000Z";
const at = (daysAgo: number) => new Date(Date.parse(NOW) - daysAgo * 86_400_000).toISOString();

/** A logged real-world check-in, as the store writes it to the event log. */
function challengeEvent(outcome: "yes" | "partly" | "no"): DomainEvent {
  return {
    kind: "challenge-attempted",
    at: at(1),
    attemptId: `a.${outcome}`,
    skillId: "conf.groups",
    outcome,
    difficulty: 3,
    performance: 0.6,
    reliability: 0.8,
  };
}

/** A challenge attempt, with the rating the user gave it. */
function attempt(
  outcome: ChallengeOutcome,
  daysAgo: number,
  perceived: number,
  skillId = "conf.groups",
): ChallengeAttempt {
  return {
    id: `a.${outcome}.${daysAgo}.${skillId}`,
    userId: "u",
    challengeId: `ch.${skillId}`,
    challenge: {
      id: `ch.${skillId}`,
      skillId,
      difficulty: 3,
      objective: "Do the thing.",
      context: "Anywhere.",
      completionCriteria: ["You did it"],
      reflectionPrompt: "How was it?",
      contexts: ["work"],
    },
    assignedAt: at(daysAgo),
    completedAt: at(daysAgo),
    outcome,
    perceivedDifficulty: perceived,
  };
}

describe("real-world attempts", () => {
  it("does not count a check-in the user answered 'no' to as an attempt", () => {
    // The lie: one "I did not do it" reported to the user as one real-world
    // attempt, in the headline number of the tab.
    expect(countActivity([challengeEvent("no")]).challengesAttempted).toBe(0);
  });

  it("still counts the attempts that happened", () => {
    expect(countActivity([challengeEvent("yes")]).challengesAttempted).toBe(1);
    // "Partly" is a moment that happened — the user was in the conversation.
    expect(countActivity([challengeEvent("partly")]).challengesAttempted).toBe(1);
  });

  it("keeps the logged check-in in the record", () => {
    // Silence is not discarded: the check-in is still activity, it just is not
    // an attempt.
    expect(countActivity([challengeEvent("no")]).challengesLogged).toBe(1);
  });
});

describe("difficulty trends", () => {
  it("does not let a moment that never happened into the trend", () => {
    // Two moments that never arose, rated 5/5, and two that did, rated 1/5.
    // Used to read as a four-point improvement produced by two non-events.
    const attempts = [
      attempt("no-opportunity", 20, 5),
      attempt("no-opportunity", 16, 5),
      attempt("yes", 8, 1),
      attempt("yes", 4, 1),
    ];
    expect(difficultyTrends(attempts)).toEqual([]);
  });

  it("does not let a check-in the user answered 'no' to into the trend", () => {
    const attempts = [attempt("no", 20, 5), attempt("no", 16, 5), attempt("yes", 8, 1), attempt("yes", 4, 1)];
    expect(difficultyTrends(attempts)).toEqual([]);
  });

  it("still reports a trend built from attempts that happened", () => {
    const attempts = [attempt("yes", 20, 5), attempt("yes", 16, 5), attempt("yes", 8, 1), attempt("yes", 4, 1)];
    const [trend] = difficultyTrends(attempts);
    expect(trend?.samples).toBe(4);
    expect(trend?.earlierAverage).toBe(5);
    expect(trend?.recentAverage).toBe(1);
  });
});

describe("the 'Getting easier?' card", () => {
  it("does not render a trend whose recentAverage is higher than its earlierAverage", () => {
    expect(typeof GettingEasierCard).toBe("function");

    const harder: DifficultyTrend = {
      skillId: "conf.groups",
      name: "Groups",
      earlierAverage: 1,
      recentAverage: 5,
      samples: 4,
      statement: "Groups challenges that averaged 1.0/5 now average 5.0/5 (4 attempts).",
    };
    const easier: DifficultyTrend = {
      skillId: "conf.start",
      name: "Starting",
      earlierAverage: 5,
      recentAverage: 3,
      samples: 4,
      statement: "Starting challenges that averaged 5.0/5 now average 3.0/5 (4 attempts).",
    };

    const html = renderToStaticMarkup(createElement(GettingEasierCard, { trends: [harder, easier] }));
    expect(html.includes("now average 5.0/5")).toBe(false);
    expect(html.includes("now average 3.0/5")).toBe(true);
  });
});

describe("the card's copy", () => {
  // Normalised because the checkout is CRLF on Windows.
  const source = readFileSync(join(process.cwd(), "src", "app", "progress", "page.tsx"), "utf8").replace(
    /\r\n/g,
    "\n",
  );

  it("does not claim the trend groups by situation", () => {
    // The trend groups by skill and aggregates across situationIds.
    expect(source.includes("Whether the same situations are feeling less effortful")).toBe(false);
  });

  it("states the number of attempts a trend actually needs", () => {
    expect(source.includes("Two attempts in different situations would start one")).toBe(false);
    expect(source.includes("Four attempts of the same skill")).toBe(true);
  });
});
