import path from "node:path";
import type { ImplementationPlan, LanePlan, RequirementSpec } from "../schemas/index.js";

export type LanePlanningHints = {
  files_mentioned: string[];
  likely_shared_files: string[];
  test_or_doc_files: string[];
  acceptance_criteria_ids: string[];
};

export type LanePlanningTarget = {
  requested_lane_count: number;
  effective_lane_count: number;
  reason: string;
};

export function createLanePlanningHints(input: {
  requirements: RequirementSpec;
  plan: ImplementationPlan;
}): LanePlanningHints {
  const files = uniquePreserveOrder(
    input.plan.phases.flatMap((phase) =>
      phase.changes_required.map((change) => normalizePlanPath(change.file)).filter(Boolean)
    )
  );
  const testOrDocFiles = files.filter(isTestOrDocPath);
  const likelySharedFiles = files.filter(isLikelySharedPath);

  return {
    files_mentioned: files,
    likely_shared_files: likelySharedFiles,
    test_or_doc_files: testOrDocFiles,
    acceptance_criteria_ids: input.requirements.acceptance_criteria.map((criteria) => criteria.id)
  };
}

export function resolveLanePlanningTarget(input: {
  requestedLaneCount: number;
  maxLaneCount: number;
  hints: LanePlanningHints;
  plan: ImplementationPlan;
}): LanePlanningTarget {
  const requested = Math.max(1, input.requestedLaneCount);
  const max = Math.max(1, input.maxLaneCount);
  const cappedRequested = Math.min(requested, max);
  const files = uniquePreserveOrder(
    input.hints.files_mentioned.map(normalizePlanPath).filter(Boolean)
  );

  if (requested === 1) {
    return {
      requested_lane_count: requested,
      effective_lane_count: 1,
      reason: "configured lane count is one"
    };
  }

  if (files.length <= 1) {
    return {
      requested_lane_count: requested,
      effective_lane_count: 1,
      reason: "approved plan mentions zero or one implementation file"
    };
  }

  const scopes = uniquePreserveOrder(files.map(meaningfulOwnedScope));
  if (scopes.length === 1 && files.length < cappedRequested) {
    return {
      requested_lane_count: requested,
      effective_lane_count: 1,
      reason: "approved plan files belong to one owned scope"
    };
  }

  if (files.length < cappedRequested) {
    const effective = Math.max(1, Math.min(files.length, scopes.length, cappedRequested));
    return {
      requested_lane_count: requested,
      effective_lane_count: effective,
      reason: "approved plan has fewer meaningful file scopes than requested lanes"
    };
  }

  return {
    requested_lane_count: requested,
    effective_lane_count: cappedRequested,
    reason:
      cappedRequested === requested
        ? "using configured requested lane count"
        : "requested lane count capped by implementation.max_lane_count"
  };
}

export function dependencyOrderedLanes(lanePlan: LanePlan): LanePlan["lanes"] {
  const byId = new Map(lanePlan.lanes.map((lane) => [lane.lane_id, lane]));
  const visited = new Set<string>();
  const ordered: LanePlan["lanes"] = [];

  function visit(laneId: string): void {
    if (visited.has(laneId)) {
      return;
    }
    const lane = byId.get(laneId);
    if (!lane) {
      return;
    }
    visited.add(laneId);
    for (const dependency of lane.dependencies) {
      visit(dependency);
    }
    ordered.push(lane);
  }

  for (const lane of lanePlan.lanes) {
    visit(lane.lane_id);
  }

  return ordered;
}

function normalizePlanPath(filePath: string): string {
  return filePath
    .replace(/\\/g, "/")
    .replace(/^\.\/+/, "")
    .trim();
}

function isTestOrDocPath(filePath: string): boolean {
  const normalized = normalizePlanPath(filePath);
  const base = path.posix.basename(normalized);
  return (
    /(^|\/)(test|tests|spec|__tests__)\//i.test(normalized) ||
    /\.(test|spec)\.[cm]?[jt]sx?$/i.test(base) ||
    /\.(md|mdx|rst)$/i.test(base)
  );
}

function isLikelySharedPath(filePath: string): boolean {
  const normalized = normalizePlanPath(filePath);
  const base = path.posix.basename(normalized);
  return (
    /^README\.md$/i.test(base) ||
    /^package\.json$/i.test(base) ||
    /^tsconfig.*\.json$/i.test(base) ||
    /^src\/index\./.test(normalized) ||
    /^src\/cli\./.test(normalized)
  );
}

function meaningfulOwnedScope(filePath: string): string {
  const normalized = normalizePlanPath(filePath);
  const parts = normalized.split("/").filter(Boolean);
  if (parts.length <= 1) {
    return parts[0] ?? normalized;
  }
  if (parts[0] === "src" || parts[0] === "test" || parts[0] === "tests") {
    return parts.length === 2 ? parts[0] : parts.slice(0, 2).join("/");
  }
  return parts[0] ?? normalized;
}

function uniquePreserveOrder(values: string[]): string[] {
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const value of values) {
    if (value.length > 0 && !seen.has(value)) {
      seen.add(value);
      unique.push(value);
    }
  }
  return unique;
}
