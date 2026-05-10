import type { Dirent } from "node:fs";
import { access, readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { ArtifactStore } from "../artifacts/ArtifactStore.js";
import { loadConfig } from "../config.js";
import type {
  ImplementationPlan,
  RequirementSpec,
  ReviewDecision,
  VerificationReport
} from "../schemas/index.js";
import type { WorkflowState } from "../workflow/state.js";

export type ResolveRunRefOptions = {
  repo: string;
  configPath?: string;
  run?: string;
};

export type RunListEntry = {
  runId: string;
  runDir: string;
  mtimeMs: number;
};

export type RunKnownArtifacts = {
  requirements: string | null;
  research: string | null;
  plan: string | null;
  planMarkdown: string | null;
  planReviews: string[];
  executionPolicies: string[];
  implementations: string[];
  verifications: string[];
  reviews: string[];
  lanePlan: string | null;
  laneEvaluation: string | null;
  integration: string | null;
  finalVerification: string | null;
  finalReview: string | null;
  laneArtifacts: string[];
};

export type RunArtifactAvailability = {
  requirements: boolean;
  research: boolean;
  plan: boolean;
  planMarkdown: boolean;
  planReviews: number;
  executionPolicies: number;
  implementations: number;
  verifications: number;
  reviews: number;
  lanePlan: boolean;
  laneEvaluation: boolean;
  integration: boolean;
  finalVerification: boolean;
  finalReview: boolean;
  laneArtifacts: number;
};

export type RunEventSummary = {
  index: number;
  event: unknown;
};

export type RunSnapshot = {
  runDir: string;
  runId: string;
  state: WorkflowState | null;
  input: string | null;
  artifactsDir: string;
  artifactFiles: string[];
  artifactPaths: string[];
  knownArtifacts: RunKnownArtifacts;
  artifactAvailability: RunArtifactAvailability;
  latest: {
    requirements: RequirementSpec | null;
    plan: ImplementationPlan | null;
    verification: VerificationReport | null;
    review: ReviewDecision | null;
  };
  finalPatchPath: string;
  finalPatchExists: boolean;
  summaryPath: string;
  summaryExists: boolean;
  eventsPath: string;
};

export class RunNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RunNotFoundError";
  }
}

export async function resolveRunRoot(repo: string, configPath?: string): Promise<string> {
  const config = await loadConfig({
    repo,
    configPath
  });
  return config.paths.run_root;
}

export async function listRuns(runRoot: string): Promise<RunListEntry[]> {
  let entries: Dirent[];
  try {
    entries = await readdir(runRoot, { withFileTypes: true });
  } catch (error) {
    if (isNotFound(error)) {
      return [];
    }
    throw error;
  }

  const runs = await Promise.all(
    entries
      .filter((entry) => entry.isDirectory())
      .map(async (entry): Promise<RunListEntry> => {
        const runDir = path.join(runRoot, entry.name);
        const stats = await stat(runDir);
        return {
          runId: entry.name,
          runDir,
          mtimeMs: stats.mtimeMs
        };
      })
  );

  return runs.sort(
    (left, right) => right.runId.localeCompare(left.runId) || right.mtimeMs - left.mtimeMs
  );
}

export async function resolveRunRef(options: ResolveRunRefOptions): Promise<string> {
  const config = await loadConfig({
    repo: options.repo,
    configPath: options.configPath
  });
  const runRoot = config.paths.run_root;

  if (!options.run) {
    const runs = await listRuns(runRoot);
    const latest = runs[0];
    if (!latest) {
      throw new RunNotFoundError(`No runs found under ${runRoot}`);
    }
    return latest.runDir;
  }

  for (const candidate of pathCandidates(options.run, config.repoPath)) {
    if (await isDirectory(candidate)) {
      return candidate;
    }
  }

  if (path.basename(options.run) === options.run) {
    const runDir = path.join(runRoot, options.run);
    if (await isDirectory(runDir)) {
      return runDir;
    }
  }

  throw new RunNotFoundError(`Run not found: ${options.run}`);
}

export async function readRunSnapshot(runDir: string): Promise<RunSnapshot> {
  const store = ArtifactStore.open(runDir);
  const artifactFiles = await store.listArtifacts({ recursive: true });
  const artifactPaths = artifactFiles.map((name) => path.join(store.paths.artifactsDir, name));
  const knownArtifacts = buildKnownArtifacts(store.paths.artifactsDir, artifactFiles);
  const latestVerification = latestNumberedArtifact(artifactFiles, "verification");
  const latestReview = latestNumberedArtifact(artifactFiles, "review");

  const [state, input, finalPatchExists, summaryExists, requirements, plan, verification, review] =
    await Promise.all([
      store.readState<WorkflowState>(),
      readTextFileIfExists(store.paths.inputFile),
      fileExists(store.paths.finalPatchFile),
      fileExists(store.paths.summaryFile),
      store.tryReadJsonArtifact<RequirementSpec>("requirements"),
      store.tryReadJsonArtifact<ImplementationPlan>("plan"),
      latestVerification
        ? store.tryReadJsonArtifact<VerificationReport>(latestVerification)
        : Promise.resolve(null),
      latestReview ? store.tryReadJsonArtifact<ReviewDecision>(latestReview) : Promise.resolve(null)
    ]);

  return {
    runDir: store.paths.runDir,
    runId: state?.run_id ?? path.basename(store.paths.runDir),
    state,
    input,
    artifactsDir: store.paths.artifactsDir,
    artifactFiles,
    artifactPaths,
    knownArtifacts,
    artifactAvailability: {
      requirements: knownArtifacts.requirements !== null,
      research: knownArtifacts.research !== null,
      plan: knownArtifacts.plan !== null,
      planMarkdown: knownArtifacts.planMarkdown !== null,
      planReviews: knownArtifacts.planReviews.length,
      executionPolicies: knownArtifacts.executionPolicies.length,
      implementations: knownArtifacts.implementations.length,
      verifications: knownArtifacts.verifications.length,
      reviews: knownArtifacts.reviews.length,
      lanePlan: knownArtifacts.lanePlan !== null,
      laneEvaluation: knownArtifacts.laneEvaluation !== null,
      integration: knownArtifacts.integration !== null,
      finalVerification: knownArtifacts.finalVerification !== null,
      finalReview: knownArtifacts.finalReview !== null,
      laneArtifacts: knownArtifacts.laneArtifacts.length
    },
    latest: {
      requirements,
      plan,
      verification,
      review
    },
    finalPatchPath: store.paths.finalPatchFile,
    finalPatchExists,
    summaryPath: store.paths.summaryFile,
    summaryExists,
    eventsPath: store.paths.eventsFile
  };
}

export async function readRunEvents(runDir: string, count: number): Promise<RunEventSummary[]> {
  if (count <= 0) {
    return [];
  }

  const eventsPath = ArtifactStore.open(runDir).paths.eventsFile;
  const content = await readTextFileIfExists(eventsPath);
  if (!content) {
    return [];
  }

  const lines = content
    .trim()
    .split("\n")
    .filter((line) => line.length > 0);
  const startIndex = Math.max(0, lines.length - count);
  return lines.slice(startIndex).map((line, offset) => ({
    index: startIndex + offset + 1,
    event: parseEventLine(line)
  }));
}

function buildKnownArtifacts(artifactsDir: string, artifactFiles: string[]): RunKnownArtifacts {
  const names = new Set(artifactFiles);
  return {
    requirements: names.has("requirements.json")
      ? path.join(artifactsDir, "requirements.json")
      : null,
    research: names.has("research.json") ? path.join(artifactsDir, "research.json") : null,
    plan: names.has("plan.json") ? path.join(artifactsDir, "plan.json") : null,
    planMarkdown: names.has("plan.md") ? path.join(artifactsDir, "plan.md") : null,
    planReviews: matchingArtifactPaths(artifactsDir, artifactFiles, /^plan-review-.+\.json$/),
    executionPolicies: matchingArtifactPaths(
      artifactsDir,
      artifactFiles,
      /^execution-policy-.+\.json$/
    ),
    implementations: matchingArtifactPaths(
      artifactsDir,
      artifactFiles,
      /^implementation-\d+\.json$/
    ),
    verifications: matchingArtifactPaths(artifactsDir, artifactFiles, /^verification-\d+\.json$/),
    reviews: matchingArtifactPaths(artifactsDir, artifactFiles, /^review-\d+\.json$/),
    lanePlan: names.has("lane-plan.json") ? path.join(artifactsDir, "lane-plan.json") : null,
    laneEvaluation: names.has("lane-evaluation.json")
      ? path.join(artifactsDir, "lane-evaluation.json")
      : null,
    integration: names.has("integration.json") ? path.join(artifactsDir, "integration.json") : null,
    finalVerification: names.has("verification-final.json")
      ? path.join(artifactsDir, "verification-final.json")
      : null,
    finalReview: names.has("review-final.json")
      ? path.join(artifactsDir, "review-final.json")
      : null,
    laneArtifacts: matchingArtifactPaths(artifactsDir, artifactFiles, /^lanes\/[^/]+\/.+/)
  };
}

function matchingArtifactPaths(
  artifactsDir: string,
  artifactFiles: string[],
  pattern: RegExp
): string[] {
  return artifactFiles
    .filter((name) => pattern.test(name))
    .sort(compareArtifactNames)
    .map((name) => path.join(artifactsDir, name));
}

function latestNumberedArtifact(artifactFiles: string[], prefix: string): string | null {
  const pattern = new RegExp(`^${escapeRegExp(prefix)}-(\\d+)\\.json$`);
  const matches = artifactFiles
    .map((name) => {
      const match = pattern.exec(name);
      return match ? { name, index: Number(match[1]) } : null;
    })
    .filter((value): value is { name: string; index: number } => value !== null)
    .sort((left, right) => right.index - left.index || right.name.localeCompare(left.name));

  return matches[0]?.name ?? null;
}

function compareArtifactNames(left: string, right: string): number {
  return left.localeCompare(right, undefined, {
    numeric: true
  });
}

function pathCandidates(run: string, repoPath: string): string[] {
  if (path.isAbsolute(run)) {
    return [run];
  }

  return unique([path.resolve(process.cwd(), run), path.resolve(repoPath, run)]);
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}

async function isDirectory(filePath: string): Promise<boolean> {
  try {
    return (await stat(filePath)).isDirectory();
  } catch (error) {
    if (isNotFound(error)) {
      return false;
    }
    throw error;
  }
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch (error) {
    if (isNotFound(error)) {
      return false;
    }
    throw error;
  }
}

async function readTextFileIfExists(filePath: string): Promise<string | null> {
  try {
    return await readFile(filePath, "utf8");
  } catch (error) {
    if (isNotFound(error)) {
      return null;
    }
    throw error;
  }
}

function parseEventLine(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    return line;
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isNotFound(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}
