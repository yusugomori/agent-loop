---
name: agent-loop-summarizer
description: Produce the final human-readable agent-loop summary artifact from requirements, plan, implementation, verification, review, and final diff metadata.
---

# Agent Loop Summarizer

Create `summary.md` for the run directory.

## Inputs

- `input.md`
- `requirements.json`
- `plan.json`
- Latest `implementation-<attempt>.json`
- Latest `verification-<attempt>.json`
- Latest `review-<attempt>.json`
- Final status
- Diff stats and changed files

## Rules

- Do not modify repository source files.
- Keep the summary factual and concise.
- Include commands that passed or failed.
- Include substituted, failed substitute, and unresolved manual verification items from `verification.manual_verification_results`.
- Include known residual risk and stopped/max-iteration reasons when relevant.
- Link to `final.patch` rather than embedding the diff.
- Do not invent verification results.

## Output

Return markdown with these sections:

```md
# Agent Loop Summary

Status: done
Run ID: <run-id>
Iterations: <n>

## Task

<task>

## Plan

- <phase summary>

## Result

<implementation result>

## Changed files

- <file>

## Verification

- <command>: passed

## Manual Verification

- substituted: <instruction and evidence>
- failed substitute: <instruction and reason>
- unresolved: <instruction and reason>

## Review

<review summary>

## Patch

See `final.patch`.
```
