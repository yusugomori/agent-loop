import type { AgentLoopConfig } from "../config.js";
import type { AgentLoopEvent } from "./events.js";
import type { AgentLoopEventSink } from "./logger.js";

type SpanLike = {
  addEvent: (name: string, attributes?: Record<string, string | number | boolean>) => void;
  setAttribute: (key: string, value: string | number | boolean) => void;
  setStatus: (status: { code: number; message?: string }) => void;
  end: () => void;
};

type OtelRuntime = {
  sdk: { start: () => Promise<void> | void; shutdown: () => Promise<void> | void };
  tracer: {
    startSpan: (name: string, options?: unknown, context?: unknown) => SpanLike;
  };
  context: {
    active: () => unknown;
  };
  trace: {
    setSpan: (context: unknown, span: SpanLike) => unknown;
  };
  statusCodeError: number;
  statusCodeOk: number;
};

export async function createOtelEventSink(
  config: AgentLoopConfig
): Promise<AgentLoopEventSink | null> {
  if (!config.otel.enabled) {
    return null;
  }

  const runtime = await createOtelRuntime(config);
  await runtime.sdk.start();
  return new OtelEventSink(runtime);
}

class OtelEventSink implements AgentLoopEventSink {
  private runSpan: SpanLike | null = null;
  private runContext: unknown | null = null;
  private readonly phaseSpans = new Map<string, { span: SpanLike; context: unknown }>();
  private readonly turnSpans = new Map<string, SpanLike>();
  private readonly verifierSpans = new Map<string, SpanLike>();

  constructor(private readonly runtime: OtelRuntime) {}

  emit(event: AgentLoopEvent): void {
    if (event.type === "run.started") {
      this.startRunSpan(event);
      return;
    }
    if (event.type === "phase.started") {
      this.startPhaseSpan(event);
    } else if (event.type === "phase.completed" || event.type === "phase.failed") {
      this.endPhaseSpan(event);
    } else if (event.type === "agent.turn.started") {
      this.startTurnSpan(event);
    } else if (event.type === "agent.turn.completed" || event.type === "agent.turn.failed") {
      this.endTurnSpan(event);
    } else if (event.type === "verifier.command.started") {
      this.startVerifierSpan(event);
    } else if (event.type === "verifier.command.completed") {
      this.endVerifierSpan(event);
    }

    if (event.type === "run.completed" || event.type === "run.failed") {
      this.endRunSpan(event);
      return;
    }

    this.activeSpanFor(event)?.addEvent(event.type, otelAttributes(event));
  }

  async flush(): Promise<void> {
    await this.runtime.sdk.shutdown();
  }

  private startRunSpan(event: AgentLoopEvent): void {
    this.runSpan = this.runtime.tracer.startSpan("agent_loop.run", {
      attributes: otelAttributes(event)
    });
    this.runContext = this.runtime.trace.setSpan(this.runtime.context.active(), this.runSpan);
    this.runSpan.addEvent(event.type, otelAttributes(event));
  }

  private endRunSpan(event: AgentLoopEvent): void {
    if (!this.runSpan) {
      return;
    }
    if (event.type === "run.failed") {
      this.runSpan.setStatus({ code: this.runtime.statusCodeError, message: event.message });
    } else {
      this.runSpan.setStatus({ code: this.runtime.statusCodeOk });
    }
    this.runSpan.addEvent(event.type, otelAttributes(event));
    this.runSpan.end();
    this.runSpan = null;
    this.runContext = null;
  }

  private startPhaseSpan(event: AgentLoopEvent): void {
    const key = phaseKey(event);
    const span = this.runtime.tracer.startSpan(
      "agent_loop.phase",
      { attributes: otelAttributes(event) },
      this.runContext ?? undefined
    );
    const context = this.runtime.trace.setSpan(
      this.runContext ?? this.runtime.context.active(),
      span
    );
    this.phaseSpans.set(key, { span, context });
    span.addEvent(event.type, otelAttributes(event));
  }

  private endPhaseSpan(event: AgentLoopEvent): void {
    const entry = this.phaseSpans.get(phaseKey(event));
    if (!entry) {
      return;
    }
    if (event.type === "phase.failed") {
      entry.span.setStatus({ code: this.runtime.statusCodeError, message: event.message });
    } else {
      entry.span.setStatus({ code: this.runtime.statusCodeOk });
    }
    entry.span.addEvent(event.type, otelAttributes(event));
    entry.span.end();
    this.phaseSpans.delete(phaseKey(event));
  }

  private startTurnSpan(event: AgentLoopEvent): void {
    if (!event.turn_id) {
      return;
    }
    const parent = this.phaseSpans.get(phaseKey(event))?.context ?? this.runContext ?? undefined;
    const span = this.runtime.tracer.startSpan(
      "agent_loop.codex_turn",
      { attributes: otelAttributes(event) },
      parent
    );
    span.addEvent(event.type, otelAttributes(event));
    this.turnSpans.set(event.turn_id, span);
  }

  private endTurnSpan(event: AgentLoopEvent): void {
    if (!event.turn_id) {
      return;
    }
    const span = this.turnSpans.get(event.turn_id);
    if (!span) {
      return;
    }
    if (event.type === "agent.turn.failed") {
      span.setStatus({ code: this.runtime.statusCodeError, message: event.message });
    } else {
      span.setStatus({ code: this.runtime.statusCodeOk });
    }
    span.addEvent(event.type, otelAttributes(event));
    span.end();
    this.turnSpans.delete(event.turn_id);
  }

  private startVerifierSpan(event: AgentLoopEvent): void {
    const key = verifierKey(event);
    const parent = this.phaseSpans.get(phaseKey(event))?.context ?? this.runContext ?? undefined;
    const span = this.runtime.tracer.startSpan(
      "agent_loop.verifier_command",
      { attributes: otelAttributes(event) },
      parent
    );
    span.addEvent(event.type, otelAttributes(event));
    this.verifierSpans.set(key, span);
  }

  private endVerifierSpan(event: AgentLoopEvent): void {
    const key = verifierKey(event);
    const span = this.verifierSpans.get(key);
    if (!span) {
      return;
    }
    if (event.attributes?.exit_code !== 0) {
      span.setStatus({ code: this.runtime.statusCodeError, message: event.message });
    } else {
      span.setStatus({ code: this.runtime.statusCodeOk });
    }
    span.addEvent(event.type, otelAttributes(event));
    span.end();
    this.verifierSpans.delete(key);
  }

  private activeSpanFor(event: AgentLoopEvent): SpanLike | null {
    if (event.turn_id && this.turnSpans.has(event.turn_id)) {
      return this.turnSpans.get(event.turn_id) ?? null;
    }
    return this.phaseSpans.get(phaseKey(event))?.span ?? this.runSpan;
  }
}

async function createOtelRuntime(config: AgentLoopConfig): Promise<OtelRuntime> {
  const [{ context, trace, SpanStatusCode }, { NodeSDK }, traceExporterModule] = await Promise.all([
    import("@opentelemetry/api"),
    import("@opentelemetry/sdk-node"),
    config.otel.protocol === "grpc"
      ? import("@opentelemetry/exporter-trace-otlp-grpc")
      : import("@opentelemetry/exporter-trace-otlp-proto")
  ]);

  const Exporter =
    config.otel.protocol === "grpc"
      ? traceExporterModule.OTLPTraceExporter
      : traceExporterModule.OTLPTraceExporter;
  const exporterOptions = config.otel.endpoint
    ? { url: traceEndpoint(config.otel.endpoint, config.otel.protocol) }
    : undefined;
  const tracer = trace.getTracer("agent-loop");
  type StartSpan = typeof tracer.startSpan;
  const sdk = new NodeSDK({
    serviceName: config.otel.service_name,
    traceExporter: new Exporter(exporterOptions)
  });

  return {
    sdk,
    tracer: {
      startSpan: (name, options, parentContext) =>
        tracer.startSpan(
          name,
          options as Parameters<StartSpan>[1],
          parentContext as Parameters<StartSpan>[2]
        )
    },
    context: {
      active: () => context.active()
    },
    trace: {
      setSpan: (parentContext, span) =>
        trace.setSpan(
          parentContext as Parameters<typeof trace.setSpan>[0],
          span as Parameters<typeof trace.setSpan>[1]
        )
    },
    statusCodeError: SpanStatusCode.ERROR,
    statusCodeOk: SpanStatusCode.OK
  };
}

function traceEndpoint(endpoint: string, protocol: AgentLoopConfig["otel"]["protocol"]): string {
  if (protocol === "grpc") {
    return endpoint;
  }
  if (endpoint.endsWith("/v1/traces")) {
    return endpoint;
  }
  return `${endpoint.replace(/\/+$/, "")}/v1/traces`;
}

function phaseKey(event: AgentLoopEvent): string {
  return `${event.phase ?? "run"}:${event.attempt ?? 0}:${event.plan_attempt ?? 0}`;
}

function verifierKey(event: AgentLoopEvent): string {
  return `${event.attributes?.lane_id ?? "final"}:${event.attempt ?? 0}:${event.attributes?.command ?? ""}`;
}

export function otelAttributes(event: AgentLoopEvent): Record<string, string | number | boolean> {
  const base: Record<string, string | number | boolean | null | undefined> = {
    "agent_loop.run_id": event.run_id,
    "agent_loop.event_type": event.type,
    "agent_loop.phase": event.phase,
    "agent_loop.agent": event.agent,
    "agent_loop.attempt": event.attempt,
    "agent_loop.plan_attempt": event.plan_attempt,
    "agent_loop.thread_id": event.thread_id,
    "agent_loop.turn_id": event.turn_id,
    "agent_loop.duration_ms": event.duration_ms,
    "agent_loop.message": event.message,
    ...event.attributes
  };
  return Object.fromEntries(
    Object.entries(base).filter(
      (entry): entry is [string, string | number | boolean] =>
        entry[1] !== undefined && entry[1] !== null
    )
  );
}
