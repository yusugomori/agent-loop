import { randomUUID } from "node:crypto";
import {
  access,
  appendFile,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  writeFile
} from "node:fs/promises";
import path from "node:path";

export type ArtifactStorePaths = {
  runDir: string;
  artifactsDir: string;
  inputFile: string;
  stateFile: string;
  eventsFile: string;
  protocolEventsFile: string;
  finalPatchFile: string;
  summaryFile: string;
};

export type CreateArtifactStoreOptions = {
  runRoot: string;
  runId: string;
};

export class ArtifactStore {
  private static readonly operationQueues = new Map<string, Promise<unknown>>();

  readonly paths: ArtifactStorePaths;

  private constructor(paths: ArtifactStorePaths) {
    this.paths = paths;
  }

  static async create(options: CreateArtifactStoreOptions): Promise<ArtifactStore> {
    const runDir = path.join(options.runRoot, options.runId);
    const artifactsDir = path.join(runDir, "artifacts");
    await mkdir(artifactsDir, { recursive: true });

    return ArtifactStore.fromRunDir(runDir);
  }

  static open(runDir: string): ArtifactStore {
    return ArtifactStore.fromRunDir(runDir);
  }

  private static fromRunDir(runDir: string): ArtifactStore {
    const artifactsDir = path.join(runDir, "artifacts");
    return new ArtifactStore({
      runDir,
      artifactsDir,
      inputFile: path.join(runDir, "input.md"),
      stateFile: path.join(runDir, "state.json"),
      eventsFile: path.join(runDir, "events.jsonl"),
      protocolEventsFile: path.join(runDir, "protocol-events.jsonl"),
      finalPatchFile: path.join(runDir, "final.patch"),
      summaryFile: path.join(runDir, "summary.md")
    });
  }

  async writeInput(content: string): Promise<void> {
    await writeFile(this.paths.inputFile, content, "utf8");
  }

  async writeState(value: unknown): Promise<void> {
    await this.enqueue(this.paths.stateFile, () => this.writeStateUnlocked(value));
  }

  async readState<T>(): Promise<T | null> {
    await this.waitForPending(this.paths.stateFile);
    return this.readStateUnlocked<T>();
  }

  async updateState<T extends Record<string, unknown>>(partial: Partial<T>): Promise<T> {
    return this.enqueue(this.paths.stateFile, async () => {
      const current = (await this.readStateUnlocked<T>()) ?? ({} as T);
      const next = { ...current, ...partial } as T;
      await this.writeStateUnlocked(next);
      return next;
    });
  }

  async appendEvent(event: unknown): Promise<void> {
    await this.enqueue(this.paths.eventsFile, () =>
      appendFile(this.paths.eventsFile, `${JSON.stringify(event)}\n`, "utf8")
    );
  }

  async appendProtocolEvent(event: unknown): Promise<void> {
    await this.enqueue(this.paths.protocolEventsFile, () =>
      appendFile(this.paths.protocolEventsFile, `${JSON.stringify(event)}\n`, "utf8")
    );
  }

  private async readStateUnlocked<T>(): Promise<T | null> {
    try {
      const content = await readFile(this.paths.stateFile, "utf8");
      return JSON.parse(content) as T;
    } catch (error) {
      if (isNotFound(error)) {
        return null;
      }
      throw error;
    }
  }

  private async writeStateUnlocked(value: unknown): Promise<void> {
    await atomicWriteFile(this.paths.stateFile, `${JSON.stringify(value, null, 2)}\n`);
  }

  async writeJsonArtifact(name: string, value: unknown): Promise<string> {
    const filePath = this.resolveArtifactPath(name.endsWith(".json") ? name : `${name}.json`);
    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
    return filePath;
  }

  async readJsonArtifact<T>(name: string): Promise<T> {
    const filePath = this.resolveArtifactPath(name.endsWith(".json") ? name : `${name}.json`);
    const content = await readFile(filePath, "utf8");
    return JSON.parse(content) as T;
  }

  async tryReadJsonArtifact<T>(name: string): Promise<T | null> {
    try {
      return await this.readJsonArtifact<T>(name);
    } catch (error) {
      if (isNotFound(error)) {
        return null;
      }
      throw error;
    }
  }

  async readTextArtifact(name: string): Promise<string> {
    const filePath = this.resolveArtifactPath(name);
    return readFile(filePath, "utf8");
  }

  async artifactExists(name: string): Promise<boolean> {
    const filePath = this.resolveArtifactPath(name);
    return fileExists(filePath);
  }

  async listArtifacts(options: { recursive?: boolean } = {}): Promise<string[]> {
    try {
      if (options.recursive) {
        return listFilesRecursive(this.paths.artifactsDir);
      }
      return (await readdir(this.paths.artifactsDir)).sort();
    } catch (error) {
      if (isNotFound(error)) {
        return [];
      }
      throw error;
    }
  }

  async writeTextArtifact(name: string, content: string): Promise<string> {
    const filePath = this.resolveArtifactPath(name);
    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(filePath, content, "utf8");
    return filePath;
  }

  async writePlanMarkdown(content: string, suffix = ""): Promise<string> {
    const fileName = suffix.length === 0 ? "plan.md" : `plan-${suffix}.md`;
    return this.writeTextArtifact(fileName, content);
  }

  async writeFinalPatch(content: string): Promise<void> {
    await writeFile(this.paths.finalPatchFile, content, "utf8");
  }

  async writeSummary(content: string): Promise<void> {
    await writeFile(this.paths.summaryFile, content, "utf8");
  }

  private resolveArtifactPath(name: string): string {
    const artifactsRoot = path.resolve(this.paths.artifactsDir);
    const filePath = path.resolve(artifactsRoot, name);
    if (filePath !== artifactsRoot && filePath.startsWith(`${artifactsRoot}${path.sep}`)) {
      return filePath;
    }

    throw new Error(`Artifact path escapes artifacts directory: ${name}`);
  }

  private async enqueue<T>(key: string, task: () => Promise<T>): Promise<T> {
    const queueKey = path.resolve(key);
    const previous = ArtifactStore.operationQueues.get(queueKey) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(task);
    ArtifactStore.operationQueues.set(queueKey, next);

    try {
      return await next;
    } finally {
      if (ArtifactStore.operationQueues.get(queueKey) === next) {
        ArtifactStore.operationQueues.delete(queueKey);
      }
    }
  }

  private async waitForPending(key: string): Promise<void> {
    const pending = ArtifactStore.operationQueues.get(path.resolve(key));
    if (pending) {
      await pending.catch(() => undefined);
    }
  }
}

function isNotFound(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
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

async function atomicWriteFile(filePath: string, content: string): Promise<void> {
  const tempPath = path.join(
    path.dirname(filePath),
    `.${path.basename(filePath)}.${process.pid}.${randomUUID()}.tmp`
  );
  try {
    await writeFile(tempPath, content, "utf8");
    await rename(tempPath, filePath);
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

async function listFilesRecursive(root: string): Promise<string[]> {
  const files: string[] = [];

  async function visit(directory: string, prefix: string): Promise<void> {
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name;
      const fullPath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        await visit(fullPath, relativePath);
      } else if (entry.isFile()) {
        files.push(relativePath);
      }
    }
  }

  await visit(root, "");
  return files.sort();
}
