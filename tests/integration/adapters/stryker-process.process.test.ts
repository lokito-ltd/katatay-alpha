// Stryker's group, which `stryker-process.ts` starts apart from the wrapper
// so it can stop the workers at the budget, must not outlive the wrapper. The
// referee's backstop kills the wrapper with SIGKILL, and the wrapper's own
// cleanup, an `exit` handler, never runs then. The child stops its group
// itself when its IPC channel closes: `stopWithParent` in `stryker-answer.mjs`.
import { afterEach, beforeEach, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isGone, pidIn } from '../support/processes.mjs';

const PROCESS = new URL('../../../src/adapters/typescript/stryker-process.ts', import.meta.url).pathname;
const ANSWER = new URL('../../../src/adapters/typescript/stryker-answer.mjs', import.meta.url).pathname;
// By its resolved address: the forked child inherits the flag and runs in the
// temporary folder, where the bare name `tsx` resolves to nothing.
const TSX = import.meta.resolve('tsx');

let root: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'stryker-group-')));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

it('stops the Stryker child and its workers when the wrapper is killed with SIGKILL', async () => {
  const pidFile = join(root, 'worker.pid');
  // A stand-in for `stryker-child.mjs`: it stops with its parent as the real
  // one does, starts a worker, and never answers.
  const child = join(root, 'child.mjs');
  writeFileSync(child, [
    "import { spawn } from 'node:child_process';",
    "import { writeFileSync } from 'node:fs';",
    `import { stopWithParent } from ${JSON.stringify(ANSWER)};`,
    'stopWithParent();',
    "const worker = spawn('sleep', ['30'], { stdio: 'ignore' });",
    `writeFileSync(${JSON.stringify(pidFile)}, String(worker.pid));`,
    "process.once('message', () => {});",
  ].join('\n'));
  const wrapper = join(root, 'wrapper.ts');
  writeFileSync(wrapper, [
    `import { startStryker } from ${JSON.stringify(PROCESS)};`,
    `startStryker({}, { cwd: ${JSON.stringify(root)}, onFailure: (message) => message, script: ${JSON.stringify(child)} }).done.catch(() => {});`,
  ].join('\n'));
  const running = spawn(process.execPath, ['--import', TSX, wrapper], { cwd: process.cwd(), stdio: 'ignore' });
  const worker = await pidIn(pidFile);

  running.kill('SIGKILL');

  expect(await isGone(worker)).toBe(true);
});
