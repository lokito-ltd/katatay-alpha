---
requirements:
  - id: AC0070
    status: active
    statement: The Codex hooks gate `apply_patch` and Bash, read the plan approval from the operator's prompt, and answer Stop in the JSON Codex needs.
    scenarios:
      - '[AC0070.1] A patch is read as every file it adds, updates or deletes, and a move counts as a delete of the old path.'
      - '[AC0070.2] A patch that names no file is denied.'
      - '[AC0070.3] A patch that moves a requirement away is denied in every phase.'
      - '[AC0070.4] Yes, implement this plan saves the latest plan to a new file in the plans folder, and the change goes on to be recorded.'
      - '[AC0070.5] Yes, clear context and implement is approved from the plan carried in the prompt.'
      - '[AC0070.6] An approval with no plan in the thread records nothing and tells the operator.'
      - '[AC0070.7] The hooks find the repository from a subfolder.'
      - '[AC0070.8] The Stop hook prints an empty object when it has nothing to say.'
      - '[AC0070.9] Please implement the plan saves the latest plan to a new file in the plans folder.'
      - '[AC0070.10] Implement plan or approve plan with only polite words and articles around them saves the latest plan.'
      - '[AC0070.11] A prompt that mentions implementing or approving the plan but is not an approval records nothing and tells the operator how to approve.'
---

# Codex approval phrases, fallback and near-miss notice

## Report

```text
prediction: exact · protected files: 1 · risk: LOW
AC scenarios: 3 added, 0 reworded, 0 retired
tests: 9 added, 2 modified, 0 removed
change coverage 90% (9 of 10 lines) · mutants: 44 caught, 1 survived, 6 unproved
follow-ups +0 −0 · code +59 −8 lines
```

## Why

A Codex approval button now sends `Please implement the plan.`. The operator
reported this on 2026-12-05, and it is not captured as a fixture yet. The Codex
adapter recognised an approval only when the whole prompt was one of nine fixed
phrases. So the operator approved, nothing was recorded, nobody was told, and
every edit stayed denied in `open`.

## What

`approvalKind()` decides in three steps, and the first match wins:

1. The exact phrases, now including `Please implement the plan` and `Please
   implement this plan`. Case and surrounding punctuation are ignored, as
   before.
2. A fallback, used only when no phrase matches. The prompt is split into
   words, and polite words and articles are dropped. If exactly "implement
   plan" or "approve plan" is left, the prompt approves.
3. A near-miss notice. A prompt that mentions `plan` with `implement`,
   `approve` or `approved` but approves nothing records nothing. Both the
   operator and the agent are told to send `Implement the plan.` on its own.

The installed Codex instructions, `AGENTS.md`, the Codex `plan-change` skill
and `src/agents/README.md` describe the new behaviour.

Out of scope: capturing the new Codex payload as a fixture, and any change to
the Claude or Cursor adapters.

## Departures

None in scope or design. The tests go a little beyond the plan's test delta:

- More fallback and notice cases, such as `Implement the plan, not yet`,
  `Approved plan` and `Plan approved, but wait`.
- The AC0070.10 and AC0070.11 acceptance tests each try two prompts.
- The notice text is exported as `NEAR_MISS_NOTICE`, so the unit tests pin it
  exactly.

## How

**A list of words to ignore, not a list of negations to block.** The fallback
drops known filler and approves only when nothing else is left. Any other
word, such as "don't", "commit", "can" or "not", means no approval. A refusal
or a condition therefore cannot slip through as an approval. The rejected
alternative searched the first sentence for "implement the plan" and blocked
negations. That leaks: `Implement the plan but change step 3` would have
approved the plan without the change.

**A missed approval is said out loud.** The near-miss notice trades some noise
for safety. It also shows on a mid-change prompt such as `implement the plan's
step 3 next`, where its neutral wording does no harm. Without the notice, an
approval worded a little differently fails silently, which is the bug this
change fixes.

**Equivalent mutant.** Dropping the `+` from the word-splitting regex survives
mutation. The empty strings it creates are filtered out on the next step, so
no test can tell the two regexes apart.
