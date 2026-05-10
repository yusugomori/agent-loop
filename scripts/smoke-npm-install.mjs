#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const repoRoot = process.cwd();
const packDir = join(tmpdir(), "agent-loop-pack");
const installDir = join(tmpdir(), "agent-loop-install-smoke");
const cacheDir = join(tmpdir(), "agent-loop-npm-cache");

await rm(packDir, { recursive: true, force: true });
await rm(installDir, { recursive: true, force: true });
await mkdir(packDir, { recursive: true });

const env = {
  ...process.env,
  npm_config_cache: cacheDir,
  npm_config_prefer_offline: "true"
};

const pack = run("npm", ["pack", "--json", "--ignore-scripts", "--pack-destination", packDir], {
  cwd: repoRoot,
  env
});
const [packed] = JSON.parse(pack.stdout);
const tarball = join(packDir, packed.filename);

run("npm", ["install", "--prefix", installDir, tarball], { cwd: repoRoot, env });
run(join(installDir, "node_modules", ".bin", "agent-loop"), ["--help"], {
  cwd: repoRoot,
  env
});

function run(command, args, options) {
  const result = spawnSync(command, args, {
    ...options,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"]
  });

  if (result.status !== 0) {
    process.stdout.write(result.stdout);
    process.stderr.write(result.stderr);
    throw new Error(`${command} ${args.join(" ")} failed with exit code ${result.status}`);
  }

  return result;
}
