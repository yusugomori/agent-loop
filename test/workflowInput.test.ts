import { mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { normalizeWorkflowInput } from "../src/workflow/input.js";
import { createRunId, slugifyRunIdPart } from "../src/workflow/runId.js";
import { trackFixtureRepo } from "./helpers/gitRepo.js";

describe("workflow input and run id", () => {
  it("normalizes an inline task", async () => {
    const input = await normalizeWorkflowInput({ task: "Fix login error" });

    expect(input).toEqual({
      source: "task",
      content: "Fix login error\n",
      titleHint: "Fix login error"
    });
  });

  it("normalizes a requirements file relative to the repo", async () => {
    const repoPath = trackFixtureRepo(await mkdtemp(path.join(os.tmpdir(), "agent-loop-input-")));
    const requirementsPath = path.join(repoPath, "requirements.md");
    await writeFile(requirementsPath, "# Login error\nDetails", "utf8");

    const input = await normalizeWorkflowInput({
      repoPath,
      requirements: "requirements.md"
    });

    expect(input.source).toBe("requirements");
    expect(input.sourcePath).toBe(requirementsPath);
    expect(input.content).toBe("# Login error\nDetails\n");
    expect(input.titleHint).toBe("Login error");
  });

  it("generates deterministic UTC run ids", () => {
    const date = new Date(Date.UTC(2026, 4, 7, 15, 30, 0));

    expect(slugifyRunIdPart("Login Error!")).toBe("login-error");
    expect(slugifyRunIdPart("日本語")).toBe("task");
    expect(createRunId({ title: "Login Error!" }, date)).toBe("20260507-153000-login-error");
  });
});
