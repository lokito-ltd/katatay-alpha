---
status: active
---

Timed-out mutants are counted apart from killed ones from the mutation report to the record summary, and the checks analysis must explain each line where mutants timed out.

## Scenarios

- [AC0077.1] The verification summary counts killed, timed-out, surviving and unproved mutants apart, and the counts add up to the total.
- [AC0077.2] The verification summary lists each line where mutants timed out, with how many.
- [AC0077.3] A run that reached its time limit is named so in the verification, the analysis request and the record summary, apart from a finished run with unproved mutants.
- [AC0077.4] The analysis request asks for one Timeouts entry for each line where mutants timed out, with that line's variants.
- [AC0077.5] An analysis that leaves out a Timeouts entry, or answers one without a representative variant from that line, the operation, and either evidence and an action or an unknown cause and a reproduction step, is refused.
- [AC0077.6] The analysis summary shown to the operator counts the timeout groups explained and those whose cause is unknown.
- [AC0077.7] The record summary splits caught mutants into killed and timed out.
- [AC0077.8] A reused mutation result keeps its timeouts after a test edit, marked as from the earlier tree, and the analysis still asks for each group.
- [AC0077.9] A verification recorded before timeouts were counted apart still validates and is reused as it was recorded.

## Why

A timed-out mutant made a test wait until the runner's deadline instead of
failing an assertion. The runner counts it as caught, and it is: something
broke. But nothing says why the code never finished, and the usual reason is
a product defect the edit exposed, such as a request handler that throws or
returns before it answers, leaving the client waiting.

In the HTTP orders benchmark's draft release on 2026-12-08, Katatay's own run
had 97 killed and 19 timed-out mutants, and every summary said "116 killed" or
"116 caught". The agent wrote "19 mutants timed out, counted as caught", the
analysis was accepted, and the change was recorded. The benchmark's evaluator,
in a separate run, found 22 timeouts on the same code; replayed one by one, 19
made the handler throw before it answered and 3 returned without ending the
response.

So timeouts are counted apart wherever mutants are counted, and the analysis
answers each line where mutants timed out. One representative variant answers
a line, because one cause usually explains a line; survivors stay one answer
per variant, because each survivor is its own missing check. When the cause is
unknown, the analysis says so with a step that reproduces it from one edit,
since a full mutation rerun is too high a price for one example.

A run cut at its time limit and a finished run with unproved mutants are both
incomplete, but they call for different actions: the first needs time or a
smaller change, the second needs tests that reach the code. The stored result
status stays `partial` for both; the analysis heading and the record summary
name a run that reached its time limit.

Verifications recorded before this split stored `killed` as every caught
mutant. They are never rewritten, and they still validate and are reused as
recorded. Their snapshots always held the split, so the record summary reads
it from there.
