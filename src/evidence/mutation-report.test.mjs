import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findingsOf, readMutationReport, STATUSES, timeoutGroups } from './mutation-report.mjs';
import { mutant, reportOf } from '../../tests/fixtures/workflow/mutation-report.mjs';

describe('standard mutation reports', () => {
  it('counts unproved mutants separately from a confirmed survivor on a fresh load', async () => {
    vi.resetModules();
    const reader = await import('./mutation-report.mjs');
    const report = reportOf([mutant('Survived'), mutant('Survived', { id: 'unfinished', testsCompleted: 0 }),
      mutant('Pending', { id: 'pending' }), mutant('NoCoverage', { id: 'unreached' })]);
    const { counts } = reader.findingsOf(report);
    expect(counts.survived).toBe(1);
    expect(reader.unprovedCount(counts)).toBe(3);
  });

  it('counts every status and preserves each survivor, including its complete replacement', () => {
    const mutants = STATUSES.map((status, i) => mutant(status, { id: String(i) }));
    mutants.push(mutant('Survived', { id: 'zero', testsCompleted: 0 }));
    const replacement = 'a long replacement\n'.repeat(20);
    mutants.push(mutant('Survived', { file: 'a.ts', id: '0', replacement, testsCompleted: undefined, killedBy: ['test-1'] }));
    const report = reportOf(mutants);
    report.testFiles = { 'a.test.ts': { tests: [{ id: 'test-1', name: 'a test' }] } };
    const findings = findingsOf(report);
    expect(findings.counts).toEqual({
      total: 10, caught: 2, survived: 2, unproven: 1,
      statuses: { Killed: 1, Survived: 3, NoCoverage: 1, CompileError: 1, RuntimeError: 1, Timeout: 1, Ignored: 1, Pending: 1 },
    });
    expect(findings.survivors).toEqual([
      { file: 'a.ts', id: '0', location: mutants[0].location, mutator: 'EqualityOperator', sourceLine: 'a === b', replacement },
      { file: 'modules/a.ts', id: '1', location: mutants[0].location, mutator: 'EqualityOperator', sourceLine: 'a === b', replacement: 'a !== b' },
    ]);
  });

  it('preserves an explicit partial run even when its only reported mutant was killed', () => {
    const report = reportOf([mutant('Killed')]);
    expect(findingsOf(report)).not.toHaveProperty('partial');
    expect(findingsOf({ ...report, partial: true })).toMatchObject({ partial: true, counts: { caught: 1 } });
  });

  it('orders survivors by file, line, column and id, without merging them', () => {
    const at = (id, line, column) => mutant('Survived', { id, replacement: undefined,
      location: { start: { line, column }, end: { line, column: column + 1 } } });
    const findings = findingsOf(reportOf([at('z', 2, 1), at('b', 1, 2), at('a', 1, 2), at('x', 1, 1)]));
    expect(findings.survivors.map((s) => s.id)).toEqual(['x', 'a', 'b', 'z']);
    expect(findings.survivors[0]).not.toHaveProperty('replacement');
  });

  it.each(['1', '1.0', '1.0.0', '2', '2.1', '2.0.1', '2.12'])('accepts version %s and an empty report', (schemaVersion) => {
    expect(findingsOf({ ...reportOf(), schemaVersion }).counts.total).toBe(0);
  });

  it.each([null, [], {}, { ...reportOf(), schemaVersion: 1 }, { ...reportOf(), schemaVersion: '3.0' },
    { ...reportOf(), schemaVersion: '1.00' }, { ...reportOf(), schemaVersion: 'prefix1.0' }, { ...reportOf(), files: [] }])('refuses an unsupported report shape %#', (report) => {
    expect(() => findingsOf(report)).toThrow(/expected a mutation report/);
  });

  it.each([null, {}, { high: -1, low: 0 }, { high: 101, low: 0 }, { high: 90, low: 101 },
    { high: 90, low: -1 }, { high: 90.5, low: 60 }])('refuses invalid thresholds %#', (thresholds) => {
    expect(() => findingsOf({ ...reportOf(), thresholds })).toThrow(/thresholds/);
  });

  it.each(['/outside.ts', '../outside.ts', './a.ts', 'a/../b.ts', 'a//b.ts', 'C:/a.ts', 'a\\b.ts', ''])('refuses source path %s', (file) => {
    expect(() => findingsOf(reportOf([mutant('Survived', { file })]))).toThrow(/invalid file/);
  });

  it.each([null, { language: 1, source: '', mutants: [] }, { language: 'ts', source: 1, mutants: [] },
    { language: 'ts', source: '', mutants: {} }])('refuses malformed file result %#', (result) => {
    expect(() => findingsOf({ ...reportOf(), files: { 'a.ts': result } })).toThrow(/invalid file/);
  });

  it.each([null, { id: 1 }, { mutatorName: null }, { status: 'NewStatus' }, { replacement: 1 },
    { testsCompleted: -1 }, { testsCompleted: 0.5 }])('refuses malformed mutants %#', (over) => {
    const report = reportOf([mutant('Survived', over ?? {})]);
    if (over === null) report.files['modules/a.ts'].mutants = [null];
    expect(() => findingsOf(report)).toThrow(/invalid or duplicate mutant/);
  });

  it('refuses duplicate ids within a file but accepts the same id in another file', () => {
    expect(() => findingsOf(reportOf([mutant('Killed'), mutant('Survived')]))).toThrow(/duplicate/);
    expect(findingsOf(reportOf([mutant('Killed'), mutant('Survived', { file: 'b.ts' })]))).toMatchObject({ counts: { total: 2 } });
  });

  it('accepts threshold endpoints, insertions, multiline locations and colons within a relative path', () => {
    const report = reportOf([
      mutant('Survived', { file: 'src/x:y.ts', location: { start: { line: 1, column: 3 }, end: { line: 1, column: 3 } } }),
      mutant('Survived', { id: '2', location: { start: { line: 1, column: 7 }, end: { line: 2, column: 2 } } }),
    ]);
    report.thresholds = { high: 100, low: 100 };
    expect(findingsOf(report).counts.survived).toBe(2);
  });

  it.each([null, {}, { start: { line: 0, column: 1 }, end: { line: 1, column: 2 } },
    { start: { line: 1, column: 0 }, end: { line: 1, column: 2 } },
    { start: { line: 1, column: 1 }, end: { line: 1, column: 0 } },
    { start: { line: 2, column: 1 }, end: { line: 1, column: 2 } },
    { start: { line: 1, column: 3 }, end: { line: 1, column: 2 } }])('refuses invalid locations %#', (location) => {
    expect(() => findingsOf(reportOf([mutant('Survived', { location })]))).toThrow(/invalid location/);
  });
});

describe('a mutation report on disk', () => {
  const roots = [];
  afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
  const file = (text) => {
    const root = mkdtempSync(join(tmpdir(), 'mutation-report-'));
    roots.push(root);
    const path = join(root, 'report.json');
    if (text !== undefined) writeFileSync(path, text);
    return path;
  };

  it('refuses missing files and invalid JSON', () => {
    expect(() => readMutationReport(file(), 'clean')).toThrow(/ENOENT/);
    expect(() => readMutationReport(file('{'), 'clean')).toThrow();
  });

  it('checks the exit against survivors, while keeping findings from an inconclusive run', () => {
    const survived = file(JSON.stringify(reportOf([mutant('Survived')])));
    expect(() => readMutationReport(survived, 'clean')).toThrow(/contradicts/);
    expect(readMutationReport(survived, 'survived').counts.survived).toBe(1);
    expect(readMutationReport(survived, 'nothing').counts.survived).toBe(1);
    const clean = file(JSON.stringify(reportOf([mutant('Killed')])));
    expect(readMutationReport(clean, 'clean').counts.caught).toBe(1);
    expect(() => readMutationReport(clean, 'survived')).toThrow(/contradicts/);
    const unproven = file(JSON.stringify(reportOf([mutant('Survived', { testsCompleted: 0 })])));
    expect(() => readMutationReport(unproven, 'clean')).toThrow(/contradicts/);
  });
});

describe('timed-out mutants', () => {
  it('lists each timed-out mutant in place order, with the tests that reached it, and groups them by line', () => {
    const timedOut = (id, line, extra = {}) => mutant('Timeout', { id, location: { start: { line, column: 1 }, end: { line, column: 2 } }, ...extra });
    const report = reportOf([timedOut('9', 2), timedOut('3', 1, { coveredBy: ['t1', 't2', 'gone'] }), timedOut('4', 1), mutant('Killed', { id: '5' })]);
    report.files['modules/a.ts'].source = 'a === b\nc === d\n';
    report.testFiles = { 'a.test.ts': { tests: [{ id: 't1', name: 'answers the request' }, { id: 't2', name: 'refuses a bad body' }] } };
    const findings = findingsOf(report);
    expect(findings.counts).toMatchObject({ caught: 4, statuses: { Killed: 1, Timeout: 3 } });
    expect(findings.timeouts.map(t => [t.id, t.location.start.line, t.sourceLine])).toEqual([['3', 1, 'a === b'], ['4', 1, 'a === b'], ['9', 2, 'c === d']]);
    expect(findings.timeouts[0].tests).toEqual(['answers the request', 'refuses a bad body', 'gone']);
    expect(findings.timeouts[1]).not.toHaveProperty('tests');
    expect(timeoutGroups(findings.timeouts)).toEqual([{ file: 'modules/a.ts', line: 1, ids: ['3', '4'] }, { file: 'modules/a.ts', line: 2, ids: ['9'] }]);
  });

  it('adds no timeouts list to a run without timeouts, and groups nothing', () => {
    expect(findingsOf(reportOf([mutant('Killed'), mutant('Survived', { id: '2' })]))).not.toHaveProperty('timeouts');
    expect(timeoutGroups()).toEqual([]);
  });

  it('names only the tests the report names in full, and keeps every other reaching test by its id', () => {
    const report = reportOf([mutant('Timeout', { coveredBy: ['t1', 't2', 't3', 7] })]);
    report.testFiles = {
      'empty.test.ts': {},
      'odd.test.ts': { tests: [null, { id: 't2', name: 42 }, { id: 't3' }] },
      'a.test.ts': { tests: [{ id: 't1', name: 'answers the request' }] },
    };
    expect(findingsOf(report).timeouts[0].tests).toEqual(['answers the request', 't2', 't3']);
  });

  it('lists no tests for a timed-out mutant whose reaching tests are not a list', () => {
    const findings = findingsOf(reportOf([mutant('Timeout', { coveredBy: 't1' })]));
    expect(findings.timeouts).toHaveLength(1);
    expect(findings.timeouts[0]).not.toHaveProperty('tests');
  });

  it('orders timed-out mutants by file, then line, then column, then id', () => {
    const at = (file, id, line, column) => mutant('Timeout', { file, id, location: { start: { line, column }, end: { line, column: column + 1 } } });
    const report = reportOf([at('b.ts', '1', 1, 1), at('a.ts', '9', 2, 1), at('a.ts', '8', 1, 5), at('a.ts', '7', 1, 2), at('a.ts', '6', 1, 2)]);
    report.files['a.ts'].source = 'x\ny\n';
    report.files['b.ts'].source = 'z\n';
    expect(findingsOf(report).timeouts.map(t => t.id)).toEqual(['6', '7', '8', '9', '1']);
  });
});
