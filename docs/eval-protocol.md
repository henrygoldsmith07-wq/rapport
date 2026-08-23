# Rapport — prospective real-conversation study protocol

**Hypothesis.** Rapport's philosophy — success is needing the app less over
time — is falsifiable: after an 8-week training block, independently-rated
communication behaviour should improve on baseline, gains should persist at a
week-12 retention window, and simulator dependence (hints per scenario) should
decline.

**Design.** Single-arm prospective cohort (randomised waitlist control is the
v2 upgrade). Recommended N=100; no headline claim below 30 completed week-12
assessments (`MIN_PARTICIPANTS_FOR_CLAIM`).

| Window | Assessments |
|---|---|
| Week 0 (baseline) | simulated scenarios incl. held-out set, real-world challenge log starts, confidence self-report, blinded external ratings of target behaviours |
| Weeks 1–8 | Rapport training; weekly practice telemetry (minutes, drills started, drills needing hints) |
| Week 4 | intermediate assessment |
| Week 8 (post) | full repeat incl. **unseen** transfer scenarios |
| Week 12 (retention) | full repeat, no training in weeks 9–12 |

## Measured outcomes (`analyseCohort()`)

- target-behaviour improvement % (blinded external ratings, averaged per rater)
- retention % = share of post-gain present at week 12
- unseen-scenario transfer gain (success rate delta)
- real-world challenge success rate (weeks 1–8)
- confidence gain (points)
- hints-per-scenario weekly slope (negative ⇒ growing independence)
- max tolerated difficulty delta
- median weekly practice minutes; challenge adherence across active weeks
- drill-dependency slope (drills-needing-hints share over time)

## Integrity rules

- `headlineClaim()` returns **null** until ≥30 retained participants supply
  both post and retention ratings — the module cannot be coaxed into a claim.
- External raters are independent and blinded to timepoint ordering.
- Dropouts remain in enrolment/adherence denominators via `withdrewAtWeek`.
- All numbers describe this study's participants; no clinical or diagnostic
  framing.
