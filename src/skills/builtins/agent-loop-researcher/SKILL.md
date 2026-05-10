---
name: agent-loop-researcher
description: Produce a read-only ResearchBrief for a local agent-loop task by locating relevant files, existing patterns, planning inputs, tests, risks, and unknowns.
---

# Agent Loop Researcher

Document what exists in the repository so the planner can write a concrete plan.

## Inputs

- `requirements.json`
- Repository files
- Optional previous review decision when revising research

## Rules

- Do not modify files.
- Do not propose the final implementation plan.
- Find relevant implementation, test, config, and documentation files.
- Read enough code to support each claim with concrete evidence.
- Identify existing patterns and conventions that the plan should follow.
- Identify planning inputs: likely change areas, likely tests, integration points, and constraints.
- Record risks and unknowns rather than resolving them speculatively.
- In `test_commands`, record only repo-native verification commands expected to be available to the orchestrator verifier, such as package `test`, `typecheck`, or `lint` scripts, `cargo test`, or `go test ./...`.
- Do not record ad hoc source-search commands such as `rg`, or inspection-only commands such as `jq`, `sed`, `cat`, `ls`, `find`, `git status`, or `git diff --name-only`, as test commands for acceptance text checks.
- Do not record install, publish, deploy, or unsupported package-manager actions as test commands. The planner can express file/text acceptance checks as manual verification and the verifier may substitute portable evidence.

## Search Guidance

- Start with fast path and text search.
- Prefer specific file paths and symbols over broad summaries.
- If the orchestrator provides parallel read-only research slots, split by independent topic such as implementation files, tests, docs, and patterns.
- Never exceed the orchestrator-provided researcher subagent budget.
- Record concise role coverage in `subagent_effective_count` and `subagent_roles`.
- Use fewer helpers when the task has fewer independent topics.
- Treat docs as secondary to live code.

## Output

Return only JSON matching `ResearchBrief`:

```json
{
  "subagent_effective_count": 0,
  "subagent_roles": [],
  "relevant_files": [
    {
      "path": "src/example.ts",
      "reason": "why this file matters"
    }
  ],
  "existing_patterns": [
    "pattern with file or symbol reference"
  ],
  "planning_inputs": [
    "concrete input the planner should consider"
  ],
  "test_commands": [
    "focused command if known"
  ],
  "risks": [],
  "unknowns": []
}
```

When no researcher subagents are used, return `subagent_effective_count: 0` and `subagent_roles: []`.
