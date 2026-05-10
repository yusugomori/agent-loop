import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  getDiffNameOnly,
  getDiffRiskFindings,
  getDiffRiskFlags,
  getDiffStat,
  getDiffSummary,
  writeFinalPatch
} from "../src/git/diff.js";
import { createRiskFixtureGitRepo, runRequired } from "./helpers/gitRepo.js";

describe("diff utilities", () => {
  it("produces file count, insertion, deletion, and risk flags from fixture diffs", async () => {
    const repoPath = await createRiskFixtureGitRepo();

    await writeFile(
      path.join(repoPath, "package.json"),
      '{"dependencies":{"left-pad":"1.3.0"}}\n',
      "utf8"
    );
    await writeFile(
      path.join(repoPath, "package-lock.json"),
      '{"lockfileVersion":3,"packages":{"left-pad":{}}}\n',
      "utf8"
    );
    await writeFile(
      path.join(repoPath, "prisma", "migrations", "001.sql"),
      "-- initial\nALTER TABLE users ADD COLUMN nickname text;\n",
      "utf8"
    );
    await writeFile(
      path.join(repoPath, "src", "auth", "login.ts"),
      'export const ok = true;\nexport const apiToken = "sk_test_12345678901234567890";\n',
      "utf8"
    );
    await writeFile(
      path.join(repoPath, "src", "payments", "stripe.ts"),
      "export const enabled = true;\nexport const checkout = true;\n",
      "utf8"
    );
    await writeFile(
      path.join(repoPath, ".env"),
      "PLACEHOLDER=1\nSECRET_TOKEN=12345678901234567890\n",
      "utf8"
    );

    const files = await getDiffNameOnly(repoPath);
    const stats = await getDiffStat(repoPath);
    const findings = await getDiffRiskFindings(repoPath, { maxDiffLines: 1 });
    const flags = await getDiffRiskFlags(repoPath, { maxDiffLines: 1 });
    const summary = await getDiffSummary(repoPath, { maxDiffLines: 1 });
    const patchPath = path.join(repoPath, "final.patch");
    await writeFinalPatch(repoPath, patchPath);

    expect(files).toEqual(
      expect.arrayContaining([
        ".env",
        "package-lock.json",
        "package.json",
        "prisma/migrations/001.sql",
        "src/auth/login.ts",
        "src/payments/stripe.ts"
      ])
    );
    expect(stats.files_changed).toBe(6);
    expect(stats.insertions).toBeGreaterThan(0);
    expect(stats.deletions).toBeGreaterThan(0);
    expect(flags).toEqual(
      expect.arrayContaining([
        "new_dependency",
        "lockfile_changed",
        "migration_changed",
        "auth_changed",
        "payment_changed",
        "large_diff",
        "forbidden_path_changed",
        "secrets_detected"
      ])
    );
    expect(findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          flag: "new_dependency",
          path: "package.json",
          reason: expect.stringContaining("dependency manifest")
        }),
        expect.objectContaining({
          flag: "lockfile_changed",
          path: "package-lock.json",
          reason: expect.stringContaining("dependency lockfile")
        }),
        expect.objectContaining({
          flag: "migration_changed",
          path: "prisma/migrations/001.sql",
          reason: expect.stringContaining("migration path")
        }),
        expect.objectContaining({
          flag: "large_diff",
          path: null,
          reason: expect.stringContaining("exceeding limit 1")
        }),
        expect.objectContaining({
          flag: "secrets_detected",
          path: expect.any(String),
          reason: expect.stringContaining("secret-like")
        })
      ])
    );
    expect(JSON.stringify(findings)).not.toContain("sk_test_12345678901234567890");
    expect(JSON.stringify(findings)).not.toContain("12345678901234567890");
    expect(summary).toContain("## Changed files");
    expect(summary).toContain("- new_dependency");
    expect(await readFile(patchPath, "utf8")).toContain("left-pad");
  });

  it("uses custom forbidden path patterns", async () => {
    const repoPath = await createRiskFixtureGitRepo();
    await mkdir(path.join(repoPath, "secrets"), { recursive: true });
    await writeFile(path.join(repoPath, "secrets", "fixture.txt"), "not actually secret\n", "utf8");
    await writeFile(path.join(repoPath, ".env.local"), "PLACEHOLDER=1\n", "utf8");
    await runRequired("git add secrets/fixture.txt .env.local", repoPath);

    const findings = await getDiffRiskFindings(repoPath, {
      forbiddenPathPatterns: ["secrets/**", ".env.*"]
    });

    expect(findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          flag: "forbidden_path_changed",
          path: "secrets/fixture.txt"
        }),
        expect.objectContaining({
          flag: "forbidden_path_changed",
          path: ".env.local"
        })
      ])
    );
  });
});
