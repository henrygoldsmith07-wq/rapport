# Rapport — randomised controlled trial protocol

**Status: designed and implemented, not running.** The analysis code exists
(`src/domain/study.ts` — `randomiseGroup`, `analyseCohort`, `analyseRCT`, and
the `RCT_PROTOCOL` constants below), but the product has no enrolment, no
consent flow, no timepoint capture, no active-control arm, no held-out
scenario set, and no report surface. `randomiseGroup` is called from nowhere in
`src/`; the only importer of `study.ts` is `tests/study.test.ts`.

This document is therefore a specification, not a description of something
happening. Do not read it as evidence that the trial is underway.

**Version.** 2.0 (supersedes the single-arm prospective cohort, which is
retained as a pilot for power estimation only).

**Hypothesis.** Participants trained with Rapport's adaptive ten-factor
recommender will show significantly greater improvement in independently-rated
target communication behaviours than participants using a simple spaced-practice
control, over an identical 12-week assessment schedule.

## 1. Design

Two-arm randomised controlled trial with an active control, 1:1 allocation
ratio, blinded external raters.

| Window | Assessments (both arms) |
|---|---|
| Week 0 (baseline) | simulated scenarios incl. held-out set; real-world challenge log starts; confidence self-report; blinded external ratings |
| Weeks 1–8 | training; weekly practice telemetry |
| Week 4 | intermediate assessment |
| Week 8 (post) | full repeat incl. **unseen** transfer scenarios |
| Week 12 (retention) | full repeat, no training weeks 9–12 |

## 2. Arms

### 2a. Rapport (treatment)

Full adaptive recommender: ten-factor daily focus selection (goals,
prerequisites, weakness, spacing, challenge fit, confidence gap, context,
momentum, variety, fatigue), scenario difficulty adaptation, assist-level decay,
real-world mission lifecycle with staged outcome ladder and delayed follow-up.

### 2b. Active control

Simple spaced practice: always practise the **lowest-retention due skill**
(`retentionEstimate` lowest among attempted skills). Same session length, same
assessment schedule, same challenge log, same real-world missions. No adaptive
factors, no difficulty adaptation, no assist-level decay.

The control is **active**, not waitlist: it controls for time-on-task,
expectation (both arms see the same UI shell) and simple rehearsal effects.

## 3. Primary outcome

Between-arm difference in target-behaviour improvement percentage points at
week 8 (blinded external ratings, baseline-adjusted), computed by
`analyseRCT()`.

**Minimum effect worth detecting:** 5 percentage points on the primary outcome.
Below this, the ten-factor engine does not justify its complexity over
"practise your weakest due skill."

## 4. Secondary outcomes

Measured per arm and reported as between-arm differences:

- retention % (share of week-8 gain present at week 12)
- unseen-scenario transfer gain (pp)
- real-world challenge success rate
- confidence gain (points)
- challenge adherence (% of active participant-weeks with ≥1 logged real-world challenge)
- hints-per-scenario slope (negative = growing independence)
- median weekly practice minutes
- dropout rate per arm

Exploratory (not powered, reported descriptively): drill-dependency slope,
max tolerated difficulty delta, per-skill breakdowns, calibration by elapsed
gap.

## 5. Randomisation

1:1 allocation via deterministic hash (`randomiseGroup(participantId)`).
Assignment is irreversible once generated; study administrators cannot
re-randomise. Allocation is concealed until after baseline assessment is
complete.

## 6. Exclusion criteria

- Age < 18.
- Unable to give informed consent in the study language.
- Prior participation in any Rapport evaluation study.
- Does not own or have regular access to a supported mobile device.

Participants who withdraw have their data retained up to their `withdrewAtWeek`
and are included in intention-to-treat analyses.

## 7. Dropout and missing data

- Dropouts remain in enrolment and adherence denominators via `withdrewAtWeek`.
- Missing timepoint assessments are excluded from per-metric denominators;
  they do not contribute to means, ECE or Brier scores.
- No imputation. A missing score is a gap in the report, not a number.
- Attrition difference between arms is reported as a secondary outcome.

## 8. Rater blinding

External raters are independent contractors who see only transcript text.
They are not told: which condition produced the transcript, which timepoint
it came from, whether it is from the same participant as another transcript
they rated, or what the system scored it. Raters who guess condition are not
excluded but their guess is recorded for post-hoc blinding-integrity analysis.

## 9. Evaluator version

All scoring uses the deterministic evaluator at `SCORING_MODEL_VERSION` frozen
at enrolment close. If the evaluator changes mid-study, both arms' transcripts
are re-scored under the new version and the change is documented in a protocol
amendment.

## 10. Scenario set

Training scenarios are drawn from the standard 26-scenario set. Transfer
assessment uses held-out scenarios not seen during training. The held-out set
is identical across both arms and across all timepoints.

## 11. Analysis method

Per-arm outcomes are computed by `analyseCohort()` on each group's records.
Between-arm differences are computed by `analyseRCT()`, which reports absolute
differences with bootstrap 95% confidence intervals (3000 resamples, seeded).
The primary comparison is target-behaviour improvement pp difference
(Rapport − Control). Significance is declared when the 95% CI excludes zero
and the point estimate exceeds the minimum detectable effect (+5pp).

## 12. Sample-size calculation

To detect a 5pp between-arm difference with 80% power at α = 0.05 assuming a
pooled SD of ~10pp requires approximately n = 63 per arm (nQuery-style normal
approximation). Accounting for ~25% attrition over 12 weeks, target enrolment
is 160 participants (80 per arm). The previous RECOMMENDED_PARTICIPANTS = 100
was a single-arm figure and is superseded.

## 13. Study end

The study ends when either:
- all enrolled participants have completed or withdrawn from the week-12
  assessment, or
- 16 weeks have elapsed since the last participant's baseline.

No interim analyses are planned; unblinding occurs only after the database is
locked.

## 14. Exploratory analyses

The following are explicitly exploratory and must be labelled as such in any
output: per-skill breakdowns beyond the primary behaviour, calibration by
elapsed-gap bucket, hint-dependency slopes, difficulty tolerance deltas,
subgroup analyses by baseline severity or demographic variables, and any
comparison involving fewer than MIN_PARTICIPANTS_FOR_CLAIM participants per arm.

## 15. Simplification clause

If the primary outcome shows no significant difference between arms (CI spans
zero or the point estimate is ≤0), the pre-registered recommendation is to
**simplify the recommender** to the control-arm policy ("practise your weakest
due skill") until evidence supports restoring complexity. This is not a
failure of the research — it is the research doing its job.
