#!/usr/bin/env node

import { chmod, cp } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));

await chmod(join(repoRoot, "dist", "cli.js"), 0o755);
await cp(
  join(repoRoot, "src", "skills", "builtins"),
  join(repoRoot, "dist", "skills", "builtins"),
  { recursive: true }
);
