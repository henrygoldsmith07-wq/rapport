import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { LESSONS } from "@/domain/lessons";
import { route } from "@/domain/coach";
import { initialSkillState } from "@/domain/mastery";
import { MILESTONES } from "@/domain/gamification";

// ---------------------------------------------------------------------------
// Claims discipline.
//
// Rapport may say "you did this", "the app measured this", and "this is an
// estimate". It may not say "this is how people work" without a source it can
// point at, and it must never imply its own evaluator has been validated.
//
// These tests exist because the failure mode is quiet: a sentence drifts from
// "in your data" to "in general", nothing breaks, and the product starts making
// claims it cannot support. A test is the only thing that notices.
// ---------------------------------------------------------------------------

const SRC = join(process.cwd(), "src");

/**
 * Read the source tree once. The original test re-read every file for every
 * banned pattern, so it did the same ~2 MB of disk I/O a dozen times and could
 * time out on a slow machine. The assertions below are unchanged.
 */
const SOURCE = sourceFiles(SRC).map((file) => ({
  name: file.slice(SRC.length + 1),
  lines: readFileSync(file, "utf8").split("\n"),
}));

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      sourceFiles(full, out);
    } else if (entry.endsWith(".ts") || entry.endsWith(".tsx")) {
      out.push(full);
    }
  }
  return out;
}

/**
 * Phrases that assert an established external fact.
 *
 * Deliberately narrow: ordinary hedging ("this usually works", "you may find")
 * is the product's voice and is fine. What is banned is appealing to science the
 * app cannot see.
 */
const UNSUPPORTED: { pattern: RegExp; why: string }[] = [
  { pattern: /research (?:shows|has shown|finds)/i, why: "appeals to unnamed research" },
  { pattern: /studies (?:show|have shown|suggest)/i, why: "appeals to unnamed studies" },
  { pattern: /evidence (?:shows|suggests) that/i, why: "appeals to unnamed evidence" },
  { pattern: /it is (?:scientifically )?(?:proven|well established)/i, why: "claims proof" },
  { pattern: /experts (?:say|agree|recommend)/i, why: "appeals to unnamed experts" },
  { pattern: /(?:psychology|psychologists) (?:shows?|says?)/i, why: "appeals to a discipline" },
  { pattern: /the literature (?:shows|suggests)/i, why: "appeals to unnamed literature" },
  { pattern: /we know that/i, why: "asserts knowledge the app does not have" },
  { pattern: /it is a known fact/i, why: "asserts a known fact" },
  {
    pattern: /does not speed (?:anything|it) up/i,
    why: "claims a dose-response the app's model cannot evidence",
  },
  {
    pattern: /gets you here/i,
    why: "claims a dose-response the app's model cannot evidence",
  },
  {
    pattern: /roughly \d+ sessions a week/i,
    why: "states a dose-response as a finding",
  },
];

describe("no unsupported empirical claims", () => {
  it("finds source files to scan", () => {
    expect(SOURCE.length).toBeGreaterThan(20);
  });

  for (const { pattern, why } of UNSUPPORTED) {
    it("rejects copy that " + why + ": " + pattern.source, () => {
      const offenders: string[] = [];
      for (const { name, lines } of SOURCE) {
        lines.forEach((line, index) => {
          if (!pattern.test(line)) return;
          // This very file, and eslint directives, are allowed to mention them.
          if (/eslint-disable|UNSUPPORTED|Claims discipline/.test(line)) return;
          offenders.push(name + ":" + String(index + 1) + ": " + line.trim().slice(0, 90));
        });
      }
      expect(offenders, offenders.join("\n")).toEqual([]);
    });
  }
});

describe("user-facing copy does not leak internal identifiers", () => {
  it("does not show a raw training-context id to the user", () => {
    // "strangers" is the internal id for the room the product labels "New
    // people". A user who reads "Most useful in: work, study, social, family,
    // strangers, online" is reading a database key, not a description of their
    // own life, and the product labels every one of these rooms properly
    // everywhere else.
    const offenders: string[] = [];
    for (const { name, lines } of SOURCE) {
      lines.forEach((line, index) => {
        if (!/contexts\.join\(/.test(line)) return;
        if (/CONTEXT_LABEL|TRAINING_CONTEXT_LABELS|label/.test(line)) return;
        offenders.push(name + ":" + String(index + 1) + ": " + line.trim().slice(0, 90));
      });
    }
    expect(offenders, offenders.join("\n")).toEqual([]);
  });
});

describe("destructive actions describe what they delete", () => {
  it("does not promise that donated research data survives a backup restore", () => {
    // Restoring clears the meta store, which is where the corpus and its
    // consent record live. The old copy promised the opposite.
    const settings = readFileSync(join(SRC, "app/settings/page.tsx"), "utf8");
    expect(settings).not.toMatch(/Research benchmark data stays separate/);
    expect(settings).toMatch(/including donated research data/);
  });
});

describe("milestones describe what they count", () => {
  it("does not attach an outcome conclusion to a bare counter", () => {
    for (const milestone of MILESTONES) {
      // A milestone fires on a threshold. An assertion that the threshold means
      // something is a claim the count cannot support. Wording that explicitly
      // disclaims the inference ("whether these have transferred is a separate
      // question") is the opposite failure and is allowed.
      const disclaims = /separate question|not .{0,20}claim|cannot tell/i.test(milestone.description);
      if (disclaims) continue;
      expect(
        /transfer|improv|effect|better|works|results/i.test(milestone.description),
        '"' + milestone.key + '" claims more than its counter: ' + milestone.description,
      ).toBe(false);
    }
  });

  it("names a count rather than a threshold Rapport cannot evidence", () => {
    const twenty = MILESTONES.find((item) => item.key === "twenty-real-world");
    expect(twenty?.description).toContain("Twenty real-world attempts");
    expect(twenty?.description).not.toMatch(/usually|typically|where transfer/);
  });
});

describe("lesson sources are cited literature, not app measurements", () => {
  it("states what each source supports", () => {
    for (const lesson of LESSONS) {
      for (const source of lesson.sources) {
        expect(source.claim.length, lesson.id + ": " + source.citation).toBeGreaterThan(20);
        expect(source.strength, lesson.id + ": " + source.citation).toMatch(
          /^(strong|moderate|weak|practitioner-consensus)$/,
        );
      }
    }
  });

  it("cites a named work or drops to practitioner consensus", () => {
    // A source with no author and no link is a source Rapport made up.
    for (const lesson of LESSONS) {
      for (const source of lesson.sources) {
        const looksLikeALiteratureReference =
          /\(\d{4}\)|et al|Journal|Psychology|\bJPSP\b/i.test(source.citation) || Boolean(source.url);
        expect(
          looksLikeALiteratureReference || source.strength === "practitioner-consensus",
          lesson.id + ': "' + source.citation + '" cites no identifiable work.',
        ).toBe(true);
      }
    }
  });
});

describe("coaching diagnoses are hedged", () => {
  const states = [
    initialSkillState("local", "conv.follow-up", "2026-01-01T00:00:00.000Z"),
    initialSkillState("local", "conf.initiative", "2026-01-01T00:00:00.000Z"),
    initialSkillState("local", "asrt.no", "2026-01-01T00:00:00.000Z"),
    initialSkillState("local", "nv.vocal-clarity", "2026-01-01T00:00:00.000Z"),
    initialSkillState("local", "emp.perspective", "2026-01-01T00:00:00.000Z"),
    initialSkillState("local", "conv.balance", "2026-01-01T00:00:00.000Z"),
    initialSkillState("local", "rel.contact", "2026-01-01T00:00:00.000Z"),
    initialSkillState("local", "asrt.feedback", "2026-01-01T00:00:00.000Z"),
    initialSkillState("local", "diff.conflict", "2026-01-01T00:00:00.000Z"),
  ];

  const QUESTIONS = [
    "conversations stall and I never know what to say",
    "I cannot start talking to people",
    "I ask question after question",
    "I over-talk and never land the point",
    "I cannot say no",
    "I wait and wait to speak up in meetings",
    "I cannot get into a group conversation",
    "people keep talking over me",
    "I freeze when people are watching",
    "I want friends but nothing happens",
    "I never message anyone first",
    "arguments always get nasty",
    "when I get criticised I get defensive",
    "people do not take my advice",
    "people misunderstand my messages",
    "I was told to make more eye contact",
    "I speak too fast",
    "I was given feedback that was unfair",
    "meetings never reach a decision",
    "I apologise and then explain myself",
  ];

  const routed = QUESTIONS.map((question) => ({ question, result: route(question, states) })).filter(
    (entry) => entry.result.kind === "routed",
  );

  it("routes enough of the probe set to be worth checking", () => {
    expect(routed.length).toBeGreaterThanOrEqual(QUESTIONS.length - 2);
  });

  it("never states an absolute about people", () => {
    for (const { question, result } of routed) {
      const diagnosis = result.kind === "routed" ? result.routing.diagnosis : "";
      expect(diagnosis.length, question).toBeGreaterThan(0);
      expect(
        /people (?:always|never)|everyone (?:always|never)/i.test(diagnosis),
        '"' + question + '" -> ' + diagnosis,
      ).toBe(false);
    }
  });

  it("keeps the diagnosis hedged rather than asserting a settled cause", () => {
    for (const { question, result } of routed) {
      const diagnosis = result.kind === "routed" ? result.routing.diagnosis : "";
      // "This is a habit problem" asserts a cause. "This is often..." or
      // "... when you ..." is a reading the user can check against their own life.
      const assertsCause = /\b(?:this|that|it) is (?:a|an|usually|typically)\b/i.test(diagnosis);
      const readsAsPossibility = /\b(?:often|may|might|tends?|when|because the)\b/i.test(diagnosis);
      expect(
        !assertsCause || readsAsPossibility,
        '"' + question + '" asserts a cause: ' + diagnosis,
      ).toBe(true);
    }
  });
});
