import type { ArtifactStore } from "../artifacts/ArtifactStore.js";
import type { AgentLoopEvent, AgentLoopEventAttribute } from "./events.js";
import {
  formatHumanProgressEvent,
  HumanProgressFormatter,
  type HumanProgressFormatterOptions,
  type HumanProgressSeverity,
  humanProgressSeverity,
  isLiveProgressEvent,
  phaseLabel
} from "./humanFormatter.js";
import type { AgentLoopEventSink } from "./logger.js";
import {
  createTerminalStyle,
  type TerminalColorMode,
  type TerminalStyle
} from "./terminalStyle.js";

export class JsonlFileEventSink implements AgentLoopEventSink {
  constructor(private readonly store: ArtifactStore) {}

  async emit(event: AgentLoopEvent): Promise<void> {
    await this.store.appendEvent(event);
  }
}

export class ConsoleEventSink implements AgentLoopEventSink {
  private readonly formatter: HumanProgressFormatter;
  private readonly write: (chunk: string) => void;
  private readonly style: TerminalStyle;
  private readonly liveEnabled: boolean;
  private readonly spinnerIntervalMs: number;
  private readonly terminalColumns: number | undefined;
  private liveText: string | null = null;
  private phaseLiveText: string | null = null;
  private latestActivityText: string | null = null;
  private livePhaseLabel: string | null = null;
  private readonly activeTasks = new Map<string, ActiveLiveTask>();
  private liveRendered = false;
  private spinnerIndex = 0;
  private spinnerTimer: NodeJS.Timeout | null = null;

  constructor(options: ConsoleEventSinkOptions | ((line: string) => void) = {}) {
    const normalized = typeof options === "function" ? { write: options } : options;
    const isCustomWriter = normalized.write !== undefined;
    const isTty = normalized.isTty ?? (isCustomWriter ? false : process.stderr.isTTY === true);
    this.write = normalized.write ?? ((line) => process.stderr.write(line));
    this.formatter = new HumanProgressFormatter({ detail: normalized.detail ?? false });
    this.style = createTerminalStyle({
      color: normalized.color ?? "auto",
      isTty,
      env: normalized.env ?? process.env
    });
    this.liveEnabled = shouldEnableLive(normalized.live ?? "auto", isTty);
    this.spinnerIntervalMs = normalized.spinnerIntervalMs ?? 160;
    this.terminalColumns = normalized.terminalColumns ?? process.stderr.columns;
  }

  emit(event: AgentLoopEvent): void {
    const lines = this.formatter.format(event);
    if (lines.length === 0) {
      return;
    }

    this.updateActiveTasks(event, lines);

    if (this.liveEnabled && isLiveProgressEvent(event)) {
      this.updateLiveText(event, lines);
      this.startSpinner();
      this.renderLiveLine();
      return;
    }

    const stopLive = shouldStopLiveProgress(event);
    this.clearLiveLine();
    if (stopLive) {
      this.stopSpinner();
      this.resetLiveState();
    }

    const styledLines = styleLines(lines, humanProgressSeverity(event), this.style);
    for (const line of styledLines) {
      this.write(`${line}\n`);
    }

    if (this.liveEnabled && this.currentLiveText() && !stopLive && shouldRestoreLiveAfter(event)) {
      this.renderLiveLine();
    }
  }

  async flush(): Promise<void> {
    this.clearLiveLine();
    this.stopSpinner();
    this.resetLiveState();
  }

  private renderLiveLine(): void {
    const liveText = this.currentLiveText();
    if (!liveText) {
      return;
    }
    const frame = SPINNER_FRAMES[this.spinnerIndex % SPINNER_FRAMES.length] ?? "|";
    const line = this.style.running(fitLiveLine(`${frame} ${liveText}`, this.terminalColumns));
    this.write(`${CLEAR_LINE}${line}`);
    this.liveRendered = true;
  }

  private clearLiveLine(): void {
    if (!this.liveRendered) {
      return;
    }
    this.write(CLEAR_LINE);
    this.liveRendered = false;
  }

  private startSpinner(): void {
    if (this.spinnerTimer || !this.liveEnabled) {
      return;
    }
    this.spinnerTimer = setInterval(() => {
      if (!this.currentLiveText()) {
        return;
      }
      this.spinnerIndex += 1;
      this.renderLiveLine();
    }, this.spinnerIntervalMs);
    this.spinnerTimer.unref();
  }

  private stopSpinner(): void {
    if (!this.spinnerTimer) {
      return;
    }
    clearInterval(this.spinnerTimer);
    this.spinnerTimer = null;
  }

  private updateLiveText(event: AgentLoopEvent, lines: string[]): void {
    const text = liveTextForLines(lines);
    this.liveText = text;
    this.latestActivityText = text;
    if (event.phase) {
      this.livePhaseLabel = phaseLabel(event.phase);
    }
    if (event.type === "phase.started" || event.type === "phase.heartbeat") {
      this.phaseLiveText = text;
    }
  }

  private updateActiveTasks(event: AgentLoopEvent, lines: string[]): void {
    const task = liveTaskForEvent(event);
    if (!task) {
      return;
    }

    this.latestActivityText = liveTextForLines(lines);
    if (event.phase) {
      this.livePhaseLabel = phaseLabel(event.phase);
    }

    if (task.active) {
      this.activeTasks.set(task.key, {
        label: task.label,
        kind: task.kind
      });
    } else {
      this.activeTasks.delete(task.key);
    }
  }

  private currentLiveText(): string | null {
    if (this.activeTasks.size === 0) {
      return this.phaseLiveText ?? this.liveText;
    }

    const phase = this.livePhaseLabel ?? "Work";
    const active = activeTaskSummary([...this.activeTasks.values()]);
    const latest = this.latestActivityText ?? this.liveText ?? this.phaseLiveText;
    return `${phase} running - ${active}${latest ? ` - latest: ${latest}` : ""}`;
  }

  private resetLiveState(): void {
    this.liveText = null;
    this.phaseLiveText = null;
    this.latestActivityText = null;
    this.livePhaseLabel = null;
    this.activeTasks.clear();
  }
}

export type ConsoleEventSinkOptions = HumanProgressFormatterOptions & {
  write?: (chunk: string) => void;
  color?: TerminalColorMode;
  isTty?: boolean;
  env?: NodeJS.ProcessEnv;
  live?: boolean | "auto";
  spinnerIntervalMs?: number;
  terminalColumns?: number;
};

export class JsonConsoleEventSink implements AgentLoopEventSink {
  constructor(
    private readonly write: (line: string) => void = (line) => process.stderr.write(line)
  ) {}

  emit(event: AgentLoopEvent): void {
    this.write(`${JSON.stringify(event)}\n`);
  }
}

export function formatPrettyEvent(event: AgentLoopEvent): string {
  return formatHumanProgressEvent(event).join("\n");
}

export function formatStructuredEvent(event: AgentLoopEvent): string {
  const fields = [
    `run_id=${event.run_id}`,
    event.phase ? `phase=${event.phase}` : null,
    event.agent ? `agent=${event.agent}` : null,
    event.attempt !== undefined ? `attempt=${event.attempt}` : null,
    event.plan_attempt !== undefined ? `plan_attempt=${event.plan_attempt}` : null,
    event.thread_id ? `thread=${event.thread_id}` : null,
    event.turn_id ? `turn=${event.turn_id}` : null,
    event.duration_ms !== undefined ? `duration_ms=${event.duration_ms}` : null,
    ...formatAttributes(event.attributes)
  ].filter((value): value is string => value !== null);

  const details = fields.length > 0 ? ` ${fields.join(" ")}` : "";
  return `${event.timestamp} ${event.level.toUpperCase().padEnd(5)} ${event.type}${details} ${event.message}`;
}

function formatAttributes(
  attributes: Record<string, AgentLoopEventAttribute> | undefined
): string[] {
  if (!attributes) {
    return [];
  }
  return Object.entries(attributes).map(([key, value]) => `${key}=${formatAttributeValue(value)}`);
}

function formatAttributeValue(value: AgentLoopEventAttribute): string {
  if (typeof value === "string") {
    return JSON.stringify(value);
  }
  return String(value);
}

const CLEAR_LINE = "\r\x1b[2K";
const SPINNER_FRAMES = ["|", "/", "-", "\\"];

type ActiveLiveTask = {
  label: string;
  kind: "subagent" | "lane";
};

type LiveTaskUpdate = ActiveLiveTask & {
  key: string;
  active: boolean;
};

function shouldEnableLive(live: boolean | "auto", isTty: boolean): boolean {
  if (live === true) {
    return true;
  }
  if (live === false) {
    return false;
  }
  return isTty;
}

function styleLines(
  lines: string[],
  severity: HumanProgressSeverity,
  style: TerminalStyle
): string[] {
  if (!style.enabled || lines.length === 0) {
    return lines;
  }

  const [first, ...rest] = lines;
  return [styleBySeverity(first ?? "", severity, style), ...rest.map((line) => style.muted(line))];
}

function styleBySeverity(
  value: string,
  severity: HumanProgressSeverity,
  style: TerminalStyle
): string {
  switch (severity) {
    case "ok":
      return style.ok(value);
    case "warn":
      return style.warn(value);
    case "error":
      return style.error(value);
    case "running":
      return style.running(value);
    case "neutral":
      return value;
  }
}

function liveTextForLines(lines: string[]): string {
  return truncateLiveText(
    lines
      .map((line) => line.trim())
      .filter(Boolean)
      .join(" ")
  );
}

function truncateLiveText(value: string): string {
  return value.length > 160 ? `${value.slice(0, 157)}...` : value;
}

function fitLiveLine(value: string, terminalColumns: number | undefined): string {
  if (terminalColumns === undefined || terminalColumns <= 0) {
    return value;
  }
  const maxLength = Math.max(1, terminalColumns - 1);
  if (value.length <= maxLength) {
    return value;
  }
  if (maxLength <= 1) {
    return value.slice(0, maxLength);
  }
  return `${value.slice(0, maxLength - 1)}...`.slice(0, maxLength);
}

function liveTaskForEvent(event: AgentLoopEvent): LiveTaskUpdate | null {
  const laneId = attributeText(event, "lane_id");
  if (laneId) {
    if (event.type === "lane.started") {
      return {
        key: `lane:${laneId}`,
        label: laneId,
        kind: "lane",
        active: true
      };
    }
    if (
      event.type === "lane.completed" ||
      event.type === "lane.failed" ||
      event.type === "lane.skipped"
    ) {
      return {
        key: `lane:${laneId}`,
        label: laneId,
        kind: "lane",
        active: false
      };
    }
  }

  if (
    event.type !== "subagent.started" &&
    event.type !== "subagent.completed" &&
    event.type !== "subagent.failed"
  ) {
    return null;
  }

  const role = attributeText(event, "subagent_role") ?? attributeText(event, "role") ?? "subagent";
  const itemId = attributeText(event, "item_id");
  const key = `subagent:${itemId ?? event.turn_id ?? event.thread_id ?? role}`;
  return {
    key,
    label: role,
    kind: "subagent",
    active: event.type === "subagent.started"
  };
}

function activeTaskSummary(tasks: ActiveLiveTask[]): string {
  const count = tasks.length;
  const labels = [...new Set(tasks.map((task) => task.label))].slice(0, 3);
  const suffix =
    labels.length > 0 ? `: ${labels.join(", ")}${count > labels.length ? ", ..." : ""}` : "";
  return `${count} active${suffix}`;
}

function attributeText(event: AgentLoopEvent, key: string): string | undefined {
  const value = event.attributes?.[key];
  if (typeof value === "string" && value.length > 0) {
    return value;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return undefined;
}

function shouldStopLiveProgress(event: AgentLoopEvent): boolean {
  return (
    event.type === "run.completed" ||
    event.type === "run.failed" ||
    event.type === "phase.completed" ||
    event.type === "phase.failed" ||
    event.type === "verifier.command.completed"
  );
}

function shouldRestoreLiveAfter(event: AgentLoopEvent): boolean {
  return event.type !== "verifier.command.completed";
}
