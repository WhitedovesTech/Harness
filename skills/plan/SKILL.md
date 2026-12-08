---
name: plan
description: >
  Turn a request into a crisp implementation plan before any code is written: goal, constraints,
  files, ordered steps, risks, and how to verify. Use when the user says "plan", "/plan", "make a
  plan", "how would you implement", "design this first", or hands over a change large enough that
  a wrong first move would be expensive.
argument-hint: "[what to plan]"
---

# Plan

Produce a plan someone else could execute without asking you a question. Do not edit files, run migrations, or start implementing. Read, search, and think; the only output is the plan.

## 1. Ground it in the code

Read the code the request touches before writing anything. Find the real entry points, the existing helper or pattern that already does part of the job, the tests nearby, and the docs or conventions that govern the area (`AGENTS.md`, `CLAUDE.md`, READMEs).

- Every file and symbol in the plan must be one you opened or searched for. Never invent a path.
- If the request is ambiguous in a way that changes the plan, ask at most three questions, each with your recommended answer. If a wrong guess is cheap to undo, pick the most reasonable reading and say which one you picked.
- If the work splits into independent parts, plan each part and say which can run in parallel.

## 2. Write the plan

Use exactly these sections, in this order. Skip none; write "None" where a section is empty.

**Goal** — One or two sentences: the outcome the user will see, and the definition of done. State it as behavior, not as work.

**Constraints** — What must stay true: compatibility, performance, platforms or surfaces that must keep working, conventions from the repo, things explicitly out of scope. Include what you decided _not_ to do and why.

**Files** — A list of `path` — what changes there and why. Group by area. Include tests, fixtures, docs, config, translations, and generated files the change will force. Mark new files as new.

**Steps** — A numbered list in execution order. Each step is one reviewable change that leaves the project working: what to do, in which file, and the result to expect. Put the riskiest or most uncertain step first so a wrong assumption surfaces early. Name any step that must wait for another.

**Risks** — The ways this could go wrong: data loss, breaking callers, race conditions, unclear requirements, missing access. For each, give the mitigation or the check that would catch it. Call out assumptions you could not verify.

**Verification** — The exact commands and manual checks that prove it works: tests to add or run, typecheck and lint commands, and what to look at in a running app. Say which check proves each part of the Goal. Include one check that would fail if the change were wrong.

## 3. Quality bar

- Concrete over generic. "Add a `retryCount` field to `JobRecord` in `jobs/types.ts` and thread it through `runJob`" beats "update the data model".
- The smallest plan that fully solves the request. Cut steps nobody needs; name tempting extras under Constraints as out of scope.
- No code dumps. Short snippets only where a signature or shape is the decision.
- Every step traces to the Goal, and every part of the Goal is covered by a step and a verification.
- Length matches the task. A small change gets a half-page plan, not ten sections of filler.

## 4. Hand off

End with one line asking whether to proceed. Wait for the go-ahead before changing anything. If the user approves, follow the plan step by step and tell them when reality forces a change to it.
