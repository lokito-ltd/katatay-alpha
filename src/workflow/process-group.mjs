/**
 * Starting a command so that everything it starts can be stopped with it.
 *
 * On macOS and Linux a child does not die with its parent, and a signal to one
 * process does not reach the processes it started. Two gaps followed:
 *
 * - `spawnSync(line, { shell: true, timeout })` stops only the shell at the
 *   time limit. A check run as `npm run --silent boundaries` kept running past
 *   its limit, with nobody waiting for it.
 * - A hook killed by its agent left the referee it had started running verify
 *   unseen, able to write evidence after the turn had ended.
 *
 * The answer is a process group per command, and someone alive to stop it.
 * `spawnSync` cannot start a child in a group of its own, and a process
 * blocked in `spawnSync` cannot run a signal handler, so a small program,
 * `process-guard.mjs`, sits between the caller and the command, in two roles:
 *
 * ```
 * caller ─spawnSync→ guard (watch) ─detached→ guard (lead, group G) → the command
 * ```
 *
 * - `watch` stays in the caller's group. On SIGTERM, SIGINT or SIGHUP, when
 *   its parent changes, or when the pid it was told to watch is gone, it kills
 *   group G. A `spawnSync` time limit sends it SIGTERM, so the limit now stops
 *   the whole command.
 * - `lead` heads group G. When its parent goes, even by SIGKILL, which no
 *   handler sees, it kills its own group. So a caller's whole group killed with
 *   SIGKILL still leaves nothing running in G.
 *
 * An async caller such as `runMutate` can start `lead` itself, detached, and
 * needs no `watch`.
 *
 * Both pass the command's result on as their own: its exit code, or its
 * signal raised on themselves, so a caller reads the run as if it had started
 * the command directly. stdin, stdout and stderr are inherited, never copied.
 *
 * The arguments, which the agent adapters' hooks build themselves because a
 * dependency rule keeps them from importing the referee:
 *
 * ```
 * process-guard.mjs <watch|lead> [--watch <pid>] (--shell <line> | -- <program> [args…])
 * ```
 *
 * The cost is a Node start per role: about 0.15 seconds each, measured on
 * 2026-12-08. That is why only long work is guarded: the checks, mutation and
 * the turn end, never a gate call on every tool use.
 */
import { spawn, spawnSync } from 'node:child_process';
import { constants } from 'node:os';
import { fileURLToPath } from 'node:url';

export const GUARD = fileURLToPath(new URL('./process-guard.mjs', import.meta.url));

/** How often a guard looks for its parent, in milliseconds. */
export const POLL_MS = 200;

/** The signals a guard answers by stopping its group. */
export const STOPPING = ['SIGTERM', 'SIGINT', 'SIGHUP'];

/** The guard's arguments for a shell line, in `role`. */
export function shellArgs(role, line) {
  return [GUARD, role, '--shell', line];
}

/**
 * `spawnSync` on a shell line, through the guard. `options` go to `spawnSync`
 * as they are, except `shell`, which the guard supplies.
 */
export function guardedSync(line, options = {}, run = spawnSync) {
  const { shell: _shell, ...rest } = options;
  return run(process.execPath, shellArgs('watch', line), rest);
}

/**
 * Reads the guard's arguments. Throws with a sentence naming the problem.
 *
 * @param {string[]} argv
 * @returns {{ role: 'watch' | 'lead', watch: number | null, command: { shell: string } | { program: string, args: string[] } }}
 */
export function parseGuardArgs(argv) {
  const [role, ...rest] = argv;
  if (role !== 'watch' && role !== 'lead') throw new Error(`the role must be watch or lead, not ${JSON.stringify(role)}`);
  let watch = null;
  if (rest[0] === '--watch') {
    watch = Number(rest[1]);
    if (!Number.isInteger(watch) || watch <= 0) throw new Error(`--watch needs a process id, not ${JSON.stringify(rest[1])}`);
    rest.splice(0, 2);
  }
  if (rest[0] === '--shell' && rest.length === 2) return { role, watch, command: { shell: rest[1] } };
  if (rest[0] === '--' && rest.length >= 2) return { role, watch, command: { program: rest[1], args: rest.slice(2) } };
  throw new Error('give the command as --shell <line> or -- <program> [args…]');
}

/** The guard's arguments for `command` in `role`, with no `--watch`. */
function commandArgs(command) {
  return 'shell' in command ? ['--shell', command.shell] : ['--', command.program, ...command.args];
}

/**
 * What a guard needs from its process, replaceable so the roles run in a
 * test's own process.
 */
export function processDeps(proc = process) {
  return {
    pid: proc.pid,
    execPath: proc.execPath,
    ppid: () => proc.ppid,
    spawn,
    kill: (pid, signal) => proc.kill(pid, signal),
    on: (signal, handler) => proc.on(signal, handler),
    off: (signal) => proc.removeAllListeners(signal),
    every: (ms, tick) => setInterval(tick, ms).unref(),
    exit: (code) => proc.exit(code),
    warn: (text) => proc.stderr.write(text),
  };
}

/** Kills a group, which may already be gone. */
function killGroup(deps, pid) {
  try {
    deps.kill(-pid, 'SIGKILL');
  } catch (error) {
    if (error.code !== 'ESRCH') throw error;
  }
}

/** Whether `pid` is a running process. `EPERM` means it runs as another user. */
function alive(deps, pid) {
  try {
    deps.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

/**
 * Ends this process as the command ended: with its code, or by its signal.
 * The guard's own handlers go first, so the signal does what it would have
 * done to the command. A signal Node ignores, such as SIGPIPE, leaves the
 * process running, so the shell's convention, 128 plus its number, follows.
 */
function endAs(deps, code, signal) {
  if (signal === null) return deps.exit(code ?? 1);
  for (const name of STOPPING) deps.off(name);
  deps.kill(deps.pid, signal);
  return deps.exit(128 + (constants.signals[signal] ?? 0));
}

/**
 * Starts `child` and passes its end on, and calls `stop` when the parent is
 * gone or a stopping signal arrives. Shared by both roles.
 */
function guard(deps, child, { watch, stop }) {
  const parent = deps.ppid();
  deps.every(POLL_MS, () => {
    if (deps.ppid() !== parent || (watch !== null && !alive(deps, watch))) stop(null);
  });
  for (const name of STOPPING) deps.on(name, () => stop(name));
  child.on('error', (error) => {
    deps.warn(`process-guard: could not start the command: ${error.message}\n`);
    deps.exit(127);
  });
  child.on('exit', (code, signal) => endAs(deps, code, signal));
}

/**
 * The `watch` role: starts `lead` in a group of its own and stops that group
 * when the caller goes or a stopping signal arrives.
 */
export function watchRole({ watch, command }, deps = processDeps()) {
  const leader = deps.spawn(deps.execPath, [GUARD, 'lead', ...commandArgs(command)], { detached: true, stdio: 'inherit' });
  guard(deps, leader, {
    watch,
    stop: (signal) => {
      killGroup(deps, leader.pid);
      if (signal === null) return deps.exit(1);
      return endAs(deps, null, signal);
    },
  });
  return leader;
}

/**
 * The `lead` role: started detached, so it heads a group, and runs the
 * command in it. When its parent goes, or a stopping signal arrives, it kills
 * the group, itself included.
 */
export function leadRole({ watch, command }, deps = processDeps()) {
  let child;
  try {
    child = 'shell' in command
      ? deps.spawn(command.shell, { shell: true, stdio: 'inherit' })
      : deps.spawn(command.program, command.args, { stdio: 'inherit' });
  } catch (error) {
    // Node refuses some commands before starting anything, such as an empty one.
    deps.warn(`process-guard: could not start the command: ${error.message}\n`);
    return deps.exit(127);
  }
  guard(deps, child, { watch, stop: () => killGroup(deps, deps.pid) });
  return child;
}

/** The guard program: reads its arguments and takes its role. */
export function runGuard(argv, deps = processDeps()) {
  let parsed;
  try {
    parsed = parseGuardArgs(argv);
  } catch (error) {
    deps.warn(`process-guard: ${error.message}\n`);
    return deps.exit(2);
  }
  return parsed.role === 'watch' ? watchRole(parsed, deps) : leadRole(parsed, deps);
}
