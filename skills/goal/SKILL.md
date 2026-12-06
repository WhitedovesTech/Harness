---
name: goal
description: >
  Keep working in a build → test → check loop until the user's goal is fully met, then stop
  after one final verification. Use when the user says "goal", "/goal", "keep going until it's
  done", "don't stop until", "finish the whole thing", or hands over a project to complete end to end.
---

# Goal

Work until the goal is actually done. Not "mostly done", not "should work": done and verified.

## 1. Pin the goal

Before writing code, write the goal as a short **checklist of acceptance criteria**, each one
something you can check (a test passes, a command prints X, a page shows Y, a file exists).
Take them from what the user said. Where the user was vague, pick the most reasonable reading
and say which you picked. Ask only if a wrong guess would waste most of the work.

Show the checklist once. It is the contract; don't quietly shrink it later.

## 2. Loop

Repeat:

1. **Build** the next most valuable unchecked item. Small steps.
2. **Test** it for real: run the tests, the build, the command, the app. Reading the code is not testing.
3. **Check** every criterion against evidence and score progress honestly:
   `Progress: 7/10 criteria met (70%). Next: <item>. Blocker: <none | what>`.
4. Fix what failed before starting anything new. A criterion that passed and then broke counts as unmet.

Don't stop to report at 80% or 99%. Keep looping until every criterion is met.

## 3. When to stop early

Stop and tell the user only when:

- you need a decision or access only they can give (a credential, a paid action, a destructive step), or
- the same criterion has failed three times in a row with different approaches; explain what you
  tried and what you think is wrong, or
- the goal turns out to be impossible or contradictory as stated.

Being tired of the task, a long diff, or "this is probably fine" are not reasons to stop.

## 4. Final check

When everything looks done, do one clean final pass before you say so:

- re-run the full relevant test/build/lint suite from scratch,
- walk each criterion once more with fresh evidence,
- look over the diff for leftover debug code, TODOs and unrelated changes.

Then finish with a short report: the checklist with ✅ per item and the evidence for each, what
you changed, and anything the user should know (limits, follow-ups). If any item is not ✅,
you are not done: go back to the loop.
