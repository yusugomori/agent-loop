import { access, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { runCommand } from "../../src/utils/exec.js";

const createdFixtureRepos = new Set<string>();

export function trackFixtureRepo(repoPath: string): string {
  createdFixtureRepos.add(repoPath);
  return repoPath;
}

export async function cleanupFixtureRepos(): Promise<void> {
  if (process.env.AGENT_LOOP_KEEP_TMP === "1") {
    return;
  }

  const repoPaths = [...createdFixtureRepos];
  createdFixtureRepos.clear();

  await Promise.all(
    repoPaths.map((repoPath) =>
      rm(repoPath, {
        recursive: true,
        force: true
      })
    )
  );
}

export async function createFixtureGitRepo(prefix = "agent-loop-git-"): Promise<string> {
  const repoPath = trackFixtureRepo(await realpath(await mkdtemp(path.join(os.tmpdir(), prefix))));
  await runRequired("git init", repoPath);
  await runRequired("git config user.email test@example.com", repoPath);
  await runRequired("git config user.name Test", repoPath);

  await mkdir(path.join(repoPath, ".agent-loop"), { recursive: true });
  await writeFile(
    path.join(repoPath, ".agent-loop", "config.yml"),
    ["implementation:", "  lane_count: 1", ""].join("\n"),
    "utf8"
  );
  await writeFile(path.join(repoPath, "README.md"), "# Fixture\n", "utf8");
  await runRequired("git add .", repoPath);
  await runRequired("git commit -m initial", repoPath);

  return repoPath;
}

export async function createMinimalFixtureGitRepo(
  options: { fakeScriptPath?: string; prefix?: string } = {}
): Promise<string> {
  const repoPath = trackFixtureRepo(
    await realpath(await mkdtemp(path.join(os.tmpdir(), options.prefix ?? "agent-loop-minimal-")))
  );
  const fakeScriptPath =
    options.fakeScriptPath ??
    path.join(process.cwd(), "test", "fixtures", "fake-app-server", "dry-run.json");

  await mkdir(path.join(repoPath, ".agent-loop"), { recursive: true });
  await writeFile(path.join(repoPath, "README.md"), "# Minimal Fixture\n\nHello.\n", "utf8");
  await writeFile(
    path.join(repoPath, ".gitignore"),
    ".agent-loop/runs/\n.agent-loop/worktrees/\n",
    "utf8"
  );
  await writeFile(
    path.join(repoPath, ".agent-loop", "config.yml"),
    [
      "app_server:",
      `  fake_script: ${fakeScriptPath}`,
      "implementation:",
      "  lane_count: 1",
      ""
    ].join("\n"),
    "utf8"
  );

  await ensureFixtureGitRepo(repoPath);
  return repoPath;
}

export async function ensureFixtureGitRepo(repoPath: string): Promise<void> {
  if (!(await exists(path.join(repoPath, ".git")))) {
    await runRequired("git init", repoPath);
  }

  await runRequired("git config user.email test@example.com", repoPath);
  await runRequired("git config user.name Test", repoPath);
  await runRequired("git add .", repoPath);

  const head = await runCommand({
    command: "git rev-parse --verify HEAD",
    cwd: repoPath
  });
  if (head.exitCode !== 0) {
    await runRequired("git commit -m initial", repoPath);
  }
}

export async function createRiskFixtureGitRepo(): Promise<string> {
  const repoPath = await createFixtureGitRepo("agent-loop-risk-");
  await mkdir(path.join(repoPath, "prisma", "migrations"), { recursive: true });
  await mkdir(path.join(repoPath, "src", "auth"), { recursive: true });
  await mkdir(path.join(repoPath, "src", "payments"), { recursive: true });

  await writeFile(path.join(repoPath, "package.json"), '{"dependencies":{}}\n', "utf8");
  await writeFile(path.join(repoPath, "package-lock.json"), '{"lockfileVersion":3}\n', "utf8");
  await writeFile(path.join(repoPath, "prisma", "migrations", "001.sql"), "-- initial\n", "utf8");
  await writeFile(
    path.join(repoPath, "src", "auth", "login.ts"),
    "export const ok = true;\n",
    "utf8"
  );
  await writeFile(
    path.join(repoPath, "src", "payments", "stripe.ts"),
    "export const enabled = true;\n",
    "utf8"
  );
  await writeFile(path.join(repoPath, ".env"), "PLACEHOLDER=1\n", "utf8");
  await runRequired("git add .", repoPath);
  await runRequired("git commit -m risk-fixture", repoPath);

  return repoPath;
}

export async function runRequired(command: string, cwd: string): Promise<void> {
  const result = await runCommand({ command, cwd });
  if (result.exitCode !== 0) {
    throw new Error(`${command} failed\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
  }
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}
