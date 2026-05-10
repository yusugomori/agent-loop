import { spawn } from "node:child_process";

export type ExecCommandOptions = {
  command: string;
  cwd: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  maxOutputBytes?: number;
};

export type ExecCommandResult = {
  command: string;
  cwd: string;
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  durationMs: number;
};

const DEFAULT_TIMEOUT_MS = 120_000;
const DEFAULT_MAX_OUTPUT_BYTES = 1_000_000;

export function runCommand(options: ExecCommandOptions): Promise<ExecCommandResult> {
  const startedAt = Date.now();
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxOutputBytes = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;

  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;

    const child = spawn(options.command, {
      cwd: options.cwd,
      env: {
        ...process.env,
        ...options.env
      },
      shell: true,
      stdio: ["ignore", "pipe", "pipe"]
    });

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
    }, timeoutMs);

    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");

    child.stdout?.on("data", (chunk: string) => {
      stdout = appendCapped(stdout, chunk, maxOutputBytes);
    });
    child.stderr?.on("data", (chunk: string) => {
      stderr = appendCapped(stderr, chunk, maxOutputBytes);
    });

    child.on("error", (error) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      resolve({
        command: options.command,
        cwd: options.cwd,
        exitCode: 127,
        signal: null,
        stdout,
        stderr: appendCapped(stderr, `${error.message}\n`, maxOutputBytes),
        timedOut,
        durationMs: Date.now() - startedAt
      });
    });

    child.on("close", (exitCode, signal) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      resolve({
        command: options.command,
        cwd: options.cwd,
        exitCode: timedOut && exitCode === null ? 124 : exitCode,
        signal,
        stdout,
        stderr,
        timedOut,
        durationMs: Date.now() - startedAt
      });
    });
  });
}

export function shellQuote(value: string): string {
  if (/^[A-Za-z0-9_./:@%+=,-]+$/.test(value)) {
    return value;
  }

  return `'${value.replace(/'/g, "'\\''")}'`;
}

function appendCapped(current: string, next: string, maxOutputBytes: number): string {
  const combined = `${current}${next}`;
  if (Buffer.byteLength(combined, "utf8") <= maxOutputBytes) {
    return combined;
  }

  return combined.slice(-maxOutputBytes);
}
