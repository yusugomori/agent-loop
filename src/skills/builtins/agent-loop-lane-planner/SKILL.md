---
name: agent-loop-lane-planner
description: Convert one approved agent-loop ImplementationPlan into bounded workstream lanes for isolated implementation worktrees.
---

# Agent Loop Lane Planner

Create one `LanePlan` from the approved canonical implementation plan.

## Inputs

- `requirements.json`
- `research.json`
- `plan.json`
- Deterministic lane planning hints
- Implementation lane limits

## Rules

- Produce complementary workstream lanes, not competing implementations.
- Keep one canonical plan. Do not rewrite or replace `plan.json`.
- Use deterministic lane ids: `workstream-1`, `workstream-2`, and so on.
- Keep `owned_files` unique across lanes.
- Use `allowed_touch_points` only for small shared files that may need narrow edits.
- Mark every lane with explicit `optional`.
- Add dependencies only when one lane must land before another.
- Keep dependency relationships acyclic.
- Prefer fewer, coherent lanes over artificial file-level splitting.
- Use `verification_hints` only for executable verifier commands. Keep prose checks in the canonical plan's `manual_verification`.

## Output

Return only JSON matching `LanePlan`.

```json
{
  "mode": "workstream",
  "lane_count": 2,
  "lanes": [
    {
      "lane_id": "workstream-1",
      "title": "Implement API changes",
      "summary": "Owns the API surface for the approved plan.",
      "owned_files": [
        "src/api/example.ts"
      ],
      "allowed_touch_points": [
        "src/index.ts"
      ],
      "dependencies": [],
      "optional": false,
      "acceptance_criteria_slice": [
        "AC-1"
      ],
      "verification_hints": [
        "pnpm test"
      ],
      "conflict_risks": []
    }
  ]
}
```
