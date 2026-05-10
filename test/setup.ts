import { afterEach } from "vitest";
import { cleanupFixtureRepos } from "./helpers/gitRepo.js";

afterEach(async () => {
  await cleanupFixtureRepos();
});
