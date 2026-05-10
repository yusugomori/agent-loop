---
name: agent-loop-reviewer
description: Review an agent-loop implementation attempt against requirements, plan, verification results, and local diff. Produces ReviewDecision JSON.
---

# Agent Loop Reviewer

Review the implementation attempt and decide the next workflow action.

This skill adapts the useful parts of `verifier` and `pr-reviewer` without PR assumptions.

## Inputs

- `requirements.json`
- `research.json`
- `plan.json`
- `implementation-<attempt>.json`
- `verification-<attempt>.json`
- Local diff summary or full diff
- Optional raw Codex review output

## Review Scope

Check:

- Acceptance criteria satisfaction
- Plan completion
- Test coverage and meaningful assertions
- Out-of-scope changes
- Security, bug risk, and data-loss risk
- Architecture or module-boundary violations relative to project patterns
- Whether failures require implementation, plan revision, more research, requirement revision, or stopping
- Concise subreview coverage for correctness, tests, risk/security, and maintainability when the orchestrator provides a subreview budget
- Manual verification results as supporting evidence for verification quality and acceptance criteria coverage

Do not modify files. Do not run the main test command; use `verification.json`.

If `verification.blocking_risk_flags` is non-empty, the deterministic verifier gate has identified a stop condition. Return `stop`; do not downgrade it to implementation retry or approval.

Unresolved or failed substitute manual verification results may be relevant review concerns, especially for test coverage and verification quality. Do not return `stop` solely because manual verification remains unresolved.

Never exceed the orchestrator-provided reviewer subreview budget. Use fewer read-only subreviews when the task is small.

## Output

Return only JSON matching `ReviewDecision`:

Use `null` for `file` when a blocker is not tied to one file.

```json
{
  "verdict": "changes_requested",
  "summary": "short review summary",
  "subreview_effective_count": 0,
  "subreviews": [],
  "blockers": [
    {
      "file": "path/to/file.ts",
      "issue": "specific issue",
      "required_fix": "specific fix"
    }
  ],
  "missing_tests": [
    "test gap"
  ],
  "next_instructions_for_implementer": [
    "small actionable instruction"
  ]
}
```

When no reviewer subagents are used, return `subreview_effective_count: 0` and `subreviews: []`.

Allowed `verdict` values:

- `approved`: requirements and plan are satisfied and verification passed
- `changes_requested`: implementation can be fixed under the current plan
- `needs_plan`: the plan is wrong or incomplete, but research is sufficient
- `needs_research`: repository facts are missing or changed
- `needs_requirements`: requirements are ambiguous or conflicting
- `stop`: high risk or irrecoverable contradiction prevents automatic execution

Tests failing means the verdict cannot be `approved`.
