import type { AgentLoopConfig } from "../config.js";
import type { AgentLoopEvent } from "./events.js";
import type { AgentLoopEventSink } from "./logger.js";
import { otelAttributes } from "./otel.js";

type ConsoleSpan = {
  spanId: string;
  parentSpanId?: string;
  name: string;
  startTime: string;
  attributes: Record<string, string | number | boolean>;
  events: ConsoleSpanEvent[];
};

type ConsoleSpanEvent = {
  timestamp: string;
  name: string;
  message: string;
  attributes: Record<string, string | number | boolean>;
};

export type OtelConsoleWrite = (line: string) => void;

export function createOtelConsoleEventSink(
  config: AgentLoopConfig,
  write: OtelConsoleWrite = (line) => process.stderr.write(line)
): AgentLoopEventSink | null {
  if (!config.otel.console) {
    return null;
  }

  return new OtelConsoleEventSink(write);
}

class OtelConsoleEventSink implements AgentLoopEventSink {
  private nextSpanId = 0;
  private runSpanId: string | null = null;
  private readonly spans = new Map<string, ConsoleSpan>();
  private readonly phaseSpans = new Map<string, string>();
  private readonly turnSpans = new Map<string, string>();
  private readonly verifierSpans = new Map<string, string>();

  constructor(private readonly write: OtelConsoleWrite) {}

  emit(event: AgentLoopEvent): void {
    if (event.type === "run.started") {
      this.runSpanId = this.startSpan("agent_loop.run", event);
      return;
    }

    if (event.type === "phase.started") {
      const spanId = this.startSpan("agent_loop.phase", event, this.runSpanId ?? undefined);
      this.phaseSpans.set(phaseKey(event), spanId);
      return;
    }

    if (event.type === "agent.turn.started" && event.turn_id) {
      const spanId = this.startSpan("agent_loop.codex_turn", event, this.activeParentSpanId(event));
      this.turnSpans.set(event.turn_id, spanId);
      return;
    }

    if (event.type === "verifier.command.started") {
      const spanId = this.startSpan(
        "agent_loop.verifier_command",
        event,
        this.activeParentSpanId(event)
      );
      this.verifierSpans.set(verifierKey(event), spanId);
      return;
    }

    if (event.type === "agent.turn.completed" || event.type === "agent.turn.failed") {
      this.endSpan(this.turnSpans.get(event.turn_id ?? ""), event);
      if (event.turn_id) {
        this.turnSpans.delete(event.turn_id);
      }
      return;
    }

    if (event.type === "verifier.command.completed") {
      const key = verifierKey(event);
      this.endSpan(this.verifierSpans.get(key), event);
      this.verifierSpans.delete(key);
      return;
    }

    if (event.type === "phase.completed" || event.type === "phase.failed") {
      const key = phaseKey(event);
      this.endSpan(this.phaseSpans.get(key), event);
      this.phaseSpans.delete(key);
      return;
    }

    if (event.type === "run.completed" || event.type === "run.failed") {
      this.endSpan(this.runSpanId ?? undefined, event);
      this.runSpanId = null;
      return;
    }

    this.addEvent(this.activeSpanId(event), event);
  }

  private startSpan(name: string, event: AgentLoopEvent, parentSpanId?: string): string {
    this.nextSpanId += 1;
    const spanId = `span-${this.nextSpanId}`;
    const span: ConsoleSpan = {
      spanId,
      parentSpanId,
      name,
      startTime: event.timestamp,
      attributes: otelAttributes(event),
      events: []
    };
    this.spans.set(spanId, span);
    this.writeJson({
      type: "otel.console.span.started",
      timestamp: event.timestamp,
      name,
      span_id: spanId,
      parent_span_id: parentSpanId ?? null,
      attributes: span.attributes
    });
    return spanId;
  }

  private endSpan(spanId: string | undefined, event: AgentLoopEvent): void {
    if (!spanId) {
      return;
    }
    const span = this.spans.get(spanId);
    if (!span) {
      return;
    }

    this.addEvent(spanId, event);
    this.spans.delete(spanId);
    this.writeJson({
      type: "otel.console.span.ended",
      timestamp: event.timestamp,
      name: span.name,
      span_id: span.spanId,
      parent_span_id: span.parentSpanId ?? null,
      start_time: span.startTime,
      end_time: event.timestamp,
      duration_ms: durationMs(span.startTime, event.timestamp),
      status: statusFor(event),
      attributes: {
        ...span.attributes,
        ...otelAttributes(event)
      },
      events: span.events
    });
  }

  private addEvent(spanId: string | undefined | null, event: AgentLoopEvent): void {
    if (!spanId) {
      return;
    }
    const span = this.spans.get(spanId);
    if (!span) {
      return;
    }
    span.events.push({
      timestamp: event.timestamp,
      name: event.type,
      message: event.message,
      attributes: otelAttributes(event)
    });
  }

  private activeSpanId(event: AgentLoopEvent): string | null {
    if (event.turn_id && this.turnSpans.has(event.turn_id)) {
      return this.turnSpans.get(event.turn_id) ?? null;
    }
    return this.phaseSpans.get(phaseKey(event)) ?? this.runSpanId;
  }

  private activeParentSpanId(event: AgentLoopEvent): string | undefined {
    return this.phaseSpans.get(phaseKey(event)) ?? this.runSpanId ?? undefined;
  }

  private writeJson(value: unknown): void {
    this.write(`${JSON.stringify(value)}\n`);
  }
}

function phaseKey(event: AgentLoopEvent): string {
  return `${event.phase ?? "run"}:${event.attempt ?? 0}:${event.plan_attempt ?? 0}`;
}

function verifierKey(event: AgentLoopEvent): string {
  return `${event.attributes?.lane_id ?? "final"}:${event.attempt ?? 0}:${event.attributes?.command ?? ""}`;
}

function durationMs(startTime: string, endTime: string): number | null {
  const start = Date.parse(startTime);
  const end = Date.parse(endTime);
  if (!Number.isFinite(start) || !Number.isFinite(end)) {
    return null;
  }
  return Math.max(0, end - start);
}

function statusFor(event: AgentLoopEvent): "ok" | "error" {
  if (event.type.endsWith(".failed")) {
    return "error";
  }
  if (event.attributes?.exit_code !== undefined && event.attributes.exit_code !== 0) {
    return "error";
  }
  return "ok";
}
