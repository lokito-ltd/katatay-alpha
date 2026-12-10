---
status: active
---

When Katatay stops a command, or the hook that started Katatay is stopped, every process that command or hook started stops too, and nothing more is written to the logbook.

## Scenarios

- [AC0078.1] A check stopped at its time limit leaves no process it started running.
- [AC0078.2] A mutation run stopped by its backstop leaves no process it started running, including those in groups of their own.
- [AC0078.3] A verify interrupted during mutation leaves no mutation process running.
- [AC0078.4] A turn-end hook killed during verify leaves no process it started running, and nothing is added to the logbook after it.

## Why

On macOS and Linux a child does not die with its parent, and a signal to one
process does not reach the processes it started. A time limit that stopped
only a check's shell left the real tool running with nobody waiting for it. A
mutation run stopped by its backstop left Stryker's workers running, and
Stryker could write its report after the next run had cleared it. A hook its
agent killed left the referee running verify unseen, able to append evidence
after the turn had ended, which nobody would read as part of the turn.

The guarantee is about Katatay's own commands and the groups the shipped
adapters start. A language adapter's mutation command that starts a process
group of its own must stop it when its parent goes, as
`src/adapters/README.md` says.
