---
requirements:
  - id: AC0077
    status: active
    statement: Timed-out mutants are counted apart from killed ones from the mutation report to the record summary, and the checks analysis must explain each line where mutants timed out.
    scenarios:
      - '[AC0077.1] The verification summary counts killed, timed-out, surviving and unproved mutants apart, and the counts add up to the total.'
      - '[AC0077.2] The verification summary lists each line where mutants timed out, with how many.'
      - '[AC0077.3] A run that reached its time limit is named so in the verification, the analysis request and the record summary, apart from a finished run with unproved mutants.'
      - '[AC0077.4] The analysis request asks for one Timeouts entry for each line where mutants timed out, with that line''s variants.'
      - '[AC0077.5] An analysis that leaves out a Timeouts entry, or answers one without a representative variant from that line, the operation, and either evidence and an action or an unknown cause and a reproduction step, is refused.'
      - '[AC0077.6] The analysis summary shown to the operator counts the timeout groups explained and those whose cause is unknown.'
      - '[AC0077.7] The record summary splits caught mutants into killed and timed out.'
      - '[AC0077.8] A reused mutation result keeps its timeouts after a test edit, marked as from the earlier tree, and the analysis still asks for each group.'
      - '[AC0077.9] A verification recorded before timeouts were counted apart still validates and is reused as it was recorded.'
---

# Count mutation timeouts apart, and make the analysis explain them

## Report

```text
prediction: exact · protected files: 1 · risk: LOW
AC scenarios: 9 added, 0 reworded, 0 retired
tests: 48 added, 4 modified, 2 removed
change coverage 100% (88 of 88 lines) · mutants: 0 caught, 0 survived (inconclusive run) (time limit reached) (earlier tree)
follow-ups +0 −0 · code +195 −42 lines
```

## Why

In the HTTP orders benchmark's draft release (Katatay 0.3.0), Katatay's own
mutation run had 120 mutants: 97 killed, 19 timed out, 3 survived and 1
reached by no test. The referee counted the timeouts as killed everywhere it
reported them. The verified summary said `116 killed`, and the record summary
said `116 caught`. The analysis request asked about survivors and limits but
never about timeouts, so the agent wrote "19 mutants timed out, counted as
caught" and the referee accepted it.

A timed-out mutant is an edit that made a test wait for its deadline instead
of failing an assertion. In that benchmark, the independent evaluator later
replayed its own 22 timeouts one by one. 19 made the HTTP handler throw before
it answered, and 3 returned without ending the response. A request nobody
answers is a real product risk, and the review never asked about it.

A second problem: `partial` meant both "the run used up its time limit" and
"the run finished, but some mutants are unproved". Each needs a different
action, so the two have to be told apart.

## What

- Killed, timed out, survived and unproved are separate counts from the
  findings snapshot to the record summary, and they add up to the total. A
  summary stores `timedOut` only when it is above zero, so a run without
  timeouts reads exactly as before.
- The verified summary lists the lines where mutants timed out, with how many
  on each. A run whose mutants were all caught, some by timeout, is listed
  under Findings rather than as a bare `mutation: PASSED`.
- A run that reached its time limit says so in the result reason, in the
  analysis heading (`Limit mutation [time limit reached]`) and in the record
  headline. A finished run with unproved mutants keeps `partial`. The stored
  status stays `partial` for both, so the logbook's vocabulary and old events
  do not change.
- The analysis asks for one `Timeouts <file>:<line>` entry per line. Each
  names one of that line's variants as `Representative:`, the `Operation:`
  left waiting, and then either `Evidence:` and `Action:`, or
  `Cause unknown:` and `Reproduce:`. "Counted as caught" alone is refused. The
  operator's summary counts the groups explained and those whose cause is
  unknown.
- The findings snapshot lists each timed-out mutant with its edit, its source
  line and the tests that reached it, so the analysis can start from saved
  evidence. The instructions say never to rerun mutation for one variant.
- A reused result keeps its timeouts, marked as measured on an earlier tree,
  so a later test edit cannot make them look resolved. Events and snapshots
  written before this change still validate and are reused as recorded.
- The TypeScript adapter's text says `97 killed, 19 timed out` instead of
  `116 caught`.

Out of scope: the benchmark, its evaluator, deadlines and scoring; holding
`record` on timeouts; a tool that reproduces one mutant.

## Departures

- Revision 1. The first triage matched the plan exactly. Writing the tests
  then showed that a run with timeouts and no survivor still printed a bare
  `mutation: PASSED`, because `hasFindings` looked only at survivors. A
  revised plan added the one-line fix, with the same predictions. It was
  approved and triaged again.
- The Codex journey test (`tests/hooks/codex/journey.test.mjs`, "goes from an
  approved plan to a recorded change") now has its own 60-second limit, in
  the test file. It starts 18 hook processes one after another and takes 22
  to 24 seconds alone. Under the full slow run it passed the suite's 30
  seconds in two verify runs in a row, while every other test passed. The
  suite's `testTimeout` in `vitest.config.ts` is unchanged.
- The automatic mutation run reached its 240-second limit before it tested
  any mutant, so the recorded result proves nothing. The operator ran
  `workflow mutate` by hand on that tree: 352 mutants, 305 caught, 38
  survived, 9 reached by no test, none timed out. Nineteen unit tests were
  then added for those survivors. No mutation run has measured them yet.

## How

**Group timeouts by file and line.** One cause usually explains every
timeout on a line, so one representative answers the group. Grouping by file
was too coarse, because two handlers in one file are separate causes.
Grouping by covering test was rejected because a partial report may carry no
test associations. Survivors keep one answer per variant: each is a separate
missing check, and a test that kills one variant may not kill another.

**Store `timedOut` only when it is above zero.** The older summaries, where
`killed` counted timeouts, are accepted alongside the new ones rather than
rewritten. Writing `timedOut` on every summary would have changed every
summary object and every test that builds one, for nothing the snapshot does
not already give.

**Keep `counts.caught` as killed plus timed out.** Older snapshots and their
validation keep working, and the new `timeouts` list is optional, checked
against the Timeout count only when present.

**Tell a time-limit run apart by the wrapper's partial flag.**
`findings.partial` already marks a run cut at its budget. The checks report
gives it the status `time limit reached`, which becomes the analysis heading,
while the stored result status stays `partial`.
