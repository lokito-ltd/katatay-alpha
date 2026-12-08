import { it } from 'vitest';
import { thenHookReplies, thenItExits, thenItPrintsError, thenItPrintsLines, whenKttyRuns } from '../support/ktty.mjs';
import {
  givenAWorkingBranch,
  givenFileContents,
  givenRulebookChanges,
  whenEventsAreRead,
  whenJsonIsRead,
  whenTurnEnds,
} from '../support/project.mjs';
import { whenPromptRuns } from '../support/history.mjs';
import {
  givenAConvergingChange,
  givenMutation,
  givenTheMutationAnswer,
  textOf,
  whenChecksAnalysisIsSubmitted,
} from '../support/checks.mjs';
import { thenContains, thenObjectIncludes, thenOmits, thenValueIs, thenValuesEqual } from '../support/assertions.mjs';

// The fixtures below are synthetic: a standard mutation report written by a
// stand-in mutation command, not a real Stryker run. The referee reads only
// the report, so it sees what a real run would show it.

// Two lines, so timeouts fall on more than one; the second is a comment, so
// the fixture's test, which expects 4, still passes.
const source = 'echo $((2 + 2))\n# a second line\n';
const at = line => ({ start: { line, column: 1 }, end: { line, column: 6 } });

// One mutant per kind of outcome: killed by an assertion at once, timed out
// (an operation left waiting) on two lines, a survivor and one no test reached.
const mixedRun = [
  { id: '1', status: 'Killed', line: 1, statusReason: 'AssertionError: expected 0 to be 4' },
  { id: '2', status: 'Timeout', line: 1 },
  { id: '3', status: 'Timeout', line: 1 },
  { id: '4', status: 'Timeout', line: 2 },
  { id: '5', status: 'Survived', line: 1 },
  { id: '6', status: 'NoCoverage', line: 2 },
];

// A standard report of the given mutants on src/add.sh.
function reportOf(mutants, { partial = false } = {}) {
  return {
    schemaVersion: '1.0', thresholds: { high: 80, low: 60 }, ...(partial ? { partial: true } : {}),
    files: { 'src/add.sh': { language: 'shell', source, mutants: mutants.map(({ id, status, line, statusReason }) => ({
      id, mutatorName: 'ArithmeticOperator', replacement: '2 - 2', location: at(line), status,
      testsCompleted: status === 'NoCoverage' ? 0 : 1, ...(statusReason ? { statusReason } : {}),
    })) } },
  };
}

// Mutation switched on, answering with the given run, and a converging change.
function givenAChangeWhoseMutationRunIs(folder, mutants, { exit = 1, partial = false, requireAnalysis = false } = {}) {
  givenRulebookChanges(folder, book => { book.checks.requireAnalysis = requireAnalysis; });
  givenMutation(folder);
  givenTheMutationAnswer(folder, { text: 'Synthetic run.', exit, report: reportOf(mutants, { partial }) });
  givenAConvergingChange(folder, source);
}

function givenATestEdit(folder, label) {
  givenFileContents(folder, 'tests/add.sh', `test "$(sh src/add.sh)" = 4 # ${label}\n`);
}

const mutationOf = event => event.payload.results.find(result => result.name === 'mutation');

const explained = [
  'Representative: Variant 2, 2 + 2 becomes 2 - 2 inside the request handler.',
  'Operation: the request the test sends to the handler.',
  'Evidence: the handler throws before it answers, so the test waits for its deadline.',
  'Action: answer every request, also on a thrown error, and add a test that asserts the reply.',
];
const unknown = [
  'Representative: Variant 4, 2 + 2 becomes 2 - 2 on the second line.',
  'Operation: the request the test sends to the handler.',
  'Cause unknown: the findings do not say which test waited.',
  'Reproduce: copy the repository, apply variant 4, and run tests/add.sh alone with a five-second limit.',
];
const survivorEntry = ['Mutants src/add.sh:1', 'Variant 5', 'No observable effect: the fixture prints the same text either way.'];
// The fixture switches coverage off and has no compile step: both are limits too.
const limitEntry = ['Limit coverage [skipped]', 'Impact: coverage was not measured.',
  'Limit mutation [partial]', 'Impact: one mutant was reached by no test.',
  'Limit compile [skipped]', 'Impact: nothing was compiled.'];
const analysisWith = (...entries) => ['Summary: Answer every request, and find out why line 2 waits.', ...entries.flat(), ''].join('\n');

it('The verification summary counts killed, timed-out, surviving and unproved mutants apart, and the counts add up to the total. [AC0077.1]', () => {
  const folder = givenAWorkingBranch();
  givenAChangeWhoseMutationRunIs(folder, mixedRun);

  const answer = thenHookReplies(whenTurnEnds(folder), 0);

  thenContains(textOf(answer, 'verified'), '\nmutation: PARTIAL\n1 survived · 3 timed out · 1 killed · 6 mutants · 1 unproved\n');
  thenValuesEqual(mutationOf(whenEventsAreRead(folder).at(-1)).summary,
    { totalMutants: 6, killed: 1, timedOut: 3, survived: 1, unproved: 1, ignored: 0, errored: 0 });
});

it('The verification summary lists each line where mutants timed out, with how many. [AC0077.2]', () => {
  const folder = givenAWorkingBranch();
  givenAChangeWhoseMutationRunIs(folder, mixedRun.filter(mutant => ['Killed', 'Timeout'].includes(mutant.status)), { exit: 0 });

  const answer = thenHookReplies(whenTurnEnds(folder), 0);

  thenContains(textOf(answer, 'verified'), 'Findings:\nmutation: FINDINGS\n0 survived · 3 timed out · 1 killed · 4 mutants\n'
    + 'Timed out, by line (3 mutants on 2 lines):\nsrc/add.sh:1 ×2\nsrc/add.sh:2 ×1\n');
  thenOmits(textOf(answer, 'verified'), 'mutation: PASSED');
});

it('A run that reached its time limit is named so in the verification, the analysis request and the record summary, apart from a finished run with unproved mutants. [AC0077.3]', () => {
  const limited = givenAWorkingBranch();
  // A run cut at its limit with a survivor among what it checked exits 1.
  givenAChangeWhoseMutationRunIs(limited, mixedRun.filter(mutant => ['1', '2', '5'].includes(mutant.id)), { partial: true, requireAnalysis: true });

  const limitedAnswer = thenHookReplies(whenTurnEnds(limited), 0);

  thenContains(textOf(limitedAnswer, 'verified'), '\nmutation: PARTIAL\n1 survived · 1 timed out · 1 killed · 3 mutants\nThe run stopped before it tested every mutant.\n');
  thenContains(mutationOf(whenEventsAreRead(limited).at(-1)).reason, 'Mutation run reached its time limit before it tested every mutant: ');
  thenContains(textOf(limitedAnswer, 'info'), '\nLimit mutation [time limit reached]\n');
  thenOmits(textOf(limitedAnswer, 'info'), 'Limit mutation [partial]');
  givenRulebookChanges(limited, book => { book.checks.requireAnalysis = false; });
  thenHookReplies(whenTurnEnds(limited), 0);

  const limitedRecord = thenHookReplies(whenPromptRuns(limited, 'record'), 0);

  thenContains(limitedRecord.messages[0].text, 'mutants: 2 caught (1 killed, 1 timed out), 1 survived (time limit reached)');

  const unfinished = givenAWorkingBranch();
  givenAChangeWhoseMutationRunIs(unfinished, mixedRun, { requireAnalysis: true });

  const unfinishedAnswer = thenHookReplies(whenTurnEnds(unfinished), 0);

  thenContains(textOf(unfinishedAnswer, 'info'), '\nLimit mutation [partial]\n');
  thenOmits(textOf(unfinishedAnswer, 'info'), 'time limit reached');
  thenContains(mutationOf(whenEventsAreRead(unfinished).at(-1)).reason, 'Mutation measurement is incomplete: ');
});

it("The analysis request asks for one Timeouts entry for each line where mutants timed out, with that line's variants. [AC0077.4]", () => {
  const folder = givenAWorkingBranch();
  givenAChangeWhoseMutationRunIs(folder, mixedRun, { requireAnalysis: true });

  const answer = thenHookReplies(whenTurnEnds(folder), 0);

  thenContains(textOf(answer, 'info'), 'Variants by entry:\nTimeouts src/add.sh:1: 2, 3\nTimeouts src/add.sh:2: 4');
  thenContains(textOf(answer, 'info'), 'headings verbatim, each on its own line:\nMutants src/add.sh:1\nVariant 5\nTimeouts src/add.sh:1\nTimeouts src/add.sh:2\n'
    + 'Limit coverage [skipped]\nLimit mutation [partial]\nLimit compile [skipped]\n');
  thenContains(textOf(answer, 'info'), 'Do not rerun mutation to investigate one variant.');
});

it('An analysis that leaves out a Timeouts entry, or answers one without a representative variant from that line, the operation, and either evidence and an action or an unknown cause and a reproduction step, is refused. [AC0077.5]', () => {
  const folder = givenAWorkingBranch();
  givenAChangeWhoseMutationRunIs(folder, mixedRun, { requireAnalysis: true });
  thenHookReplies(whenTurnEnds(folder), 0);

  // The draft release's analysis said only this about its timeouts.
  const countedAsCaught = whenChecksAnalysisIsSubmitted(folder, ['3'],
    ['Summary: 3 mutants timed out, counted as caught.', ...survivorEntry, ...limitEntry, ''].join('\n'));

  thenItExits(countedAsCaught, 1);
  thenItPrintsError(countedAsCaught, ['Verification 3: missing Timeouts src/add.sh:1. No analysis recorded.']);

  const otherLine = whenChecksAnalysisIsSubmitted(folder, ['3'], analysisWith(survivorEntry,
    'Timeouts src/add.sh:1', explained.map(line => line.replace('Variant 2', 'Variant 4')), 'Timeouts src/add.sh:2', unknown, limitEntry));

  thenItExits(otherLine, 1);
  thenItPrintsError(otherLine, ['Verification 3: Timeouts src/add.sh:1: Representative must begin with one of its variants: Variant 2, Variant 3. No analysis recorded.']);

  const noOperation = whenChecksAnalysisIsSubmitted(folder, ['3'], analysisWith(survivorEntry,
    'Timeouts src/add.sh:1', explained.filter(line => !line.startsWith('Operation:')), 'Timeouts src/add.sh:2', unknown, limitEntry));

  thenItExits(noOperation, 1);
  thenItPrintsError(noOperation, ['Verification 3: Timeouts src/add.sh:1 needs Representative, Operation, Evidence, Action, or Representative, Operation, Cause unknown, Reproduce. No analysis recorded.']);

  const unknownWithoutStep = whenChecksAnalysisIsSubmitted(folder, ['3'], analysisWith(survivorEntry,
    'Timeouts src/add.sh:1', explained, 'Timeouts src/add.sh:2', unknown.filter(line => !line.startsWith('Reproduce:')), limitEntry));

  thenItExits(unknownWithoutStep, 1);
  thenItPrintsError(unknownWithoutStep, ['Verification 3: Timeouts src/add.sh:2 needs Representative, Operation, Evidence, Action, or Representative, Operation, Cause unknown, Reproduce. No analysis recorded.']);

  const complete = whenChecksAnalysisIsSubmitted(folder, ['3'], analysisWith(survivorEntry,
    'Timeouts src/add.sh:1', explained, 'Timeouts src/add.sh:2', unknown, limitEntry));

  thenItExits(complete, 0);
});

it('The analysis summary shown to the operator counts the timeout groups explained and those whose cause is unknown. [AC0077.6]', () => {
  const folder = givenAWorkingBranch();
  givenAChangeWhoseMutationRunIs(folder, mixedRun, { requireAnalysis: true });
  thenHookReplies(whenTurnEnds(folder), 0);

  const accepted = whenChecksAnalysisIsSubmitted(folder, ['3'], analysisWith(survivorEntry,
    'Timeouts src/add.sh:1', explained, 'Timeouts src/add.sh:2', unknown, limitEntry));

  thenItExits(accepted, 0);
  thenItPrintsLines(accepted, [
    "Agent's assessment for verification 3 checks results.",
    '',
    'Answer every request, and find out why line 2 waits.',
    '',
    'Mutants with no observable effect: 1.',
    'Timeout groups: 2 (1 explained, 1 cause unknown).',
    'Limitations: 3 (coverage [skipped], mutation [partial], compile [skipped]).',
    '',
    'Full analysis: .katatay/state/work/0004__checks_analysis.json',
  ]);
});

it('The record summary splits caught mutants into killed and timed out. [AC0077.7]', () => {
  const folder = givenAWorkingBranch();
  givenAChangeWhoseMutationRunIs(folder, mixedRun);
  thenHookReplies(whenTurnEnds(folder), 0);

  const decision = thenHookReplies(whenPromptRuns(folder, 'record'), 0);

  thenContains(decision.messages[0].text, 'mutants: 4 caught (1 killed, 3 timed out), 1 survived, 1 unproved\n');
  thenContains(whenJsonIsRead(folder, whenEventsAreRead(folder).at(-1).payload.changeReportSnapshot).summary.join('\n'),
    'mutants: 4 caught (1 killed, 3 timed out), 1 survived, 1 unproved');
});

it('A reused mutation result keeps its timeouts after a test edit, marked as from the earlier tree, and the analysis still asks for each group. [AC0077.8]', () => {
  const folder = givenAWorkingBranch();
  givenAChangeWhoseMutationRunIs(folder, mixedRun, { requireAnalysis: true });
  thenHookReplies(whenTurnEnds(folder), 0);
  givenATestEdit(folder, 'a test that answers the waiting request');

  const answer = thenHookReplies(whenTurnEnds(folder), 0);

  thenContains(textOf(answer, 'verified'), 'Reused:\nmutation: REUSED\nStale: these results are from verified #3, on an earlier tree, and were not\nmeasured again.\n');
  thenContains(textOf(answer, 'verified'), '1 survived · 3 timed out · 1 killed · 6 mutants · 1 unproved\n');
  thenContains(textOf(answer, 'verified'), 'Timed out, by line (3 mutants on 2 lines):\nsrc/add.sh:1 ×2\nsrc/add.sh:2 ×1\n');
  thenContains(textOf(answer, 'info'), '\nTimeouts src/add.sh:1\nTimeouts src/add.sh:2\n');
  thenContains(textOf(answer, 'info'), 'These timeouts were measured on an earlier tree. A test edited since has not been measured against them: do not call them resolved.');
  thenObjectIncludes(mutationOf(whenEventsAreRead(folder).at(-1)), { status: 'reused', source: { seq: 3 } });
});

it('A verification recorded before timeouts were counted apart still validates and is reused as it was recorded. [AC0077.9]', () => {
  const folder = givenAWorkingBranch();
  givenAChangeWhoseMutationRunIs(folder, mixedRun);
  thenHookReplies(whenTurnEnds(folder), 0);
  // Rewrite the last verification the way an older referee wrote it, before
  // any later event links to its bytes: every caught mutant under `killed`.
  const legacy = { totalMutants: 6, killed: 4, survived: 1, unproved: 1, ignored: 0, errored: 0 };
  const path = '.katatay/state/work/0003__verified.json';
  const event = whenJsonIsRead(folder, path);
  mutationOf(event).summary = legacy;
  givenFileContents(folder, path, JSON.stringify(event, null, 2) + '\n');
  givenATestEdit(folder, 'a later pass');

  const answer = thenHookReplies(whenTurnEnds(folder), 0);

  thenContains(textOf(answer, 'verified'), 'mutation: REUSED\n');
  thenContains(textOf(answer, 'verified'), '1 survived · 4 killed · 6 mutants · 1 unproved\n');
  thenValuesEqual(mutationOf(whenEventsAreRead(folder).at(-1)).summary, legacy);
  thenItExits(whenKttyRuns(['state', 'verify'], { in: folder }), 0);
});
