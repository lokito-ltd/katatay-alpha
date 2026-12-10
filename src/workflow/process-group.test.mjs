import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import {
  GUARD, POLL_MS, STOPPING, guardedSync, leadRole, parseGuardArgs, processDeps, runGuard, shellArgs, watchRole,
} from './process-group.mjs';

/**
 * A stand-in for the guard's process. `alive` lists the pids a `kill(pid, 0)`
 * finds; `refuse` maps a pid to the error code its `kill` throws. Every call is
 * kept in order, so a case can check what happened and in what order.
 */
function fakeProcess({ ppid = 10, pid = 20, alive = [], refuse = {}, spawnThrows = null } = {}) {
  const state = { ppid };
  const calls = [];
  const handlers = {};
  const children = [];
  let tick = null;
  const deps = {
    pid,
    execPath: '/bin/node',
    ppid: () => state.ppid,
    spawn: (...args) => {
      calls.push(['spawn', ...args]);
      if (spawnThrows) throw new Error(spawnThrows);
      const child = Object.assign(new EventEmitter(), { pid: 30 + children.length });
      children.push(child);
      return child;
    },
    kill: (target, signal) => {
      calls.push(['kill', target, signal]);
      if (refuse[target]) throw Object.assign(new Error(refuse[target]), { code: refuse[target] });
      if (signal === 0 && !alive.includes(target)) throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' });
    },
    on: (signal, handler) => { handlers[signal] = handler; },
    off: (signal) => { calls.push(['off', signal]); delete handlers[signal]; },
    every: (ms, callback) => { calls.push(['every', ms]); tick = callback; },
    exit: (code) => { calls.push(['exit', code]); },
    warn: (text) => { calls.push(['warn', text]); },
  };
  return {
    deps, calls, handlers, children, state,
    tick: () => tick(),
    since: (from) => calls.slice(from),
  };
}

describe('the guard\'s arguments', () => {
  it('read a shell line', () => {
    expect(parseGuardArgs(['watch', '--shell', 'npm test'])).toEqual({ role: 'watch', watch: null, command: { shell: 'npm test' } });
  });

  it('read a program and its arguments after --', () => {
    expect(parseGuardArgs(['lead', '--', '/bin/node', 'a.mjs', 'on', 'turn-end']))
      .toEqual({ role: 'lead', watch: null, command: { program: '/bin/node', args: ['a.mjs', 'on', 'turn-end'] } });
    expect(parseGuardArgs(['lead', '--', 'true'])).toEqual({ role: 'lead', watch: null, command: { program: 'true', args: [] } });
  });

  it('read a pid to watch before the command', () => {
    expect(parseGuardArgs(['watch', '--watch', '412', '--', 'x'])).toEqual({ role: 'watch', watch: 412, command: { program: 'x', args: [] } });
  });

  it('refuse a role other than watch or lead', () => {
    expect(() => parseGuardArgs(['guard', '--shell', 'x'])).toThrow('the role must be watch or lead, not "guard"');
    expect(() => parseGuardArgs([])).toThrow('the role must be watch or lead, not undefined');
  });

  it('refuse a watched pid that is not a positive whole number', () => {
    for (const value of ['0', '-3', '1.5', 'abc', undefined]) {
      expect(() => parseGuardArgs(['watch', '--watch', value, '--shell', 'x']), String(value))
        .toThrow(`--watch needs a process id, not ${JSON.stringify(value)}`);
    }
  });

  it('refuse a missing or malformed command', () => {
    const problem = 'give the command as --shell <line> or -- <program> [args…]';
    expect(() => parseGuardArgs(['watch'])).toThrow(problem);
    expect(() => parseGuardArgs(['watch', '--shell'])).toThrow(problem);
    expect(() => parseGuardArgs(['watch', '--shell', 'a', 'b'])).toThrow(problem);
    expect(() => parseGuardArgs(['watch', '--'])).toThrow(problem);
    expect(() => parseGuardArgs(['watch', 'npm', 'test'])).toThrow(problem);
  });

  it('are built for a shell line in a role', () => {
    expect(GUARD).toMatch(/src\/workflow\/process-guard\.mjs$/);
    expect(shellArgs('lead', 'npm test')).toEqual([GUARD, 'lead', '--shell', 'npm test']);
  });
});

describe('guardedSync', () => {
  it('starts the watcher on the line with the caller\'s options, less shell', () => {
    const seen = [];
    const answer = { status: 0 };
    const result = guardedSync('npm test', { shell: true, cwd: '/repo', timeout: 5000, encoding: 'utf8' }, (...args) => { seen.push(args); return answer; });
    expect(result).toBe(answer);
    expect(seen).toEqual([[process.execPath, [GUARD, 'watch', '--shell', 'npm test'], { cwd: '/repo', timeout: 5000, encoding: 'utf8' }]]);
  });

  it('works with no options', () => {
    const seen = [];
    guardedSync('true', undefined, (...args) => { seen.push(args); return {}; });
    expect(seen[0][2]).toEqual({});
  });
});

describe('the watch role', () => {
  it('starts the leader detached, with the command, and polls its parent', () => {
    const fake = fakeProcess();
    const leader = watchRole({ watch: null, command: { shell: 'npm test' } }, fake.deps);
    expect(leader).toBe(fake.children[0]);
    expect(fake.calls).toEqual([
      ['spawn', '/bin/node', [GUARD, 'lead', '--shell', 'npm test'], { detached: true, stdio: 'inherit' }],
      ['every', POLL_MS],
    ]);
    expect(POLL_MS).toBe(200);
    expect(Object.keys(fake.handlers).sort()).toEqual([...STOPPING].sort());
    expect(STOPPING).toEqual(['SIGTERM', 'SIGINT', 'SIGHUP']);
  });

  it('passes a program and its arguments to the leader after --', () => {
    const fake = fakeProcess();
    watchRole({ watch: 99, command: { program: '/bin/node', args: ['w.mjs', 'on', 'turn-end'] } }, fake.deps);
    expect(fake.calls[0]).toEqual(['spawn', '/bin/node', [GUARD, 'lead', '--', '/bin/node', 'w.mjs', 'on', 'turn-end'], { detached: true, stdio: 'inherit' }]);
  });

  it('kills the leader\'s group on each stopping signal, then dies by that signal', () => {
    for (const [signal, number] of [['SIGTERM', 15], ['SIGINT', 2], ['SIGHUP', 1]]) {
      const fake = fakeProcess();
      watchRole({ watch: null, command: { shell: 'x' } }, fake.deps);
      const from = fake.calls.length;
      fake.handlers[signal]();
      expect(fake.since(from), signal).toEqual([
        ['kill', -30, 'SIGKILL'],
        ['off', 'SIGTERM'], ['off', 'SIGINT'], ['off', 'SIGHUP'],
        ['kill', 20, signal],
        ['exit', 128 + number],
      ]);
    }
  });

  it('kills the leader\'s group and exits 1 when its parent changes', () => {
    const fake = fakeProcess({ ppid: 10 });
    watchRole({ watch: null, command: { shell: 'x' } }, fake.deps);
    const from = fake.calls.length;
    fake.tick();
    expect(fake.since(from)).toEqual([]);
    fake.state.ppid = 1;
    fake.tick();
    expect(fake.since(from)).toEqual([['kill', -30, 'SIGKILL'], ['exit', 1]]);
  });

  it('kills the leader\'s group when the watched pid is gone, and not while it runs', () => {
    const running = fakeProcess({ alive: [77] });
    watchRole({ watch: 77, command: { shell: 'x' } }, running.deps);
    const from = running.calls.length;
    running.tick();
    expect(running.since(from)).toEqual([['kill', 77, 0]]);

    const gone = fakeProcess({ alive: [] });
    watchRole({ watch: 77, command: { shell: 'x' } }, gone.deps);
    const start = gone.calls.length;
    gone.tick();
    expect(gone.since(start)).toEqual([['kill', 77, 0], ['kill', -30, 'SIGKILL'], ['exit', 1]]);
  });

  it('counts a watched pid it may not signal as running', () => {
    const fake = fakeProcess({ refuse: { 77: 'EPERM' } });
    watchRole({ watch: 77, command: { shell: 'x' } }, fake.deps);
    const from = fake.calls.length;
    fake.tick();
    expect(fake.since(from)).toEqual([['kill', 77, 0]]);
  });

  it('is not stopped by a leader group that is already gone', () => {
    const fake = fakeProcess({ refuse: { [-30]: 'ESRCH' } });
    watchRole({ watch: null, command: { shell: 'x' } }, fake.deps);
    fake.state.ppid = 1;
    fake.tick();
    expect(fake.calls.at(-1)).toEqual(['exit', 1]);
  });

  it('throws when the group cannot be killed for another reason', () => {
    const fake = fakeProcess({ refuse: { [-30]: 'EPERM' } });
    watchRole({ watch: null, command: { shell: 'x' } }, fake.deps);
    fake.state.ppid = 1;
    expect(() => fake.tick()).toThrow('EPERM');
  });

  it('exits with the leader\'s code', () => {
    const fake = fakeProcess();
    const leader = watchRole({ watch: null, command: { shell: 'x' } }, fake.deps);
    const from = fake.calls.length;
    leader.emit('exit', 3, null);
    expect(fake.since(from)).toEqual([['exit', 3]]);
  });

  it('dies by the leader\'s signal, its own handlers dropped first', () => {
    const fake = fakeProcess();
    const leader = watchRole({ watch: null, command: { shell: 'x' } }, fake.deps);
    const from = fake.calls.length;
    leader.emit('exit', null, 'SIGTERM');
    expect(fake.since(from)).toEqual([['off', 'SIGTERM'], ['off', 'SIGINT'], ['off', 'SIGHUP'], ['kill', 20, 'SIGTERM'], ['exit', 143]]);
  });

  // Node ignores SIGPIPE, so raising it leaves the guard running. The exit
  // after it says the same as a shell would.
  it('exits 128 plus the signal\'s number when raising it did not end the process', () => {
    const fake = fakeProcess();
    const leader = watchRole({ watch: null, command: { shell: 'x' } }, fake.deps);
    leader.emit('exit', null, 'SIGPIPE');
    expect(fake.calls.at(-1)).toEqual(['exit', 141]);
  });

  it('exits 128 for a signal Node has no number for', () => {
    const fake = fakeProcess();
    const leader = watchRole({ watch: null, command: { shell: 'x' } }, fake.deps);
    leader.emit('exit', null, 'SIGNOTHING');
    expect(fake.calls.at(-1)).toEqual(['exit', 128]);
  });

  it('exits 1 when the leader ended with neither a code nor a signal', () => {
    const fake = fakeProcess();
    const leader = watchRole({ watch: null, command: { shell: 'x' } }, fake.deps);
    leader.emit('exit', null, null);
    expect(fake.calls.at(-1)).toEqual(['exit', 1]);
  });

  it('says so and exits 127 when the leader could not start', () => {
    const fake = fakeProcess();
    const leader = watchRole({ watch: null, command: { shell: 'x' } }, fake.deps);
    const from = fake.calls.length;
    leader.emit('error', new Error('spawn ENOENT'));
    expect(fake.since(from)).toEqual([['warn', 'process-guard: could not start the command: spawn ENOENT\n'], ['exit', 127]]);
  });
});

describe('the lead role', () => {
  it('runs a shell line through a shell, with its own output', () => {
    const fake = fakeProcess();
    const child = leadRole({ watch: null, command: { shell: 'npm test' } }, fake.deps);
    expect(child).toBe(fake.children[0]);
    expect(fake.calls).toEqual([['spawn', 'npm test', { shell: true, stdio: 'inherit' }], ['every', POLL_MS]]);
    expect(Object.keys(fake.handlers).sort()).toEqual([...STOPPING].sort());
  });

  it('runs a program with its arguments, without a shell', () => {
    const fake = fakeProcess();
    leadRole({ watch: null, command: { program: '/bin/node', args: ['w.mjs'] } }, fake.deps);
    expect(fake.calls[0]).toEqual(['spawn', '/bin/node', ['w.mjs'], { stdio: 'inherit' }]);
  });

  it('kills its own group when its parent changes', () => {
    const fake = fakeProcess({ ppid: 10, pid: 20 });
    leadRole({ watch: null, command: { shell: 'x' } }, fake.deps);
    const from = fake.calls.length;
    fake.state.ppid = 1;
    fake.tick();
    expect(fake.since(from)).toEqual([['kill', -20, 'SIGKILL']]);
  });

  it('kills its own group on a stopping signal', () => {
    for (const signal of STOPPING) {
      const fake = fakeProcess({ pid: 20 });
      leadRole({ watch: null, command: { shell: 'x' } }, fake.deps);
      const from = fake.calls.length;
      fake.handlers[signal]();
      expect(fake.since(from), signal).toEqual([['kill', -20, 'SIGKILL']]);
    }
  });

  it('kills its own group when the watched pid is gone', () => {
    const fake = fakeProcess({ pid: 20, alive: [] });
    leadRole({ watch: 55, command: { shell: 'x' } }, fake.deps);
    const from = fake.calls.length;
    fake.tick();
    expect(fake.since(from)).toEqual([['kill', 55, 0], ['kill', -20, 'SIGKILL']]);
  });

  it('passes the command\'s code and signal on', () => {
    const coded = fakeProcess();
    leadRole({ watch: null, command: { shell: 'x' } }, coded.deps).emit('exit', 0, null);
    expect(coded.calls.at(-1)).toEqual(['exit', 0]);

    const signalled = fakeProcess();
    leadRole({ watch: null, command: { shell: 'x' } }, signalled.deps).emit('exit', null, 'SIGKILL');
    expect(signalled.calls.slice(-2)).toEqual([['kill', 20, 'SIGKILL'], ['exit', 137]]);
  });

  it('says so and exits 127 when Node refuses the command before starting it', () => {
    const fake = fakeProcess({ spawnThrows: 'The argument \'file\' cannot be empty' });
    expect(leadRole({ watch: null, command: { shell: '' } }, fake.deps)).toBeUndefined();
    expect(fake.calls.slice(1)).toEqual([
      ['warn', 'process-guard: could not start the command: The argument \'file\' cannot be empty\n'],
      ['exit', 127],
    ]);
    expect(fake.handlers).toEqual({});
  });
});

describe('the guard program', () => {
  it('takes the role its arguments name', () => {
    const watcher = fakeProcess();
    runGuard(['watch', '--shell', 'x'], watcher.deps);
    expect(watcher.calls[0][2]).toEqual([GUARD, 'lead', '--shell', 'x']);

    const leader = fakeProcess();
    runGuard(['lead', '--shell', 'x'], leader.deps);
    expect(leader.calls[0]).toEqual(['spawn', 'x', { shell: true, stdio: 'inherit' }]);
  });

  it('says what is wrong with its arguments and exits 2', () => {
    const fake = fakeProcess();
    runGuard(['nope'], fake.deps);
    expect(fake.calls).toEqual([['warn', 'process-guard: the role must be watch or lead, not "nope"\n'], ['exit', 2]]);
  });
});

describe('processDeps', () => {
  it('maps each need to the process it is given', () => {
    const seen = [];
    const proc = Object.assign(new EventEmitter(), {
      pid: 5,
      ppid: 4,
      execPath: '/n',
      kill: (...args) => seen.push(['kill', ...args]),
      exit: (code) => seen.push(['exit', code]),
      stderr: { write: (text) => seen.push(['stderr', text]) },
    });
    const deps = processDeps(proc);
    expect([deps.pid, deps.execPath, deps.ppid()]).toEqual([5, '/n', 4]);
    proc.ppid = 1;
    expect(deps.ppid()).toBe(1);
    deps.kill(-5, 'SIGKILL');
    deps.exit(3);
    deps.warn('w');
    const handler = () => {};
    deps.on('SIGTERM', handler);
    expect(proc.listeners('SIGTERM')).toEqual([handler]);
    deps.off('SIGTERM');
    expect(proc.listenerCount('SIGTERM')).toBe(0);
    expect(seen).toEqual([['kill', -5, 'SIGKILL'], ['exit', 3], ['stderr', 'w']]);
  });

  it('polls with a timer that does not keep the process alive', () => {
    const timer = processDeps().every(60_000, () => {});
    try {
      expect(timer.hasRef()).toBe(false);
    } finally {
      clearInterval(timer);
    }
  });
});
