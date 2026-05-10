import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { trackFixtureRepo } from "./helpers/gitRepo.js";

async function createRepoFixture(): Promise<string> {
  const repoPath = trackFixtureRepo(await mkdtemp(path.join(os.tmpdir(), "agent-loop-config-")));
  await mkdir(path.join(repoPath, ".agent-loop"), { recursive: true });
  return repoPath;
}

describe("loadConfig", () => {
  it("rejects a missing repository path before resolving run artifacts", async () => {
    const missingRepoPath = path.join(os.tmpdir(), `agent-loop-missing-${process.pid}`);

    await expect(loadConfig({ repo: missingRepoPath })).rejects.toThrow(
      `Repository not found: ${missingRepoPath}`
    );
  });

  it("loads the README minimal config example", async () => {
    const repoPath = await createRepoFixture();
    await writeFile(
      path.join(repoPath, ".agent-loop", "config.yml"),
      [
        "mode: default",
        "max_iterations: 3",
        "max_plan_revisions: 3",
        "sandbox:",
        "  network: false",
        "tests:",
        "  default_commands:",
        "    - npm test",
        "limits:",
        "  max_diff_lines: 800",
        "  stop_on_new_dependency: true",
        "  stop_on_lockfile_change: true",
        "  stop_on_migration: true",
        "  stop_on_auth_or_payment_change: true",
        "  stop_on_large_diff: true",
        "  stop_on_forbidden_path: true",
        "  forbidden_paths:",
        "    - .env",
        "    - .env.",
        "    - .npmrc",
        "    - .pypirc",
        "    - .agent-loop/",
        "    - .ssh/"
      ].join("\n"),
      "utf8"
    );

    const config = await loadConfig({ repo: repoPath });

    expect(config.max_iterations).toBe(3);
    expect(config.mode).toBe("default");
    expect(config.max_plan_revisions).toBe(3);
    expect(config.sandbox.network).toBe(false);
    expect(config.sandbox.requirements).toBe("externalSandbox");
    expect(config.sandbox.implementer).toBe("externalSandbox");
    expect(config.tests.default_commands).toEqual(["npm test"]);
    expect(config.parallelism).toEqual({
      global_max_active_agents: 6,
      fail_on_cap_exceeded: true
    });
    expect(config.research).toEqual({
      subagent_count: 3,
      max_subagent_count: 4
    });
    expect(config.review).toEqual({
      subagent_count: 2,
      max_subagent_count: 3,
      target: "uncommittedChanges",
      delivery: "detached"
    });
    expect(config.implementation).toEqual({
      lane_count: 2,
      max_lane_count: 3,
      max_lane_attempts: 2,
      max_allowed_touch_points_per_lane: 5
    });
    expect(config.integration).toEqual({
      max_fix_attempts: 1
    });
    expect(config.limits).toEqual({
      max_diff_lines: 800,
      stop_on_new_dependency: true,
      stop_on_lockfile_change: true,
      stop_on_migration: true,
      stop_on_auth_or_payment_change: true,
      stop_on_large_diff: true,
      stop_on_forbidden_path: true,
      forbidden_paths: [".env", ".env.", ".npmrc", ".pypirc", ".agent-loop/", ".ssh/"]
    });
    expect(config.logging).toEqual({
      level: "info",
      format: "pretty",
      debug_protocol: false,
      redact: true
    });
    expect(config.otel).toEqual({
      enabled: false,
      service_name: "agent-loop",
      endpoint: null,
      protocol: "http/protobuf",
      logs: false,
      console: false
    });
  });

  it("loads the checked-in config example", async () => {
    const repoPath = await createRepoFixture();
    const example = await readFile(".agent-loop/config.yml.example", "utf8");
    await writeFile(path.join(repoPath, ".agent-loop", "config.yml"), example, "utf8");

    const config = await loadConfig({ repo: repoPath });

    expect(config.mode).toBe("default");
    expect(config.max_iterations).toBe(3);
    expect(config.sandbox.network).toBe(false);
  });

  it("loads yolo mode from YAML and lets CLI mode override config", async () => {
    const yoloRepo = await createRepoFixture();
    await writeFile(
      path.join(yoloRepo, ".agent-loop", "config.yml"),
      ["mode: yolo"].join("\n"),
      "utf8"
    );

    const yoloConfig = await loadConfig({ repo: yoloRepo });
    expect(yoloConfig.mode).toBe("yolo");

    const overrideRepo = await createRepoFixture();
    await writeFile(
      path.join(overrideRepo, ".agent-loop", "config.yml"),
      ["mode: default"].join("\n"),
      "utf8"
    );

    const overrideConfig = await loadConfig({
      repo: overrideRepo,
      mode: "yolo"
    });
    expect(overrideConfig.mode).toBe("yolo");

    const invalidRepo = await createRepoFixture();
    await writeFile(
      path.join(invalidRepo, ".agent-loop", "config.yml"),
      ["mode: unsafe"].join("\n"),
      "utf8"
    );
    await expect(loadConfig({ repo: invalidRepo })).rejects.toThrow(/Unsupported mode: unsafe/);
  });

  it("merges CLI options over config file values over defaults and normalizes paths", async () => {
    const repoPath = await createRepoFixture();
    await writeFile(
      path.join(repoPath, ".agent-loop", "config.yml"),
      [
        "max_iterations: 2",
        "max_plan_revisions: 4",
        "use_worktree: false",
        "sandbox:",
        "  network: false",
        "tests:",
        "  default_commands:",
        "    - npm test",
        "parallelism:",
        "  global_max_active_agents: 4",
        "  fail_on_cap_exceeded: false",
        "research:",
        "  subagent_count: 2",
        "review:",
        "  subagent_count: 1",
        "implementation:",
        "  lane_count: 1",
        "integration:",
        "  max_fix_attempts: 2",
        "limits:",
        "  max_diff_lines: 100",
        "  stop_on_new_dependency: false",
        "  stop_on_lockfile_change: false",
        "  stop_on_migration: false",
        "  stop_on_auth_or_payment_change: false",
        "  stop_on_large_diff: false",
        "  stop_on_forbidden_path: false",
        "  forbidden_paths:",
        "    - secrets/**",
        "app_server:",
        "  request_timeout_ms: 3000",
        "  turn_timeout_ms: 4000",
        "paths:",
        "  run_root: configured-runs",
        "logging:",
        "  level: warn",
        "  format: json",
        "  debug_protocol: true",
        "otel:",
        "  enabled: true",
        "  service_name: agent-loop-yaml",
        "  endpoint: http://yaml.example:4318",
        "  protocol: http/protobuf",
        "  console: true"
      ].join("\n"),
      "utf8"
    );

    const config = await loadConfig({
      repo: repoPath,
      maxIterations: 5,
      network: true,
      tests: ["npm run test:cli"],
      logLevel: "debug",
      logFormat: "pretty",
      debugProtocol: false,
      otelEndpoint: "http://cli.example:4318",
      otelServiceName: "agent-loop-cli",
      otelProtocol: "grpc",
      otelConsole: false
    });

    expect(config.repoPath).toBe(repoPath);
    expect(config.max_iterations).toBe(5);
    expect(config.max_plan_revisions).toBe(4);
    expect(config.use_worktree).toBe(false);
    expect(config.auto_commit).toBe(false);
    expect(config.sandbox.requirements).toBe("externalSandbox");
    expect(config.sandbox.implementer).toBe("externalSandbox");
    expect(config.sandbox.network).toBe(true);
    expect(config.tests.default_commands).toEqual(["npm run test:cli"]);
    expect(config.parallelism).toEqual({
      global_max_active_agents: 4,
      fail_on_cap_exceeded: false
    });
    expect(config.research).toEqual({
      subagent_count: 2,
      max_subagent_count: 4
    });
    expect(config.review).toEqual({
      subagent_count: 1,
      max_subagent_count: 3,
      target: "uncommittedChanges",
      delivery: "detached"
    });
    expect(config.implementation).toEqual({
      lane_count: 1,
      max_lane_count: 3,
      max_lane_attempts: 2,
      max_allowed_touch_points_per_lane: 5
    });
    expect(config.integration).toEqual({
      max_fix_attempts: 2
    });
    expect(config.limits).toEqual({
      max_diff_lines: 100,
      stop_on_new_dependency: false,
      stop_on_lockfile_change: false,
      stop_on_migration: false,
      stop_on_auth_or_payment_change: false,
      stop_on_large_diff: false,
      stop_on_forbidden_path: false,
      forbidden_paths: ["secrets/**"]
    });
    expect(config.app_server.request_timeout_ms).toBe(3000);
    expect(config.app_server.turn_timeout_ms).toBe(4000);
    expect(config.paths.run_root).toBe(path.resolve(repoPath, "configured-runs"));
    expect(config.paths.worktree_root).toBe(path.resolve(repoPath, ".agent-loop/worktrees"));
    expect(config.logging).toMatchObject({
      level: "debug",
      format: "pretty",
      debug_protocol: false
    });
    expect(config.otel).toMatchObject({
      enabled: true,
      service_name: "agent-loop-cli",
      endpoint: "http://cli.example:4318",
      protocol: "grpc",
      console: false
    });
  });

  it("allows callers to override the implementation lane count", async () => {
    const repoPath = await createRepoFixture();

    const config = await loadConfig({
      repo: repoPath,
      useWorktree: false,
      implementationLaneCount: 1
    });

    expect(config.use_worktree).toBe(false);
    expect(config.implementation.lane_count).toBe(1);
    expect(config.implementation.max_lane_count).toBe(3);
  });

  it("rejects unsupported skill names", async () => {
    const repoPath = await createRepoFixture();
    await writeFile(
      path.join(repoPath, ".agent-loop", "config.yml"),
      ["skills:", "  planner: tmp/old-planner"].join("\n"),
      "utf8"
    );

    await expect(loadConfig({ repo: repoPath })).rejects.toThrow(
      /Unsupported skill for phase planner/
    );
  });

  it("accepts per-phase Codex sandbox overrides", async () => {
    const repoPath = await createRepoFixture();
    await writeFile(
      path.join(repoPath, ".agent-loop", "config.yml"),
      ["sandbox:", "  researcher: readOnly", "  implementer: workspaceWrite"].join("\n"),
      "utf8"
    );

    const config = await loadConfig({ repo: repoPath });

    expect(config.sandbox.researcher).toBe("readOnly");
    expect(config.sandbox.implementer).toBe("workspaceWrite");
  });

  it("rejects invalid logging and OTel config", async () => {
    const invalidLogRepo = await createRepoFixture();
    await writeFile(
      path.join(invalidLogRepo, ".agent-loop", "config.yml"),
      ["logging:", "  level: verbose"].join("\n"),
      "utf8"
    );

    await expect(loadConfig({ repo: invalidLogRepo })).rejects.toThrow(/Unsupported logging level/);

    const invalidFormatRepo = await createRepoFixture();
    await writeFile(
      path.join(invalidFormatRepo, ".agent-loop", "config.yml"),
      ["logging:", "  format: xml"].join("\n"),
      "utf8"
    );

    await expect(loadConfig({ repo: invalidFormatRepo })).rejects.toThrow(
      /Unsupported logging format/
    );

    const invalidOtelRepo = await createRepoFixture();
    await writeFile(
      path.join(invalidOtelRepo, ".agent-loop", "config.yml"),
      ["otel:", "  protocol: http/json"].join("\n"),
      "utf8"
    );

    await expect(loadConfig({ repo: invalidOtelRepo })).rejects.toThrow(
      /Unsupported OTel protocol/
    );

    const invalidForbiddenPathsRepo = await createRepoFixture();
    await writeFile(
      path.join(invalidForbiddenPathsRepo, ".agent-loop", "config.yml"),
      ["limits:", "  forbidden_paths:", "    - ''"].join("\n"),
      "utf8"
    );

    await expect(loadConfig({ repo: invalidForbiddenPathsRepo })).rejects.toThrow(
      /limits\.forbidden_paths must contain non-empty strings/
    );
  });

  it("rejects v0.4 parallelism caps and counts outside supported bounds", async () => {
    const researchCountRepo = await createRepoFixture();
    await writeFile(
      path.join(researchCountRepo, ".agent-loop", "config.yml"),
      ["research:", "  subagent_count: 5"].join("\n"),
      "utf8"
    );

    await expect(loadConfig({ repo: researchCountRepo })).rejects.toThrow(
      /research\.subagent_count/
    );

    const researchCapRepo = await createRepoFixture();
    await writeFile(
      path.join(researchCapRepo, ".agent-loop", "config.yml"),
      ["research:", "  max_subagent_count: 5"].join("\n"),
      "utf8"
    );

    await expect(loadConfig({ repo: researchCapRepo })).rejects.toThrow(
      /research\.max_subagent_count/
    );

    const reviewCountRepo = await createRepoFixture();
    await writeFile(
      path.join(reviewCountRepo, ".agent-loop", "config.yml"),
      ["review:", "  subagent_count: 4"].join("\n"),
      "utf8"
    );

    await expect(loadConfig({ repo: reviewCountRepo })).rejects.toThrow(/review\.subagent_count/);

    const laneCountRepo = await createRepoFixture();
    await writeFile(
      path.join(laneCountRepo, ".agent-loop", "config.yml"),
      ["implementation:", "  lane_count: 4"].join("\n"),
      "utf8"
    );

    await expect(loadConfig({ repo: laneCountRepo })).rejects.toThrow(/implementation\.lane_count/);

    const laneCapRepo = await createRepoFixture();
    await writeFile(
      path.join(laneCapRepo, ".agent-loop", "config.yml"),
      ["implementation:", "  max_lane_count: 4"].join("\n"),
      "utf8"
    );

    await expect(loadConfig({ repo: laneCapRepo })).rejects.toThrow(
      /implementation\.max_lane_count/
    );
  });
});
