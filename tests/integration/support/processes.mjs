// Helpers for tests that check which processes are left running.
import { existsSync, readFileSync } from 'node:fs';

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * A shell line that starts `sleep 30` in the background, writes its pid to
 * `pidFile` and waits for it. Stopping only the shell leaves the sleep running.
 */
export const backgroundSleep = pidFile => `sleep 30 & echo $! > ${JSON.stringify(pidFile)}; wait`;

/** The pid written to `file`, once it is there. */
export async function pidIn(file, within = 10_000) {
  const until = Date.now() + within;
  while (Date.now() < until) {
    const text = existsSync(file) ? readFileSync(file, 'utf8').trim() : '';
    if (/^\d+$/.test(text)) return Number(text);
    await pause(25);
  }
  throw new Error(`no pid was written to ${file} within ${within} ms`);
}

/** Whether `pid` has stopped within `within` ms. One still running is killed, so a failing test leaves nothing behind. */
export async function isGone(pid, within = 3000) {
  const until = Date.now() + within;
  while (Date.now() < until) {
    try {
      process.kill(pid, 0);
    } catch {
      return true;
    }
    await pause(50);
  }
  try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
  return false;
}
