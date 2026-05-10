import { runCommand, shellQuote } from "../utils/exec.js";
import { gitWithSafeDirectory } from "./commands.js";

export type CreateCommitOptions = {
  cwd: string;
  message: string;
  authorName?: string;
  authorEmail?: string;
};

export type CreateCommitResult = {
  committed: true;
  sha: string;
  message: string;
  stdout: string;
  stderr: string;
};

export async function hasChanges(cwd: string): Promise<boolean> {
  const result = await runCommand({
    command: gitWithSafeDirectory("status --porcelain -- . ':(exclude).agent-loop'", cwd),
    cwd
  });
  ensureGitCommandSucceeded(result.exitCode, result.stderr, "git status --porcelain");
  return result.stdout.trim().length > 0;
}

export async function getHeadSha(cwd: string): Promise<string> {
  const result = await runCommand({
    command: gitWithSafeDirectory("rev-parse HEAD", cwd),
    cwd
  });
  ensureGitCommandSucceeded(result.exitCode, result.stderr, "git rev-parse HEAD");
  return result.stdout.trim();
}

export async function createCommit(options: CreateCommitOptions): Promise<CreateCommitResult> {
  const addResult = await runCommand({
    command: gitWithSafeDirectory("add -A -- . ':(exclude).agent-loop'", options.cwd),
    cwd: options.cwd
  });
  ensureGitCommandSucceeded(addResult.exitCode, addResult.stderr, "git add -A");

  const commitResult = await runCommand({
    command: gitWithSafeDirectory(`commit -m ${shellQuote(options.message)}`, options.cwd),
    cwd: options.cwd,
    env: authorEnv(options)
  });
  ensureGitCommandSucceeded(commitResult.exitCode, commitResult.stderr, "git commit");

  return {
    committed: true,
    sha: await getHeadSha(options.cwd),
    message: options.message,
    stdout: commitResult.stdout,
    stderr: commitResult.stderr
  };
}

function authorEnv(options: CreateCommitOptions): NodeJS.ProcessEnv | undefined {
  if (!options.authorName && !options.authorEmail) {
    return undefined;
  }

  return {
    ...(options.authorName ? { GIT_AUTHOR_NAME: options.authorName } : {}),
    ...(options.authorEmail ? { GIT_AUTHOR_EMAIL: options.authorEmail } : {})
  };
}

function ensureGitCommandSucceeded(exitCode: number | null, stderr: string, command: string): void {
  if (exitCode !== 0) {
    throw new Error(`${command} failed: ${stderr.trim()}`);
  }
}
