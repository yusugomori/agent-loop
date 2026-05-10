import { readFile } from "node:fs/promises";
import path from "node:path";

export type NormalizedWorkflowInput = {
  source: "task" | "requirements";
  content: string;
  titleHint: string;
  sourcePath?: string;
};

export type NormalizeWorkflowInputOptions = {
  task?: string;
  requirements?: string;
  repoPath?: string;
  cwd?: string;
};

export async function normalizeWorkflowInput(
  input: NormalizeWorkflowInputOptions
): Promise<NormalizedWorkflowInput> {
  const task = input.task?.trim();
  const requirements = input.requirements?.trim();
  const hasTask = Boolean(task);
  const hasRequirements = Boolean(requirements);

  if (hasTask === hasRequirements) {
    throw new Error("exactly one of task or requirements is required");
  }

  if (task) {
    return {
      source: "task",
      content: task.endsWith("\n") ? task : `${task}\n`,
      titleHint: titleFromMarkdown(task)
    };
  }

  const basePath = input.repoPath ?? input.cwd ?? process.cwd();
  if (!requirements) {
    throw new Error("exactly one of task or requirements is required");
  }
  const sourcePath = path.isAbsolute(requirements)
    ? requirements
    : path.resolve(basePath, requirements);
  const content = await readFile(sourcePath, "utf8");

  return {
    source: "requirements",
    content: content.endsWith("\n") ? content : `${content}\n`,
    titleHint: titleFromMarkdown(content),
    sourcePath
  };
}

export function titleFromMarkdown(content: string): string {
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.length === 0) {
      continue;
    }

    return trimmed.replace(/^#{1,6}\s+/, "").trim() || "task";
  }

  return "task";
}
