import { access, readFile } from "node:fs/promises";
import path from "node:path";
import { type FileTextCheckCommandInput, fileTextCheckCommand } from "./portableCommands.js";
import type { VerifierCommandSource } from "./testCommands.js";

export type CommandPolicyInput = {
  cwd: string;
  source: VerifierCommandSource;
  command: string;
};

export type CommandPolicyDecision =
  | {
      action: "accepted";
      command: string;
      reason: string;
      blocking: false;
    }
  | {
      action: "normalized";
      command: string;
      reason: string;
      blocking: false;
    }
  | {
      action: "rejected";
      command: null;
      reason: string;
      blocking: true;
    };

const TRUSTED_SOURCES = new Set<VerifierCommandSource>(["builtin", "cli", "config", "inferred"]);
const AGENT_GENERATED_SOURCES = new Set<VerifierCommandSource>([
  "lane",
  "plan",
  "requirements",
  "research"
]);
const VERIFICATION_SCRIPTS = new Set(["test", "typecheck", "lint"]);
const INSPECTION_COMMANDS = new Set(["cat", "find", "jq", "ls", "sed"]);

export async function evaluateVerifierCommandPolicy(
  input: CommandPolicyInput
): Promise<CommandPolicyDecision> {
  if (TRUSTED_SOURCES.has(input.source)) {
    return accepted(input.command, `${input.source} verifier command accepted as written`);
  }

  if (!AGENT_GENERATED_SOURCES.has(input.source)) {
    return rejected(`Unsupported verifier command source: ${input.source}`);
  }

  const words = splitShellWords(input.command);
  if (!words || words.length === 0) {
    return rejected("Unsupported shell syntax in Agent-generated verifier command.");
  }

  const portable = portableFixedStringCheck(words);
  if (portable) {
    const unsafeReason = unsafePathReason(portable.check.filePath);
    if (unsafeReason) {
      return rejected(unsafeReason);
    }
    return {
      action: "normalized",
      command: fileTextCheckCommand(portable.check),
      reason: portable.reason,
      blocking: false
    };
  }

  if (isInspectionOnlyCommand(words)) {
    return rejected(
      "Inspection-only commands belong in research/implementation logs or manual verification evidence, not automated pass/fail verification."
    );
  }

  const packageDecision = await packageScriptDecision(input.cwd, input.command, words);
  if (packageDecision) {
    return packageDecision;
  }

  const cargoDecision = await cargoTestDecision(input.cwd, input.command, words);
  if (cargoDecision) {
    return cargoDecision;
  }

  const goDecision = await goTestDecision(input.cwd, input.command, words);
  if (goDecision) {
    return goDecision;
  }

  return rejected(
    "Unsupported Agent-generated verifier command. Use repo-native test/typecheck/lint commands or a supported fixed-string file check."
  );
}

function accepted(command: string, reason: string): CommandPolicyDecision {
  return {
    action: "accepted",
    command,
    reason,
    blocking: false
  };
}

function rejected(reason: string): CommandPolicyDecision {
  return {
    action: "rejected",
    command: null,
    reason,
    blocking: true
  };
}

type PortableFixedStringCheck = {
  check: FileTextCheckCommandInput;
  reason: string;
};

function portableFixedStringCheck(words: string[]): PortableFixedStringCheck | null {
  return (
    parseRipgrepFixedStringCheck(words) ??
    parseGrepFixedStringCheck(words) ??
    parseGitGrepFixedStringCheck(words)
  );
}

function parseRipgrepFixedStringCheck(words: string[]): PortableFixedStringCheck | null {
  const negated = words[0] === "!";
  const commandWords = negated ? words.slice(1) : words;
  if (commandWords[0] !== "rg") {
    return null;
  }

  const separatorIndex = commandWords.indexOf("--");
  if (separatorIndex < 0 || commandWords.length !== separatorIndex + 3) {
    return null;
  }

  if (!isQuietFixedStringOptions(commandWords.slice(1, separatorIndex))) {
    return null;
  }

  return {
    check: {
      text: commandWords[separatorIndex + 1],
      filePath: commandWords[separatorIndex + 2],
      shouldContain: !negated
    },
    reason: "portable fixed-string file check substituted for rg"
  };
}

function parseGrepFixedStringCheck(words: string[]): PortableFixedStringCheck | null {
  const negated = words[0] === "!";
  const commandWords = negated ? words.slice(1) : words;
  if (commandWords[0] !== "grep") {
    return null;
  }

  const separatorIndex = commandWords.indexOf("--");
  if (separatorIndex < 0 || commandWords.length !== separatorIndex + 3) {
    return null;
  }

  if (!isQuietFixedStringOptions(commandWords.slice(1, separatorIndex))) {
    return null;
  }

  return {
    check: {
      text: commandWords[separatorIndex + 1],
      filePath: commandWords[separatorIndex + 2],
      shouldContain: !negated
    },
    reason: "portable fixed-string file check substituted for grep"
  };
}

function parseGitGrepFixedStringCheck(words: string[]): PortableFixedStringCheck | null {
  const negated = words[0] === "!";
  const commandWords = negated ? words.slice(1) : words;
  if (commandWords[0] !== "git" || commandWords[1] !== "grep") {
    return null;
  }

  const firstSeparatorIndex = commandWords.indexOf("--");
  if (firstSeparatorIndex < 0 || commandWords.length !== firstSeparatorIndex + 4) {
    return null;
  }
  if (commandWords[firstSeparatorIndex + 2] !== "--") {
    return null;
  }

  if (!isQuietFixedStringOptions(commandWords.slice(2, firstSeparatorIndex))) {
    return null;
  }

  return {
    check: {
      text: commandWords[firstSeparatorIndex + 1],
      filePath: commandWords[firstSeparatorIndex + 3],
      shouldContain: !negated
    },
    reason: "portable fixed-string file check substituted for git grep"
  };
}

function isQuietFixedStringOptions(options: string[]): boolean {
  let quiet = false;
  let fixed = false;

  for (const option of options) {
    if (option === "-q" || option === "--quiet") {
      quiet = true;
      continue;
    }
    if (option === "-F" || option === "--fixed-strings") {
      fixed = true;
      continue;
    }
    if (/^-[A-Za-z]+$/.test(option)) {
      quiet ||= option.includes("q");
      fixed ||= option.includes("F");
      continue;
    }
    return false;
  }

  return quiet && fixed;
}

function isInspectionOnlyCommand(words: string[]): boolean {
  if (INSPECTION_COMMANDS.has(words[0])) {
    return true;
  }
  if (words[0] === "git" && words[1] === "status") {
    return true;
  }
  if (words[0] === "git" && words[1] === "diff" && words.includes("--name-only")) {
    return true;
  }
  return false;
}

async function packageScriptDecision(
  cwd: string,
  command: string,
  words: string[]
): Promise<CommandPolicyDecision | null> {
  const manager = words[0];
  if (!["npm", "pnpm", "yarn"].includes(manager)) {
    return null;
  }

  const script = packageScriptFromWords(words);
  if (!script) {
    return rejected("Package-manager command is not an allowed verification script.");
  }

  if (!VERIFICATION_SCRIPTS.has(script.name)) {
    return rejected(`Package script is not allowed for verifier automation: ${script.name}`);
  }

  if (!(await packageJsonHasScript(cwd, script.name))) {
    return rejected(`package.json does not define a ${script.name} script.`);
  }

  return accepted(command, `package.json ${script.name} script is allowed for verifier automation`);
}

type PackageScriptCommand = {
  name: string;
};

function packageScriptFromWords(words: string[]): PackageScriptCommand | null {
  const [manager, first, second, ...rest] = words;
  if (manager === "npm") {
    if (first === "test") {
      return focusArgsAllowed([second, ...rest].filter((value): value is string => Boolean(value)))
        ? { name: "test" }
        : null;
    }
    if (first === "run" && second && VERIFICATION_SCRIPTS.has(second)) {
      if (second === "test") {
        return focusArgsAllowed(rest) ? { name: second } : null;
      }
      return rest.length === 0 ? { name: second } : null;
    }
    return null;
  }

  if (manager === "pnpm") {
    if (first === "test") {
      return focusArgsAllowed([second, ...rest].filter((value): value is string => Boolean(value)))
        ? { name: "test" }
        : null;
    }
    if (first === "run" && second && VERIFICATION_SCRIPTS.has(second)) {
      if (second === "test") {
        return focusArgsAllowed(rest) ? { name: second } : null;
      }
      return rest.length === 0 ? { name: second } : null;
    }
    if (first && VERIFICATION_SCRIPTS.has(first)) {
      const args = [second, ...rest].filter((value): value is string => Boolean(value));
      if (first === "test") {
        return focusArgsAllowed(args) ? { name: first } : null;
      }
      return args.length === 0 ? { name: first } : null;
    }
    return null;
  }

  if (manager === "yarn") {
    if (first && VERIFICATION_SCRIPTS.has(first)) {
      const args = [second, ...rest].filter((value): value is string => Boolean(value));
      if (first === "test") {
        return focusArgsAllowed(args) ? { name: first } : null;
      }
      return args.length === 0 ? { name: first } : null;
    }
    return null;
  }

  return null;
}

function focusArgsAllowed(args: string[]): boolean {
  if (args.length === 0) {
    return true;
  }
  const focusArgs = args[0] === "--" ? args.slice(1) : args;
  return (
    focusArgs.length > 0 && focusArgs.every((arg) => !arg.startsWith("-") && !unsafePathReason(arg))
  );
}

async function cargoTestDecision(
  cwd: string,
  command: string,
  words: string[]
): Promise<CommandPolicyDecision | null> {
  if (words[0] !== "cargo") {
    return null;
  }
  if (
    words.length === 2 &&
    words[1] === "test" &&
    (await fileExists(path.join(cwd, "Cargo.toml")))
  ) {
    return accepted(command, "Cargo.toml exists and cargo test is allowed");
  }
  return rejected("Cargo verifier automation only allows cargo test when Cargo.toml exists.");
}

async function goTestDecision(
  cwd: string,
  command: string,
  words: string[]
): Promise<CommandPolicyDecision | null> {
  if (words[0] !== "go") {
    return null;
  }
  if (
    words.length === 3 &&
    words[1] === "test" &&
    words[2] === "./..." &&
    (await fileExists(path.join(cwd, "go.mod")))
  ) {
    return accepted(command, "go.mod exists and go test ./... is allowed");
  }
  return rejected("Go verifier automation only allows go test ./... when go.mod exists.");
}

async function packageJsonHasScript(cwd: string, scriptName: string): Promise<boolean> {
  const packageJson = await readJsonFile(path.join(cwd, "package.json"));
  if (!packageJson || typeof packageJson !== "object" || Array.isArray(packageJson)) {
    return false;
  }

  const scripts = (packageJson as { scripts?: unknown }).scripts;
  return (
    !!scripts &&
    typeof scripts === "object" &&
    !Array.isArray(scripts) &&
    typeof (scripts as Record<string, unknown>)[scriptName] === "string" &&
    ((scripts as Record<string, unknown>)[scriptName] as string).trim().length > 0
  );
}

async function readJsonFile(filePath: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(filePath, "utf8")) as unknown;
  } catch {
    return null;
  }
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

function unsafePathReason(filePath: string): string | null {
  if (filePath.length === 0) {
    return "Empty paths are not eligible for verifier command normalization.";
  }
  if (
    path.isAbsolute(filePath) ||
    path.posix.isAbsolute(filePath) ||
    path.win32.isAbsolute(filePath)
  ) {
    return "Absolute paths are not eligible for verifier command normalization.";
  }

  const slashPath = filePath.replace(/\\/g, "/");
  if (slashPath.includes("..")) {
    return "Paths containing '..' are not eligible for verifier command normalization.";
  }

  const normalizedPath = path.posix.normalize(slashPath).replace(/^\.\//, "");
  if (normalizedPath === ".agent-loop" || normalizedPath.startsWith(".agent-loop/")) {
    return "Paths under .agent-loop/ are not eligible for verifier command normalization.";
  }

  return null;
}

function splitShellWords(command: string): string[] | null {
  const words: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  let escaped = false;
  let hasCurrent = false;

  for (const character of command) {
    if (escaped) {
      current += character;
      hasCurrent = true;
      escaped = false;
      continue;
    }

    if (character === "\\" && quote !== "'") {
      escaped = true;
      hasCurrent = true;
      continue;
    }

    if (quote) {
      if (character === quote) {
        quote = null;
      } else {
        current += character;
        hasCurrent = true;
      }
      continue;
    }

    if (character === "'" || character === '"') {
      quote = character;
      hasCurrent = true;
      continue;
    }

    if (/\s/.test(character)) {
      if (hasCurrent) {
        words.push(current);
        current = "";
        hasCurrent = false;
      }
      continue;
    }

    if ("|&;()<>`".includes(character)) {
      return null;
    }

    current += character;
    hasCurrent = true;
  }

  if (escaped || quote) {
    return null;
  }
  if (hasCurrent) {
    words.push(current);
  }
  return words;
}
