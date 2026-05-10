import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { runCommand, shellQuote } from "../utils/exec.js";
import { gitWithSafeDirectory } from "./commands.js";

export type DiffStats = {
  files_changed: number;
  insertions: number;
  deletions: number;
};

export type DiffNumstatEntry = {
  path: string;
  insertions: number;
  deletions: number;
};

export type RiskFlag =
  | "new_dependency"
  | "lockfile_changed"
  | "migration_changed"
  | "auth_changed"
  | "payment_changed"
  | "large_diff"
  | "forbidden_path_changed"
  | "secrets_detected";

export type RiskFinding = {
  flag: RiskFlag;
  path: string | null;
  reason: string;
};

export type DiffRiskOptions = {
  maxDiffLines?: number;
  forbiddenPathPatterns?: string[];
};

const DEPENDENCY_MANIFESTS = new Set([
  "package.json",
  "Cargo.toml",
  "pyproject.toml",
  "requirements.txt",
  "go.mod"
]);

const LOCKFILES = new Set([
  "pnpm-lock.yaml",
  "yarn.lock",
  "package-lock.json",
  "Cargo.lock",
  "poetry.lock",
  "go.sum"
]);

export const DEFAULT_FORBIDDEN_PATH_PATTERNS = [
  ".env",
  ".env.",
  ".npmrc",
  ".pypirc",
  ".agent-loop/",
  ".ssh/"
];

export async function getDiffNameOnly(cwd: string): Promise<string[]> {
  const result = await runCommand({
    command: gitWithSafeDirectory("diff --name-only HEAD --", cwd),
    cwd
  });
  ensureGitCommandSucceeded(result.exitCode, result.stderr, "git diff --name-only");

  return result.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

export async function getDiffNumstat(cwd: string): Promise<DiffNumstatEntry[]> {
  const result = await runCommand({
    command: gitWithSafeDirectory("diff --numstat HEAD --", cwd),
    cwd
  });
  ensureGitCommandSucceeded(result.exitCode, result.stderr, "git diff --numstat");

  return result.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map(parseNumstatLine);
}

export async function getDiffStat(cwd: string): Promise<DiffStats> {
  const entries = await getDiffNumstat(cwd);
  return {
    files_changed: entries.length,
    insertions: entries.reduce((sum, entry) => sum + entry.insertions, 0),
    deletions: entries.reduce((sum, entry) => sum + entry.deletions, 0)
  };
}

export async function getDiffRiskFlags(
  cwd: string,
  options: DiffRiskOptions = {}
): Promise<RiskFlag[]> {
  const findings = await getDiffRiskFindings(cwd, options);
  return uniquePreserveOrder(findings.map((finding) => finding.flag));
}

export async function getDiffRiskFindings(
  cwd: string,
  options: DiffRiskOptions = {}
): Promise<RiskFinding[]> {
  const [files, stats, patch] = await Promise.all([
    getDiffNameOnly(cwd),
    getDiffStat(cwd),
    getDiffPatch(cwd, { unified: 0 })
  ]);
  const findings: RiskFinding[] = [];

  for (const file of files) {
    const normalized = normalizeGitPath(file);
    const baseName = path.posix.basename(normalized);

    if (DEPENDENCY_MANIFESTS.has(baseName)) {
      findings.push({
        flag: "new_dependency",
        path: normalized,
        reason: `${normalized} is a dependency manifest`
      });
    }
    if (LOCKFILES.has(baseName)) {
      findings.push({
        flag: "lockfile_changed",
        path: normalized,
        reason: `${normalized} is a dependency lockfile`
      });
    }
    if (isMigrationPath(normalized)) {
      findings.push({
        flag: "migration_changed",
        path: normalized,
        reason: `${normalized} is under a migration path`
      });
    }
    if (isAuthPath(normalized)) {
      findings.push({
        flag: "auth_changed",
        path: normalized,
        reason: `${normalized} matches an auth-sensitive path`
      });
    }
    if (isPaymentPath(normalized)) {
      findings.push({
        flag: "payment_changed",
        path: normalized,
        reason: `${normalized} matches a payment-sensitive path`
      });
    }
    if (isForbiddenPath(normalized, options.forbiddenPathPatterns)) {
      findings.push({
        flag: "forbidden_path_changed",
        path: normalized,
        reason: `${normalized} matches a forbidden path pattern`
      });
    }
  }

  const changedLines = stats.insertions + stats.deletions;
  if (options.maxDiffLines !== undefined && changedLines > options.maxDiffLines) {
    findings.push({
      flag: "large_diff",
      path: null,
      reason: `diff has ${changedLines} changed lines, exceeding limit ${options.maxDiffLines}`
    });
  }

  findings.push(...findSecretLikeAdditions(patch));

  return findings;
}

export async function getDiffSummary(cwd: string, options: DiffRiskOptions = {}): Promise<string> {
  const [files, stats, flags] = await Promise.all([
    getDiffNameOnly(cwd),
    getDiffStat(cwd),
    getDiffRiskFlags(cwd, options)
  ]);

  return [
    "## Changed files",
    ...(files.length > 0 ? files.map((file) => `- ${file}`) : ["- none"]),
    "",
    "## Diff stats",
    `- files_changed: ${stats.files_changed}`,
    `- insertions: ${stats.insertions}`,
    `- deletions: ${stats.deletions}`,
    "",
    "## Risk flags",
    ...(flags.length > 0 ? flags.map((flag) => `- ${flag}`) : ["- none"])
  ].join("\n");
}

export async function writeFinalPatch(cwd: string, outputPath: string): Promise<void> {
  const patch = await getDiffPatch(cwd);
  await writeFile(outputPath, patch, "utf8");
}

export async function writePatch(cwd: string, outputPath: string): Promise<void> {
  const patch = await getDiffPatch(cwd);
  await mkdir(path.dirname(outputPath), { recursive: true });
  await writeFile(outputPath, patch, "utf8");
}

export type PatchCheckResult = {
  path: string;
  ok: boolean;
  stdout: string;
  stderr: string;
};

export async function checkApplyPatch(cwd: string, patchPath: string): Promise<PatchCheckResult> {
  return checkPatch(cwd, patchPath, []);
}

export async function checkReverseApplyPatch(
  cwd: string,
  patchPath: string
): Promise<PatchCheckResult> {
  return checkPatch(cwd, patchPath, ["--reverse"]);
}

async function checkPatch(
  cwd: string,
  patchPath: string,
  flags: string[]
): Promise<PatchCheckResult> {
  const result = await runCommand({
    command: gitWithSafeDirectory(
      `apply ${[...flags, "--check", shellQuote(patchPath)].join(" ")}`,
      cwd
    ),
    cwd
  });
  return {
    path: patchPath,
    ok: result.exitCode === 0,
    stdout: result.stdout,
    stderr: result.stderr
  };
}

export async function applyPatch(
  cwd: string,
  patchPath: string,
  options: { index?: boolean; reject?: boolean } = {}
): Promise<void> {
  const flags = [
    options.index ? "--index" : null,
    options.reject ? "--reject" : null,
    shellQuote(patchPath)
  ]
    .filter((value): value is string => value !== null)
    .join(" ");
  const result = await runCommand({
    command: gitWithSafeDirectory(`apply ${flags}`, cwd),
    cwd
  });
  ensureGitCommandSucceeded(result.exitCode, result.stderr, "git apply");
}

export async function getDiffPatch(
  cwd: string,
  options: { unified?: number } = {}
): Promise<string> {
  const unified = options.unified === undefined ? "" : ` --unified=${options.unified}`;
  const result = await runCommand({
    command: gitWithSafeDirectory(`diff${unified} HEAD --`, cwd),
    cwd
  });
  ensureGitCommandSucceeded(result.exitCode, result.stderr, "git diff");
  return result.stdout;
}

function parseNumstatLine(line: string): DiffNumstatEntry {
  const [insertionsRaw, deletionsRaw, ...pathParts] = line.split(/\t+/);
  return {
    insertions: insertionsRaw === "-" ? 0 : Number.parseInt(insertionsRaw, 10),
    deletions: deletionsRaw === "-" ? 0 : Number.parseInt(deletionsRaw, 10),
    path: pathParts.join("\t")
  };
}

function normalizeGitPath(value: string): string {
  return value.replace(/\\/g, "/").replace(/^\.\/+/, "");
}

function isMigrationPath(value: string): boolean {
  return (
    value.startsWith("migrations/") ||
    value.startsWith("db/migrations/") ||
    value.startsWith("prisma/migrations/") ||
    value.includes("/migrations/")
  );
}

function isAuthPath(value: string): boolean {
  return /(^|\/)(auth|authentication|authorization|login|session|token|password)(\/|[-_.]|$)/i.test(
    value
  );
}

function isPaymentPath(value: string): boolean {
  return /(^|\/)(payment|payments|billing|stripe|checkout)(\/|[-_.]|$)/i.test(value);
}

function isForbiddenPath(value: string, patterns = DEFAULT_FORBIDDEN_PATH_PATTERNS): boolean {
  return patterns.some((pattern) => matchesForbiddenPathPattern(value, normalizeGitPath(pattern)));
}

function matchesForbiddenPathPattern(value: string, pattern: string): boolean {
  if (pattern.length === 0) {
    return false;
  }
  if (pattern.endsWith("/**")) {
    const prefix = pattern.slice(0, -2);
    return value.startsWith(prefix);
  }
  if (pattern.includes("*")) {
    return globSegmentPattern(pattern).test(value);
  }
  if (pattern.endsWith("/") || pattern.endsWith(".")) {
    return value.startsWith(pattern);
  }
  return value === pattern;
}

function globSegmentPattern(pattern: string): RegExp {
  const escaped = pattern
    .split("*")
    .map((part) => part.replace(/[|\\{}()[\]^$+?.]/g, "\\$&"))
    .join("[^/]*");
  return new RegExp(`^${escaped}$`);
}

function findSecretLikeAdditions(patch: string): RiskFinding[] {
  const findings: RiskFinding[] = [];
  const pathsWithFindings = new Set<string>();
  let currentPath: string | null = null;

  for (const line of patch.split(/\r?\n/)) {
    if (line.startsWith("+++ ")) {
      currentPath = parsePatchPath(line.slice(4).trim());
      continue;
    }
    if (line.startsWith("+") && !line.startsWith("+++")) {
      const added = line.slice(1);
      const secretLike =
        /-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(added) ||
        /\b(api[_-]?key|api[_-]?token|access[_-]?token|auth[_-]?token|secret(?:[_-]?token)?|password)\b\s*[:=]\s*["']?[A-Za-z0-9_./+=-]{16,}/i.test(
          added
        );
      const findingKey = currentPath ?? "(unknown)";
      if (secretLike && !pathsWithFindings.has(findingKey)) {
        pathsWithFindings.add(findingKey);
        findings.push({
          flag: "secrets_detected",
          path: currentPath,
          reason: currentPath
            ? `${currentPath} contains a secret-like added line`
            : "diff contains a secret-like added line"
        });
      }
    }
  }

  return findings;
}

function parsePatchPath(value: string): string | null {
  if (value === "/dev/null") {
    return null;
  }
  return normalizeGitPath(value.replace(/^b\//, ""));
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

function ensureGitCommandSucceeded(exitCode: number | null, stderr: string, command: string): void {
  if (exitCode !== 0) {
    throw new Error(`${command} failed: ${stderr.trim()}`);
  }
}

export function quoteGitPath(value: string): string {
  return shellQuote(value);
}
