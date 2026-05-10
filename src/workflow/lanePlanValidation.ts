import path from "node:path";
import type { AgentLoopConfig } from "../config.js";
import type { LanePlan } from "../schemas/index.js";

export function validateLanePlan(
  lanePlan: LanePlan,
  config: Pick<AgentLoopConfig, "implementation">
): LanePlan {
  const errors: string[] = [];

  if (lanePlan.mode !== "workstream") {
    errors.push("lane plan mode must be workstream");
  }
  if (lanePlan.lane_count !== lanePlan.lanes.length) {
    errors.push("lane_count must equal lanes.length");
  }
  if (lanePlan.lane_count > config.implementation.max_lane_count) {
    errors.push("lane_count exceeds implementation.max_lane_count");
  }

  const laneIds = new Set<string>();
  const ownedFiles = new Map<string, string>();
  for (const [index, lane] of lanePlan.lanes.entries()) {
    const expectedLaneId = `workstream-${index + 1}`;
    if (lane.lane_id !== expectedLaneId) {
      errors.push(`lane ${index + 1} id must be ${expectedLaneId}`);
    }
    if (laneIds.has(lane.lane_id)) {
      errors.push(`duplicate lane id: ${lane.lane_id}`);
    }
    laneIds.add(lane.lane_id);
    if (!hasOwn(lane, "optional")) {
      errors.push(`${lane.lane_id} must include optional`);
    }
    if (
      lane.allowed_touch_points.length > config.implementation.max_allowed_touch_points_per_lane
    ) {
      errors.push(
        `${lane.lane_id} allowed_touch_points exceeds implementation.max_allowed_touch_points_per_lane`
      );
    }

    for (const file of lane.owned_files) {
      validateRepoRelativePath(file, `${lane.lane_id}.owned_files`, errors);
      if (normalizeRepoPath(file).startsWith(".agent-loop/")) {
        errors.push(`${lane.lane_id}.owned_files must not include .agent-loop paths`);
      }
      const normalized = normalizeRepoPath(file);
      const owner = ownedFiles.get(normalized);
      if (owner) {
        errors.push(`${normalized} is owned by both ${owner} and ${lane.lane_id}`);
      } else {
        ownedFiles.set(normalized, lane.lane_id);
      }
    }

    for (const file of lane.allowed_touch_points) {
      validateRepoRelativePath(file, `${lane.lane_id}.allowed_touch_points`, errors);
    }
  }

  for (const lane of lanePlan.lanes) {
    for (const dependency of lane.dependencies) {
      if (dependency === lane.lane_id) {
        errors.push(`${lane.lane_id} must not depend on itself`);
      }
      if (!laneIds.has(dependency)) {
        errors.push(`${lane.lane_id} depends on unknown lane ${dependency}`);
      }
    }
  }

  errors.push(...findDependencyCycles(lanePlan));

  if (errors.length > 0) {
    throw new Error(`Invalid lane plan: ${errors.join("; ")}`);
  }

  return lanePlan;
}

function validateRepoRelativePath(value: string, label: string, errors: string[]): void {
  const normalized = normalizeRepoPath(value);
  if (normalized.length === 0) {
    errors.push(`${label} contains an empty path`);
  }
  if (path.isAbsolute(value) || normalized.startsWith("/")) {
    errors.push(`${label} must contain repository-relative paths`);
  }
  if (value.includes("\\")) {
    errors.push(`${label} must use forward slashes`);
  }
  if (normalized.split("/").includes("..")) {
    errors.push(`${label} must not contain parent directory segments`);
  }
}

function normalizeRepoPath(value: string): string {
  return value.replace(/\\/g, "/").replace(/^\.\/+/, "");
}

function findDependencyCycles(lanePlan: LanePlan): string[] {
  const errors: string[] = [];
  const byId = new Map(lanePlan.lanes.map((lane) => [lane.lane_id, lane]));
  const visiting = new Set<string>();
  const visited = new Set<string>();

  function visit(laneId: string, stack: string[]): void {
    if (visited.has(laneId)) {
      return;
    }
    if (visiting.has(laneId)) {
      errors.push(`lane dependencies contain a cycle: ${[...stack, laneId].join(" -> ")}`);
      return;
    }
    const lane = byId.get(laneId);
    if (!lane) {
      return;
    }
    visiting.add(laneId);
    for (const dependency of lane.dependencies) {
      visit(dependency, [...stack, laneId]);
    }
    visiting.delete(laneId);
    visited.add(laneId);
  }

  for (const lane of lanePlan.lanes) {
    visit(lane.lane_id, []);
  }

  return errors;
}

function hasOwn(value: object, key: string): boolean {
  return Object.hasOwn(value, key);
}
