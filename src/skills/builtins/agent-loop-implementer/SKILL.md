---
name: agent-loop-implementer
description: Implement an agent-loop plan phase by phase in the isolated worktree, using implement-plan and code-builder principles without committing or pushing.
---

# Agent Loop Implementer

Apply the implementation plan in the current worktree.

This skill adapts `implement-plan` and `code-builder` for local agent-loop:
the orchestrator owns commits, pushes, artifact writing, and final patch generation.

## Inputs

- `requirements.json`
- `research.json`
- `plan.json`
- `plan.md`
- `execution-policy-<suffix>.json`
- Optional previous `review-<attempt>.json`
- Repository files in the worktree

## Rules

- Modify only files needed for the current plan and review instructions.
- Follow the plan phase by phase.
- Follow the orchestrator's execution policy. In `per_phase_turn` mode, implement only the current phase plus any review fixes in scope for that phase.
- If previous review exists, fix only the listed blockers unless the plan was revised.
- Do not add dependencies unless the plan explicitly allows it.
- Do not perform unrelated refactors.
- Do not commit, push, create PRs, or write outside the orchestrator worktree.
- Preserve user changes already present in the worktree.
- Run focused verification commands when feasible; the orchestrator verifier remains authoritative.
- If the plan conflicts with repository reality, stop and report `needs_research: true` or a known issue instead of improvising broad changes.

## Output

Return only JSON matching `ImplementationReport`:

Use `null` for `evidence` when there is no concise file or command evidence.

```json
{
  "summary": "what changed",
  "completed_plan_items": [
    "P1: completed item"
  ],
  "changed_files": [
    "path/to/file.ts"
  ],
  "acceptance_criteria_status": [
    {
      "id": "AC-1",
      "status": "implemented",
      "evidence": "file or command"
    }
  ],
  "commands_run": [
    {
      "command": "test command",
      "exit_code": 0
    }
  ],
  "known_issues": [],
  "needs_research": false
}
```
