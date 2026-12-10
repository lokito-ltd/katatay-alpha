import { it } from 'vitest';
import { givenAWorkingBranch, givenFileContents, givenRulebookChanges, whenTurnEnds } from '../support/project.mjs';
import { givenACheck, givenAConvergingChange, givenMutation, whenVerifyRuns } from '../support/checks.mjs';
import { thenEventNamesEqual } from '../support/assertions.mjs';
import { claudeStop, whenAgentIsStarted } from '../support/agents.mjs';
import { thenHookReplies, thenItExits } from '../support/ktty.mjs';
import { thenProcessIsGone, whenKttyIsStarted, whenPidIsWritten, whenSignalled } from '../support/processes.mjs';

it('A check stopped at its time limit leaves no process it started running. [AC0078.1]', async () => {
  const folder = givenAWorkingBranch();
  givenACheck(folder, 'codeQuality', 'slow', { command: 'sleep 30 & echo $! > reports/slow.pid; wait', timeLimitSeconds: 1 });

  const run = whenVerifyRuns(folder);

  thenItExits(run, 1);
  await thenProcessIsGone(await whenPidIsWritten(folder, 'reports/slow.pid'));
});

it('A mutation run stopped by its backstop leaves no process it started running, including those in groups of their own. [AC0078.2]', async () => {
  const folder = givenAWorkingBranch();
  // A mutation tool that starts a worker beside it, and a process group of its
  // own that stops itself when its parent goes, as the adapter contract asks.
  givenFileContents(folder, 'grouped.js', [
    "const { fork, spawn } = require('child_process');",
    "if (process.argv[2] === 'child') {",
    "  process.on('disconnect', () => process.kill(-process.pid, 'SIGKILL'));",
    "  const worker = spawn('sleep', ['30'], { stdio: 'ignore' });",
    "  require('fs').writeFileSync('reports/grouped.pid', String(worker.pid));",
    '} else {',
    "  fork(__filename, ['child'], { detached: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });",
    '  setInterval(() => {}, 1000);',
    '}',
    '',
  ].join('\n'));
  givenMutation(folder, { command: 'mkdir -p reports; sleep 30 & echo $! > reports/worker.pid; node grouped.js', timeLimitSeconds: 1 });
  givenAConvergingChange(folder);

  thenHookReplies(whenTurnEnds(folder), 0);

  await thenProcessIsGone(await whenPidIsWritten(folder, 'reports/worker.pid'));
  await thenProcessIsGone(await whenPidIsWritten(folder, 'reports/grouped.pid'));
});

it('A verify interrupted during mutation leaves no mutation process running. [AC0078.3]', async () => {
  const folder = givenAWorkingBranch();
  givenMutation(folder, { command: 'mkdir -p reports; sleep 30 & echo $! > reports/worker.pid; wait', timeLimitSeconds: 60 });
  givenAConvergingChange(folder);
  const verify = whenKttyIsStarted(['verify'], { in: folder, group: true });
  const worker = await whenPidIsWritten(folder, 'reports/worker.pid');

  await whenSignalled(verify, 'SIGINT', { group: true });

  await thenProcessIsGone(worker);
});

it('A turn-end hook killed during verify leaves no process it started running, and nothing is added to the logbook after it. [AC0078.4]', async () => {
  const folder = givenAWorkingBranch();
  givenAConvergingChange(folder);
  givenRulebookChanges(folder, book => {
    book.tests.run.command = 'mkdir -p reports; sleep 30 & echo $! > reports/tests.pid; wait';
  });
  const hook = whenAgentIsStarted(folder, 'claude', 'turn-end', claudeStop(false));
  const tests = await whenPidIsWritten(folder, 'reports/tests.pid');

  await whenSignalled(hook, 'SIGKILL');

  await thenProcessIsGone(tests);
  thenEventNamesEqual(folder, ['plan_approved', 'triaged']);
});
