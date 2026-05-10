import type { AgentLoopConfig } from "../config.js";
import type { RiskFinding, RiskFlag } from "../git/diff.js";

export type RiskPolicyResult = {
  risk_flags: RiskFlag[];
  blocking_risk_flags: RiskFlag[];
  nonblocking_risk_flags: RiskFlag[];
  risk_findings: Array<RiskFinding & { blocking: boolean }>;
};

export function applyRiskPolicy(
  findings: RiskFinding[],
  limits: AgentLoopConfig["limits"] | undefined
): RiskPolicyResult {
  const riskFindings = findings.map((finding) => ({
    ...finding,
    blocking: isBlockingRisk(finding.flag, limits)
  }));

  return {
    risk_flags: uniquePreserveOrder(riskFindings.map((finding) => finding.flag)),
    blocking_risk_flags: uniquePreserveOrder(
      riskFindings.filter((finding) => finding.blocking).map((finding) => finding.flag)
    ),
    nonblocking_risk_flags: uniquePreserveOrder(
      riskFindings.filter((finding) => !finding.blocking).map((finding) => finding.flag)
    ),
    risk_findings: riskFindings
  };
}

function isBlockingRisk(flag: RiskFlag, limits: AgentLoopConfig["limits"] | undefined): boolean {
  if (flag === "new_dependency") {
    return limits?.stop_on_new_dependency ?? true;
  }
  if (flag === "lockfile_changed") {
    return limits?.stop_on_lockfile_change ?? true;
  }
  if (flag === "migration_changed") {
    return limits?.stop_on_migration ?? true;
  }
  if (flag === "auth_changed" || flag === "payment_changed") {
    return limits?.stop_on_auth_or_payment_change ?? true;
  }
  if (flag === "large_diff") {
    return limits?.stop_on_large_diff ?? true;
  }
  if (flag === "forbidden_path_changed") {
    return limits?.stop_on_forbidden_path ?? true;
  }

  return true;
}

function uniquePreserveOrder<T>(values: T[]): T[] {
  const seen = new Set<T>();
  const unique: T[] = [];

  for (const value of values) {
    if (!seen.has(value)) {
      seen.add(value);
      unique.push(value);
    }
  }

  return unique;
}
