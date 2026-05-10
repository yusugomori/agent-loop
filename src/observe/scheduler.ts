import type { Disposable } from "./types.js";

export type DebouncedSchedulerOptions = {
  debounceMs?: number;
  intervalMs?: number;
  runImmediately?: boolean;
  onError?: (error: unknown) => void;
};

export class DebouncedScheduler implements Disposable {
  private readonly debounceMs: number;
  private readonly intervalMs: number | null;
  private readonly runImmediately: boolean;
  private readonly onError: ((error: unknown) => void) | null;
  private timeout: NodeJS.Timeout | null = null;
  private interval: NodeJS.Timeout | null = null;
  private disposed = false;
  private running = false;
  private rerunRequested = false;
  private started = false;

  constructor(
    private readonly task: () => void | Promise<void>,
    options: DebouncedSchedulerOptions = {}
  ) {
    this.debounceMs = Math.max(0, Math.floor(options.debounceMs ?? 50));
    this.intervalMs =
      options.intervalMs === undefined || options.intervalMs <= 0
        ? null
        : Math.floor(options.intervalMs);
    this.runImmediately = options.runImmediately ?? true;
    this.onError = options.onError ?? null;
  }

  start(): void {
    if (this.started || this.disposed) {
      return;
    }
    this.started = true;

    if (this.intervalMs !== null) {
      this.interval = setInterval(() => this.request(), this.intervalMs);
      unrefTimer(this.interval);
    }

    if (this.runImmediately) {
      this.requestNow();
    }
  }

  request(): void {
    this.schedule(this.debounceMs);
  }

  requestNow(): void {
    this.schedule(0);
  }

  dispose(): void {
    this.disposed = true;
    if (this.timeout) {
      clearTimeout(this.timeout);
      this.timeout = null;
    }
    if (this.interval) {
      clearInterval(this.interval);
      this.interval = null;
    }
  }

  private schedule(delayMs: number): void {
    if (this.disposed) {
      return;
    }

    if (this.running) {
      this.rerunRequested = true;
      return;
    }

    if (this.timeout) {
      clearTimeout(this.timeout);
    }

    this.timeout = setTimeout(() => {
      this.timeout = null;
      void this.run();
    }, delayMs);
    unrefTimer(this.timeout);
  }

  private async run(): Promise<void> {
    if (this.disposed || this.running) {
      return;
    }

    this.running = true;
    try {
      do {
        this.rerunRequested = false;
        try {
          await this.task();
        } catch (error) {
          this.onError?.(error);
        }
      } while (this.rerunRequested && !this.disposed);
    } finally {
      this.running = false;
    }
  }
}

function unrefTimer(timer: NodeJS.Timeout): void {
  timer.unref();
}
