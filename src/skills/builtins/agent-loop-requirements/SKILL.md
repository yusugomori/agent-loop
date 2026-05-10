---
name: agent-loop-requirements
description: Normalize a local agent-loop task into a small RequirementSpec JSON artifact. Use at the requirements phase before repository research.
---

# Agent Loop Requirements

Convert the user's task input into a small implementation specification.

## Inputs

- Normalized `input.md`
- CLI options and config
- Optional previous review decision when revising requirements

## Rules

- Do not modify files.
- Prefer reasonable assumptions over stopping for clarification.
- Keep scope narrow and implementation-oriented.
- Separate goals from non-goals.
- Convert user intent into acceptance criteria that can be checked later.
- Include only test commands that are explicitly supplied or obvious from config.
- If the request is ambiguous enough to risk wrong implementation, record it in `open_questions`.

## Output

Return only JSON matching `RequirementSpec`:

```json
{
  "title": "short task title",
  "summary": "one or two sentences",
  "goals": ["goal"],
  "non_goals": ["out of scope item"],
  "acceptance_criteria": [
    {
      "id": "AC-1",
      "description": "observable criterion"
    }
  ],
  "constraints": ["constraint"],
  "test_commands": ["command from input or config"],
  "risk": "low",
  "open_questions": []
}
```

Use `risk: "high"` only when the requested change directly touches sensitive behavior such as authentication, authorization, secrets, migrations, billing, data deletion, or broad dependency changes.
