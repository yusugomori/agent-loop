---
name: agent-loop-planner
description: Create or revise an agent-loop implementation plan artifact from RequirementSpec and ResearchBrief, using create-plan and plan-architect principles without writing docs/plans.
---

# Agent Loop Planner

Create a plan that an implementer can execute phase by phase.

This skill adapts the useful parts of `create-plan` and `plan-architect` for agent-loop:
the plan is an artifact, not a repository document, and it must be machine-readable.

## Inputs

- `requirements.json`
- `research.json`
- Optional previous `plan.json`
- Optional previous review decision when revising the plan

## Rules

- Do not modify repository files.
- Do not write to `docs/plans`.
- Produce both a structured `ImplementationPlan` and a markdown plan body.
- Base every phase on facts in `research.json` or explicit requirements.
- Keep phases small, ordered, and independently verifiable where possible.
- Include concrete files and changes required.
- Include automated verification commands from CLI input, requirements, research, or project conventions.
- Keep automated verification to commands the orchestrator verifier policy can run: package `test`, `typecheck`, or `lint` scripts, `cargo test`, `go test ./...`, or verifier-supported fixed-string file checks.
- Do not use inspection-only commands such as `jq`, `sed`, `cat`, `ls`, `find`, `git status`, or `git diff --name-only` in `automated_verification`.
- Manual verification may remain human-oriented even when the deterministic verifier might later substitute safe evidence.
- Do not force human-readable checks into automated commands just because they might be substitutable.
- Write manual verification in concrete wording when possible, such as checking a file contains or excludes specific text.
- Keep out-of-scope explicit to prevent implementer drift.
- When revising, change only the parts affected by the review decision.

## Output

Return only JSON matching `ImplementationPlan`:

```json
{
  "title": "Implementation Plan title",
  "overview": "brief implementation strategy",
  "current_state": ["fact from research"],
  "desired_end_state": ["acceptance criterion or target state"],
  "out_of_scope": ["non-goal"],
  "phases": [
    {
      "id": "P1",
      "title": "phase title",
      "changes_required": [
        {
          "file": "path/to/file.ts",
          "changes": "specific change"
        }
      ],
      "automated_verification": ["command"],
      "manual_verification": [],
      "success_criteria": ["criterion"]
    }
  ],
  "risks": [],
  "open_questions": [],
  "markdown": "# Markdown plan body"
}
```

The `markdown` field should be readable as `artifacts/plan.md` and use these sections:
Overview, Current State Analysis, Desired End State, What We're NOT Doing, Implementation Approach, and one section per phase.
