// The guard in `src/workflow/process-group.mjs`, as real processes. Each case
// starts a command that leaves a `sleep` of its own in the background and
// writes that sleep's pid, then stops the command the way the referee or an
// agent would, and checks the sleep is gone. Before the guard, a time limit
// stopped only the shell, and the sleep kept running.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { guardedSync } from '../../../src/workflow/process-group.mjs';
import { runMutate } from '../../../src/workflow/adapter.mjs';
import { backgroundSleep, isGone, pidIn } from '../support/processes.mjs';

const GROUP = new URL('../../../src/workflow/process-group.mjs', import.meta.url).pathname;
const ADAPTER = new URL('../../../src/workflow/adapter.mjs', import.meta.url).pathname;

describe('a command started through the guard', () => {
  let root;

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'process-group-')));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('leaves nothing running when its time limit stops it', async () => {
    const pidFile = join(root, 'sleep.pid');

    const run = guardedSync(backgroundSleep(pidFile), { cwd: root, timeout: 1000 });

    expect(run.error?.code).toBe('ETIMEDOUT');
    expect(await isGone(await pidIn(pidFile))).toBe(true);
  });

  it('leaves nothing running when its caller is killed with SIGKILL', async () => {
    const pidFile = join(root, 'sleep.pid');
    const caller = spawn(process.execPath, ['--input-type=module', '-e',
      `import { guardedSync } from ${JSON.stringify(GROUP)}; guardedSync(${JSON.stringify(backgroundSleep(pidFile))});`,
    ], { cwd: root, stdio: 'ignore' });
    const sleep = await pidIn(pidFile);

    caller.kill('SIGKILL');

    expect(await isGone(sleep)).toBe(true);
  });

  it('leaves nothing running when the mutation backstop stops it', async () => {
    const pidFile = join(root, 'sleep.pid');

    const error = await runMutate({ command: backgroundSleep(pidFile), root, input: {}, timeout: 1 }).catch(caught => caught);

    expect(error.timedOut).toBe(true);
    expect(await isGone(await pidIn(pidFile))).toBe(true);
  });

  it('leaves no mutation process running when the referee running it is killed with SIGKILL', async () => {
    const pidFile = join(root, 'sleep.pid');
    const referee = spawn(process.execPath, ['--input-type=module', '-e',
      `import { runMutate } from ${JSON.stringify(ADAPTER)}; await runMutate({ command: ${JSON.stringify(backgroundSleep(pidFile))}, root: ${JSON.stringify(root)}, input: {} });`,
    ], { cwd: root, stdio: 'ignore' });
    const sleep = await pidIn(pidFile);

    referee.kill('SIGKILL');

    expect(await isGone(sleep)).toBe(true);
  });
});
