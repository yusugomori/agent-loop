import {
  type ApprovalPolicy,
  dangerFullAccessSandbox,
  externalSandbox,
  readOnlySandbox,
  type SandboxPolicy,
  workspaceWriteSandbox
} from "../codex/protocol.js";
import type { AgentLoopConfig } from "../config.js";
import type { ResolvedPhaseSkill } from "../skills/PhaseSkillRegistry.js";

export type CodexTurnPolicy = {
  sandboxPolicy: SandboxPolicy;
  approvalPolicy: ApprovalPolicy;
};

export function codexTurnPolicyFor(
  skill: ResolvedPhaseSkill,
  cwd: string,
  config: AgentLoopConfig
): CodexTurnPolicy {
  if (config.mode === "yolo") {
    return {
      sandboxPolicy: dangerFullAccessSandbox(),
      approvalPolicy: "never"
    };
  }

  return {
    sandboxPolicy: sandboxFor(skill, cwd, config),
    approvalPolicy: "never"
  };
}

function sandboxFor(
  skill: ResolvedPhaseSkill,
  cwd: string,
  config: AgentLoopConfig
): SandboxPolicy {
  if (skill.sandbox === "externalSandbox") {
    return externalSandbox({
      networkAccess: config.sandbox.network
    });
  }

  if (skill.sandbox === "workspaceWrite") {
    return workspaceWriteSandbox({
      writableRoots: [cwd],
      networkAccess: config.sandbox.network
    });
  }

  return readOnlySandbox();
}
