// Steps for cases about the processes Katatay leaves running: start ktty
// without waiting for it, signal it, and check a process is gone.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect } from 'vitest';

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

// Starts ktty and returns at once with its pid and a promise of its end.
// `group` starts it as the leader of a process group of its own, as a terminal
// starts a foreground job, so the case can signal the whole group as Ctrl-C does.
export function whenKttyIsStarted(args, { in: folder, input = '', group = false }) {
  const child = spawn('ktty', args, { cwd: folder.cwd, env: folder.env, detached: group, stdio: ['pipe', 'ignore', 'ignore'] });
  const exited = new Promise(resolve => child.once('exit', (code, signal) => resolve({ code, signal })));
  child.stdin.on('error', () => {});
  child.stdin.end(input);
  return { pid: child.pid, exited };
}

// Waits for a command to write a pid to `path`, and returns it.
export async function whenPidIsWritten(folder, path, within = 60_000) {
  const file = join(folder.cwd, path);
  const until = Date.now() + within;
  while (Date.now() < until) {
    const text = existsSync(file) ? readFileSync(file, 'utf8').trim() : '';
    if (/^\d+$/.test(text)) return Number(text);
    await pause(50);
  }
  throw new Error(`nothing wrote a pid to ${path} within ${within} ms`);
}

// Sends `signal` to the started ktty, or to its whole group, and waits for it to end.
export function whenSignalled(started, signal, { group = false } = {}) {
  process.kill(group ? -started.pid : started.pid, signal);
  return started.exited;
}

// The process has stopped, within `within` ms. One still running is killed
// after the check, so a failing case leaves nothing behind.
export async function thenProcessIsGone(pid, within = 3000) {
  const until = Date.now() + within;
  let running = true;
  while (running && Date.now() < until) {
    try {
      process.kill(pid, 0);
      await pause(50);
    } catch {
      running = false;
    }
  }
  if (running) {
    try { process.kill(pid, 'SIGKILL'); } catch { /* gone meanwhile */ }
  }
  expect(running, `process ${pid} is still running`).toBe(false);
}
