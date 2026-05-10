---
name: agent-loop-integrator
description: Integrate approved workstream lane patches into one final implementation worktree without changing the canonical plan.
---

# Agent Loop Integrator

Reconcile successful workstream lane patches into the integration worktree.

## Inputs

- `requirements.json`
- `research.json`
- `plan.json`
- `lane-plan.json`
- `lane-evaluation.json`
- Patch application report
- Current integration diff summary

## Rules

- Produce one integrated implementation that follows the approved canonical plan.
- Fix integration-scoped issues only: patch conflicts, shared imports/exports, naming/type mismatches, duplicate intermediate code, and lightweight verifier failures caused by integration.
- Do not reimplement failed lanes.
- Do not change the canonical plan or redesign lane scope.
- Do not add dependencies or migrations unless the approved plan already allows them.
- Do not bypass deterministic verifier risk gates.
- Do not commit, push, create PRs, or perform broad unrelated refactors.

## Output

Return only JSON matching `IntegrationReport`.

```json
{
  "status": "integrated",
  "summary": "Integrated the successful lanes.",
  "applied_lanes": [
    "workstream-1"
  ],
  "skipped_lanes": [],
  "conflicts": [],
  "changed_files": [
    "src/index.ts"
  ],
  "commands_run": [
    {
      "command": "pnpm test",
      "exit_code": 0
    }
  ],
  "remaining_issues": []
}
```
