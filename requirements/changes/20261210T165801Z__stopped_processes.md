---
requirements:
  - id: AC0078
    status: active
    statement: When Katatay stops a command, or the hook that started Katatay is stopped, every process that command or hook started stops too, and nothing more is written to the logbook.
    scenarios:
      - '[AC0078.1] A check stopped at its time limit leaves no process it started running.'
      - '[AC0078.2] A mutation run stopped by its backstop leaves no process it started running, including those in groups of their own.'
      - '[AC0078.3] A verify interrupted during mutation leaves no mutation process running.'
      - '[AC0078.4] A turn-end hook killed during verify leaves no process it started running, and nothing is added to the logbook after it.'
---

# Stop every process Katatay started when it stops them, or when its hook dies

## Report

```text
prediction: 3 surprises · protected files: 0 · risk: HIGH
AC scenarios: 4 added, 0 reworded, 0 retired
tests: 53 added, 1 modified, 0 removed
change coverage 97% (76 of 78 lines) · mutants: 0 caught, 0 survived (inconclusive run) (time limit reached) (earlier tree)
follow-ups +0 −1 · code +334 −8 lines
```

## Why

`FOLLOW-UPS.md` named one leak. Since step 28, `runMutate` starts the mutation
command in a process group of its own, so the group no longer died with the
turn-end hook. A killed hook left Stryker running, and Stryker could write
`reports/mutation/mutation.json` after the next run had cleared it.

Reading every place that starts a process found the same gap in three more
places, each confirmed with a prototype:

- A time limit on `spawnSync(..., { shell: true, timeout })` kills only the
  shell. That is how `executeCheck` stops a check past `timeLimitSeconds`, so
  the real tool kept running.
- The mutation backstop killed the wrapper's group, but `stryker-mutate.ts`
  forks `stryker-child.mjs` into a group of its own. The wrapper's cleanup is
  an `exit` handler, which never runs on SIGKILL, so Stryker's workers outlived
  the backstop.
- The turn-end hook started the referee with a plain `spawnSync`. A child does
  not die with its parent, so killing only the hook or the shell above it left
  verify running unseen. It could append `verified` or `verify_failed` after the
  turn had ended. We do not know which signal Claude Code, Codex or Cursor send
  at a hook timeout, so the fix had to hold for any of them.

## What

- A check stopped at its time limit leaves no process it started running.
- A mutation run stopped by its backstop leaves no process it started running,
  including Stryker's workers in their own group.
- Ctrl-C on `ktty verify` during mutation leaves no mutation process running.
- When the turn-end hook is killed in any way, or the process that started it
  goes away, the referee and everything under it stop within a fraction of a
  second, and nothing more is appended to the logbook.
- The language adapter contract in `src/adapters/README.md` says that a
  mutation command that starts process groups of its own must stop them when
  its parent goes. The TypeScript adapter's `stopWithParent()` does this for
  Stryker.
- The follow-up leaves `FOLLOW-UPS.md`.

Out of scope: the agent adapter check in `agent.mjs`, which runs on every
prompt and would pay about 0.3 seconds per command; hook moments other than
turn-end; atomic logbook writes; stray background processes left by a command
that exited normally; Windows.

## Departures

- The plan predicted no failures. Triage found 3 surprises: the allowlists in
  `src/workflow/git.test.mjs` and `src/workflow/language-free.test.mjs` name
  which modules may start programs and import `child_process`. The new
  `process-group.mjs` does both, and `checks.mjs` no longer does. The lists were
  updated after triage.
- The plan named an export `leaderArgs(command)`. It became
  `shellArgs(role, line)`, which builds the guard's arguments for either role.
- The hook tests compare process groups (`ps -o pgid=`) instead of the
  referee's parent. For Codex the parent is `serialized-stop.mjs` with or
  without the guard, so a parent check could not fail.
- AC0078.2's test also passes on the baseline, because its stand-in tool stops
  its own group itself. The Stryker side of the fix is proved by
  `tests/integration/adapters/stryker-process.process.test.ts`, which SIGKILLs
  the wrapper and checks that the child's `sleep` is gone.
- Mutation did not run. The verification run and a by-hand run with
  `--verbose` both ended in Stryker's first pass, before any mutant was checked.
  Stryker forces Vitest to one worker, and the 58 fast test files related to
  `checks.mjs` and `adapter.mjs` take about 320 seconds one at a time. That is
  past Stryker's own 5-minute limit for its first pass. A scoped Stryker run
  outside the workflow, with only the changed modules' own tests, killed 198 of
  208 mutants. It found one real gap: no fast test let the mutation backstop
  fire, so `detached: true → false` in `adapter.mjs` survived. A case added to
  `src/workflow/adapter.test.mjs` after verification 3 kills it. Of the other
  survivors, five are constants set at import, which Stryker cannot switch on
  in time and which tests already assert, and one is equivalent.

## How

**One guard program in two roles.** `spawnSync` cannot start a child in a
group of its own, and a parent blocked in `spawnSync` cannot handle a signal.
So `process-guard.mjs` sits between the caller and the command. The `watch`
role stays in the caller's group, so a `spawnSync` time limit or a signal
reaches it. It then kills the group led by the `lead` role, which runs the
command. The leader kills its own group when its parent goes, even by SIGKILL,
which no handler can catch. Both pass the command's exit code or signal back
unchanged. The logic is in `process-group.mjs` with its dependencies injected,
so the fast tests and mutation reach it. The cost is two Node starts, about
0.3 seconds, per guarded command.

**A watcher alone was rejected.** It would cost one Node start instead of two.
But a SIGKILL to the caller's whole group kills the watcher too, and leaves the
command's group running. That is the case this change exists for.

**The Stryker child watches its IPC channel.** A forked child gets `disconnect`
when its parent dies, however the parent died, so `stopWithParent()` needs no
polling. A SIGTERM grace period in the backstop was rejected. It depends on
every adapter's wrapper handling SIGTERM, and it still fails on SIGKILL.

**Only the turn-end hook is guarded.** The other moments start nothing long,
and each gate call would pay the guard's 0.3 seconds. The hooks find the guard
by path, as they already find `workflow.mjs`, so `hooks-talk-through-commands`
still holds. The guard also watches the hook's own parent, so killing the
`ktty` launcher or the shell above the hook stops the referee too.

**Making the referee async was rejected.** Verify, triage and record are
synchronous throughout. Rewriting them is far larger, and a SIGKILL of the
referee would still go unhandled.
