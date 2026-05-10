export type TerminalColorMode = boolean | "auto";

export type TerminalStyleOptions = {
  color?: TerminalColorMode;
  isTty?: boolean;
  env?: NodeJS.ProcessEnv;
};

export type TerminalStyle = {
  enabled: boolean;
  ok: (value: string) => string;
  warn: (value: string) => string;
  error: (value: string) => string;
  running: (value: string) => string;
  muted: (value: string) => string;
};

const ANSI_RESET = "\x1b[0m";
const ANSI_DIM = "\x1b[2m";
const ANSI_GREEN = "\x1b[32m";
const ANSI_YELLOW = "\x1b[33m";
const ANSI_RED = "\x1b[31m";
const ANSI_CYAN = "\x1b[36m";

export function createTerminalStyle(options: TerminalStyleOptions = {}): TerminalStyle {
  const enabled = shouldUseColor(options);
  return {
    enabled,
    ok: colorize(enabled, ANSI_GREEN),
    warn: colorize(enabled, ANSI_YELLOW),
    error: colorize(enabled, ANSI_RED),
    running: colorize(enabled, ANSI_CYAN),
    muted: colorize(enabled, ANSI_DIM)
  };
}

function shouldUseColor(options: TerminalStyleOptions): boolean {
  if (hasNoColor(options.env)) {
    return false;
  }
  if (options.color === true) {
    return true;
  }
  if (options.color === false) {
    return false;
  }
  return options.isTty === true;
}

function hasNoColor(env: NodeJS.ProcessEnv | undefined): boolean {
  return env !== undefined && Object.hasOwn(env, "NO_COLOR");
}

function colorize(enabled: boolean, code: string): (value: string) => string {
  return enabled ? (value) => `${code}${value}${ANSI_RESET}` : (value) => value;
}
