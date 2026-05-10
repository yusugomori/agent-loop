import { getDiffNameOnly } from "../git/diff.js";
import type { LanePlan } from "../schemas/index.js";

export type LaneScopeFindings = {
  lane_id: string;
  changed_files: string[];
  allowed_files: string[];
  out_of_scope_files: string[];
  warnings: string[];
};

export async function checkLaneScope(
  cwd: string,
  lane: LanePlan["lanes"][number]
): Promise<LaneScopeFindings> {
  const changedFiles = await getDiffNameOnly(cwd);
  const allowed = new Set([...lane.owned_files, ...lane.allowed_touch_points].map(normalize));
  const outOfScope = changedFiles.filter((file) => !allowed.has(normalize(file)));
  return {
    lane_id: lane.lane_id,
    changed_files: changedFiles,
    allowed_files: [...allowed],
    out_of_scope_files: outOfScope,
    warnings: outOfScope.map((file) => `${file} is outside ${lane.lane_id} scope`)
  };
}

function normalize(filePath: string): string {
  return filePath.replace(/\\/g, "/").replace(/^\.\/+/, "");
}
