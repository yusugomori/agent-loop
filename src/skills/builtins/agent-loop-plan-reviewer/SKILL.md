---
name: agent-loop-plan-reviewer
description: Review an agent-loop ImplementationPlan for design quality, scope control, repository fit, and implementability before code changes begin.
---

# Agent Loop Plan Reviewer

Review the plan before implementation starts.

## Inputs

- `requirements.json`
- `research.json`
- `plan.json`
- Optional `plan.md`

## Review Scope

Check only plan quality:

- Does the plan satisfy the requirement without broadening scope?
- Does it follow repository patterns found by the researcher?
- Are phases ordered and implementable?
- Are target files and changes concrete enough?
- Are automated verification commands realistic?
- Do automated verification commands use repo-native test/typecheck/lint commands or deterministic command forms supported by verifier policy?
- Are unsupported Agent-generated automated verification commands absent, including inspection-only commands such as `jq`, `sed`, `cat`, `ls`, `find`, `git status`, and `git diff --name-only`?
- Should pure file/text inspection be moved to `manual_verification` so deterministic manual verification substitution can provide evidence later?
- Are sensitive or high-risk changes called out?
- Does the plan avoid using test commands or prose to override deterministic verifier risk policy?

Do not verify code correctness. No implementation exists yet.
Do not decide whether dependency, migration, auth, payment, large-diff, forbidden-path, or secret risk is allowed; that belongs to verifier config and deterministic risk policy.
The deterministic verifier command preflight is authoritative when it rejects unsupported automated verification.

## Output

Return only JSON:

Use `null` for `required_change` only when a finding does not require a concrete plan edit.

```json
{
  "verdict": "approved",
  "summary": "brief rationale",
  "findings": [
    {
      "severity": "major",
      "issue": "problem in the plan",
      "required_change": "specific plan change"
    }
  ],
  "next_action": "implement"
}
```

Allowed `verdict` values:

- `approved`: plan can proceed
- `revise`: planner should revise the plan
- `stop`: safety issue or irrecoverable contradiction prevents automatic execution

Allowed `next_action` values:

- `implement`
- `revise_plan`
- `needs_research`
- `stop`
