import { shellQuote } from "../utils/exec.js";

export function gitWithSafeDirectory(args: string, safeDirectory: string): string {
  return `git -c safe.directory=${shellQuote(safeDirectory)} ${args}`;
}

export function gitWithAnySafeDirectory(args: string): string {
  return `git -c safe.directory='*' ${args}`;
}
