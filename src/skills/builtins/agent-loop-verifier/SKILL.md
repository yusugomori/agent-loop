---
name: agent-loop-verifier
description: Deterministic verification policy for agent-loop runs. Defines required local commands, diff inspection, risk flags, and VerificationReport output.
---

# Agent Loop Verifier

This skill is a policy document for the orchestrator, not an LLM worker.

The verifier runs local commands and git inspection after each implementation attempt.

## Inputs

- Worktree path
- CLI `--test` commands
- `requirements.json`
- `research.json`
- `plan.json`
- Config limits

## Required Checks

Always run:

- `git diff --check`

Then run the first non-empty test command source in priority order:

1. CLI `--test`
2. Workstream lane executable verification hints
3. `plan.phases[].automated_verification`
4. `requirements.test_commands`
5. `research.test_commands`
6. `config.tests.default_commands`
7. inferred project commands from root manifests

De-duplicate commands while preserving order.

Record every selected command in `command_sources` with source `builtin`, `cli`, `lane`, `plan`, `requirements`, `research`, `config`, or `inferred`.

## Verifier Command Policy

Apply command policy after selecting command sources and before shell execution.

Trusted sources run exactly as written:

- CLI `--test`
- `config.tests.default_commands`
- Built-in `git diff --check`
- inferred project commands

Agent-generated sources are policy checked:

- Workstream lane executable verification hints
- `plan.phases[].automated_verification`
- `requirements.test_commands`
- `research.test_commands`

Agent-generated commands may be accepted, normalized, or rejected. Supported fixed-string file checks such as `rg -q --fixed-strings -- <text> <path>`, `grep -qF -- <text> <path>`, `grep -Fq -- <text> <path>`, and `git grep -q --fixed-strings -- <text> -- <path>` are normalized to Node-based file checks.

Reject unsupported Agent-generated shell forms, inspection-only commands such as `jq`, `sed`, `cat`, `ls`, `find`, `git status`, and `git diff --name-only`, and unsupported package-manager actions before shell execution. Record rejected commands as synthetic verifier failures with exit code `126`, and write policy details to `command_policy_results`.

## Manual Verification Substitution

Read `plan.phases[].manual_verification` and write results to `manual_verification_results`.
Manual verification substitution is supporting evidence only. Do not add substitute commands to `commands`, `command_sources`, or `failed_commands`, and do not change `ok` solely because a manual substitute failed or remains unresolved.

Supported substitutions are intentionally narrow:

- `Confirm <path> contains "<text>".`
- `Verify <path> includes "<text>".`
- `Check <path> contains \`<text>\`.`
- `Open <path> and confirm ... reads exactly "<text>".`
- `Confirm <path> does not contain "<text>".`
- `Verify <path> excludes "<text>".`
- `Confirm the diff shows only <path> changed.`
- `Confirm agent-loop <subcommand> --help includes "<text>".`
- `Verify agent-loop <subcommand> --help contains "<text>".`

Only `run`, `status`, `diff`, `commit`, `clean`, and `resume` are allowed help subcommands. Unrecognized, unsafe, or visual/manual-only instructions must be recorded as `unresolved` without running a command.

## Diff Inspection

Collect:

- `git diff --name-only`
- `git diff --stat`
- `git diff --numstat`

Set risk flags for:

- `new_dependency`
- `lockfile_changed`
- `migration_changed`
- `auth_changed`
- `payment_changed`
- `large_diff`
- `forbidden_path_changed`
- `secrets_detected`

Also record evidence-bearing risk findings with:

- `flag`
- `path`, or `null` for whole-diff findings
- `reason`
- `blocking`

`secrets_detected` is always blocking. Other risk flags are blocking or nonblocking according to config limits.

## Output

Write `verification-<attempt>.json` matching `VerificationReport`:

```json
{
  "ok": true,
  "commands": [
    {
      "command": "git diff --check",
      "exit_code": 0,
      "stdout": "",
      "stderr": ""
    }
  ],
  "command_sources": [
    {
      "command": "git diff --check",
      "source": "builtin",
      "reason": "always run git diff --check"
    }
  ],
  "command_policy_results": [],
  "failed_commands": [],
  "diff_stats": {
    "files_changed": 0,
    "insertions": 0,
    "deletions": 0
  },
  "risk_flags": [],
  "blocking_risk_flags": [],
  "nonblocking_risk_flags": [],
  "risk_findings": [],
  "manual_verification_results": []
}
```

The verifier does not decide final approval alone. However, blocking risk flags are deterministic stop conditions, and the workflow may stop before reviewer execution when they are present.

When no CLI, plan, requirements, research, or config commands are present, the verifier may infer commands from project manifests and must record those inferred sources in `command_sources`.
