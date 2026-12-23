import { describe, expect, it } from "vitest";
import { generateInsights } from "@/domain/analytics";
import { buildContext } from "@/domain/gamification";
import { consistency, realWorldFrequency } from "@/domain/progress";
import { localDateFrom } from "@/domain/scheduling";
import { challengeReminder, overpracticeStatus } from "@/domain/training";
import { initialSkillState } from "@/domain/mastery";
import type { DomainEvent } from "@/domain/events";
import type { ChallengeAttempt } from "@/domain/types";

// ---------------------------------------------------------------------------
// Calendar regressions.
//
// Every "which day was that" question has to be answered in the user's own
// calendar. Slicing an instant at characters 0-10 answers it in Greenwich's,
// which silently misfiles an evening practice session for anyone not at offset
// zero — it lands on tomorrow, drops out of the streak, and moves a real-world
// attempt into the wrong week.
//
// The cases below are all real user moments: a 22:30 practice session, a
// challenge assigned just after midnight, a postpone that must land on
// "tomorrow" locally rather than on the UTC date.
// ---------------------------------------------------------------------------

/** 22:30 in UTC-5 is 03:30 the next UTC day. */
const EVENING_NYC = "2026-08-19T22:30:00.000Z";
/** 00:30 in UTC+13 is 11:30 the previous UTC day. */
const AFTERNOON_AUCKLAND = "2026-08-19T11:30:00.000Z"; // 00:30 on the 20th local

const NEW_YORK_OFFSET = 300; // Date#getTimezoneOffset convention: minutes west.
const AUCKLAND_OFFSET = -780;

function event(at: string, overrides: Partial<DomainEvent> = {}): DomainEvent {
  return { kind: "lesson-read", at, lessonId: "lesson.1", skillId: "conv.follow-up", ...overrides } as DomainEvent;
}

describe("localDateFrom", () => {
  it("moves an evening instant forward for a western offset", () => {
    expect(localDateFrom(EVENING_NYC, NEW_YORK_OFFSET)).toBe("2026-08-19");
  });

  it("moves an after-midnight instant back for an eastern offset", () => {
    // 11:30Z on the 19th is 00:30 on the 20th in UTC+13.
    expect(localDateFrom(AFTERNOON_AUCKLAND, AUCKLAND_OFFSET)).toBe("2026-08-20");
  });

  it("leaves a midday instant alone at offset zero", () => {
    expect(localDateFrom("2026-08-19T12:00:00.000Z", 0)).toBe("2026-08-19");
  });
});

describe("consistency near midnight", () => {
  it("keeps a late evening practice on the day it happened", () => {
    const events = [event(EVENING_NYC)];
    const utc = consistency(events, EVENING_NYC, 28, 0);
    const local = consistency(events, EVENING_NYC, 28, NEW_YORK_OFFSET);
    // Under the UTC day it belongs to the 19th; in New York it belongs to the
    // 19th as well, because it is still the evening of the 18th->19th...
    expect(local.activeDays).toBe(1);
    expect(utc.activeDays).toBe(1);
    expect(local.currentStreak).toBe(1);
  });

  it("files a late-night session on the night it happened, not the next day", () => {
    // 02:00Z on the 19th is 21:00 on the 18th in New York; 22:30Z on the 19th is
    // 17:30 on the 19th. Two evenings, two New York days — but both instants sit
    // on the same UTC date, so a UTC reading collapses them into one day.
    const events = [event("2026-08-19T02:00:00.000Z"), event("2026-08-19T22:30:00.000Z")];
    const lateEvening = "2026-08-20T03:00:00.000Z"; // 23:00 on the 19th in New York

    const newYork = consistency(events, lateEvening, 28, NEW_YORK_OFFSET);
    expect(newYork.activeDays).toBe(2);
    expect(newYork.currentStreak).toBe(2);

    expect(consistency(events, lateEvening, 28, 0).activeDays).toBe(1);
  });

  it("counts two sessions on two local days as two active days", () => {
    const events = [event("2026-08-18T22:30:00.000Z"), event("2026-08-19T22:30:00.000Z")];
    const newYork = consistency(events, "2026-08-19T23:00:00.000Z", 28, NEW_YORK_OFFSET);
    expect(newYork.activeDays).toBe(2);
    expect(newYork.currentStreak).toBe(2);
  });
});

describe("active-day milestones follow the local calendar", () => {
  it("does not count a late session as an extra active day", () => {
    // Two sessions either side of the New York midnight boundary.
    const events = [
      event("2026-08-19T03:00:00.000Z"), // 23:00 on the 18th, New York
      event("2026-08-19T22:30:00.000Z"), // 17:30 on the 19th, New York
    ];
    const local = buildContext([], events, NEW_YORK_OFFSET);
    expect(local.activeDays).toBe(2);

    // Read as UTC days both also fall on the 19th, collapsing to one.
    const utc = buildContext([], events, 0);
    expect(utc.activeDays).toBe(1);
  });
});

describe("real-world frequency window", () => {
  const attempt = (assignedAt: string): ChallengeAttempt => ({
    id: "attempt.1",
    userId: "u",
    challengeId: "c.1",
    challenge: {
      id: "c.1",
      skillId: "conv.follow-up",
      difficulty: 2,
      objective: "Ask one follow-up question.",
      context: "In a conversation.",
      completionCriteria: ["You asked a follow-up."],
      reflectionPrompt: "How did it go?",
      contexts: ["work"],
    },
    assignedAt,
    completedAt: assignedAt,
    outcome: "yes",
  });

  it("keeps a just-after-midnight assignment inside the window", () => {
    // Assigned 00:30 on the 20th in UTC+13 (11:30Z on the 19th). Measured on
    // the 21st in Auckland it is one day old and still inside a one-day window;
    // read in UTC it is two days old and drops out. The user loses a real-world
    // attempt off the end of the window purely because of where they live.
    const attempts = [attempt(AFTERNOON_AUCKLAND)];
    const now = "2026-08-21T02:00:00.000Z"; // 15:00 on the 21st in UTC+13

    const local = realWorldFrequency(attempts, now, 1, AUCKLAND_OFFSET);
 expect(local.attempts).toBe(1);

    const utc = realWorldFrequency(attempts, now, 1, 0);
    expect(utc.attempts).toBe(0);
  });

  it("counts an in-window attempt the same whichever calendar is used", () => {
    const attempts = [attempt("2026-08-20T12:00:00.000Z")];
    const now = "2026-08-21T12:00:00.000Z";
    expect(realWorldFrequency(attempts, now, 28, AUCKLAND_OFFSET).attempts).toBe(1);
    expect(realWorldFrequency(attempts, now, 28, 0).attempts).toBe(1);
  });
});

describe("practice-rhythm insight", () => {
  it("stays below the sample floor rather than reporting a UTC-shaped rhythm", () => {
    const events = [event(EVENING_NYC), event(EVENING_NYC)];
    const result = generateInsights({
      userId: "u",
      states: [],
      previousStates: [],
      attempts: [],
      events,
      now: EVENING_NYC,
      timezoneOffsetMinutes: NEW_YORK_OFFSET,
    });
    // Two events is one local day, which is under MIN_SAMPLES.
    expect(result.some((item) => item.id.startsWith("insight.rhythm."))).toBe(false);
  });

  it("reports a rhythm once there are enough distinct local days", () => {
    // Four Sundays, each late evening so the UTC date and the local date differ.
    const events = [
      event("2026-08-02T22:30:00.000Z"),
      event("2026-08-09T22:30:00.000Z"),
      event("2026-08-16T22:30:00.000Z"),
      event("2026-08-23T22:30:00.000Z"),
    ];
    const insight = generateInsights({
      userId: "u",
      states: [],
      previousStates: [],
      attempts: [],
      events,
      now: "2026-08-23T23:00:00.000Z",
      timezoneOffsetMinutes: NEW_YORK_OFFSET,
    }).find((item) => item.id.startsWith("insight.rhythm."));
    expect(insight).toBeDefined();
    expect(insight?.observation).toContain("Sunday");
  });
});

describe("overpractice window", () => {
  it("counts focuses in the user's own week", () => {
    // Three focuses on the local 19th, one on the local 18th.
    const focusHistory = [
      { skillId: "conv.follow-up", date: "2026-08-19" },
      { skillId: "conv.follow-up", date: "2026-08-19" },
      { skillId: "conv.follow-up", date: "2026-08-19" },
    ];
    const status = overpracticeStatus(
      "conv.follow-up",
      focusHistory,
      "2026-08-19T23:00:00.000Z",
      NEW_YORK_OFFSET,
    );
    expect(status.count).toBe(3);
    expect(status.isOverpractised).toBe(true);
  });

  it("drops focuses that fell out of the local window", () => {
    const focusHistory = [
      { skillId: "conv.follow-up", date: "2026-08-10" },
      { skillId: "conv.follow-up", date: "2026-08-10" },
      { skillId: "conv.follow-up", date: "2026-08-10" },
    ];
    const status = overpracticeStatus(
      "conv.follow-up",
      focusHistory,
      "2026-08-19T23:00:00.000Z",
      NEW_YORK_OFFSET,
    );
    expect(status.count).toBe(0);
    expect(status.isOverpractised).toBe(false);
  });
});

describe("challenge postponement", () => {
  const attempt: ChallengeAttempt = {
    id: "attempt.1",
    userId: "u",
    challengeId: "c.1",
    challenge: {
      id: "c.1",
      skillId: "conv.follow-up",
      difficulty: 2,
      objective: "Ask one follow-up question.",
      context: "In a conversation.",
      completionCriteria: ["You asked a follow-up."],
      reflectionPrompt: "How did it go?",
      contexts: ["work"],
    },
    assignedAt: "2026-08-19T12:00:00.000Z",
    postponedUntil: "2026-08-20",
  };

  it("treats a postponement as still pending on the evening of its due day", () => {
    // 03:00Z on the 20th is 23:00 on the 19th in New York. Read in UTC the due
    // date has arrived, so the mission is pushed back at the user; read on their
    // own calendar the due day is still tomorrow and the postponement holds.
    const now = "2026-08-20T03:00:00.000Z";
    expect(challengeReminder(attempt, now, NEW_YORK_OFFSET).due).toBe(false);
    expect(challengeReminder(attempt, now, 0).due).toBe(true);
  });

  it("brings a mission back once the local due day has passed", () => {
    // 23:00 in New York on the 20th, i.e. the due day has genuinely gone.
    const now = "2026-08-21T03:00:00.000Z";
    expect(challengeReminder(attempt, now, NEW_YORK_OFFSET).due).toBe(true);
  });
});

describe("states carry their own local day", () => {
  it("keeps a late practice session on the user's own date", () => {
    const state = initialSkillState("u", "conv.follow-up", EVENING_NYC);
    expect(state.updatedAt).toBe(EVENING_NYC);
    expect(localDateFrom(state.updatedAt, NEW_YORK_OFFSET)).toBe("2026-08-19");
    expect(localDateFrom(state.updatedAt, 0)).toBe("2026-08-19");
    expect(localDateFrom(state.updatedAt, AUCKLAND_OFFSET)).toBe("2026-08-20");
  });
});
