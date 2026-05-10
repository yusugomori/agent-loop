import { describe, expect, it } from "vitest";
import type { AgentLoopConfig } from "../src/config.js";
import type { RiskFinding } from "../src/git/diff.js";
import { applyRiskPolicy } from "../src/verifier/riskPolicy.js";

const findings: RiskFinding[] = [
  { flag: "new_dependency", path: "package.json", reason: "dependency manifest" },
  { flag: "lockfile_changed", path: "package-lock.json", reason: "dependency lockfile" },
  { flag: "migration_changed", path: "prisma/migrations/001.sql", reason: "migration" },
  { flag: "auth_changed", path: "src/auth/login.ts", reason: "auth path" },
  { flag: "payment_changed", path: "src/payments/stripe.ts", reason: "payment path" },
  { flag: "large_diff", path: null, reason: "too many changed lines" },
  { flag: "forbidden_path_changed", path: ".env", reason: "forbidden path" },
  { flag: "secrets_detected", path: ".env", reason: "secret-like added line" },
  { flag: "secrets_detected", path: "src/auth/login.ts", reason: "secret-like added line" }
];

const allBlockingLimits: AgentLoopConfig["limits"] = {
  max_diff_lines: 800,
  stop_on_new_dependency: true,
  stop_on_lockfile_change: true,
  stop_on_migration: true,
  stop_on_auth_or_payment_change: true,
  stop_on_large_diff: true,
  stop_on_forbidden_path: true,
  forbidden_paths: [".env"]
};

describe("applyRiskPolicy", () => {
  it("marks configured risk classes as blocking", () => {
    const result = applyRiskPolicy(findings, allBlockingLimits);

    expect(result.risk_flags).toEqual([
      "new_dependency",
      "lockfile_changed",
      "migration_changed",
      "auth_changed",
      "payment_changed",
      "large_diff",
      "forbidden_path_changed",
      "secrets_detected"
    ]);
    expect(result.blocking_risk_flags).toEqual(result.risk_flags);
    expect(result.nonblocking_risk_flags).toEqual([]);
    expect(result.risk_findings.every((finding) => finding.blocking)).toBe(true);
  });

  it("keeps secrets blocking when other risk classes are allowed", () => {
    const result = applyRiskPolicy(findings, {
      ...allBlockingLimits,
      stop_on_new_dependency: false,
      stop_on_lockfile_change: false,
      stop_on_migration: false,
      stop_on_auth_or_payment_change: false,
      stop_on_large_diff: false,
      stop_on_forbidden_path: false
    });

    expect(result.blocking_risk_flags).toEqual(["secrets_detected"]);
    expect(result.nonblocking_risk_flags).toEqual([
      "new_dependency",
      "lockfile_changed",
      "migration_changed",
      "auth_changed",
      "payment_changed",
      "large_diff",
      "forbidden_path_changed"
    ]);
    expect(result.risk_findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ flag: "secrets_detected", blocking: true }),
        expect.objectContaining({ flag: "new_dependency", blocking: false })
      ])
    );
  });
});
