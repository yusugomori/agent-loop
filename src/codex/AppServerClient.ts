import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import {
  APP_SERVER_METHODS,
  buildInitializeParams,
  isJsonRpcNotification,
  isJsonRpcRequest,
  isJsonRpcResponse,
  isRecord,
  type JsonRpcError,
  type JsonRpcId,
  type JsonRpcMessage,
  type JsonRpcNotification,
  type JsonRpcRequest,
  type JsonRpcResponse
} from "./protocol.js";

export type AppServerEventSink = (event: unknown) => Promise<void> | void;
export type NotificationListener = (notification: JsonRpcNotification) => void;

export type CodexAppServerClient = {
  request<T = unknown>(method: string, params?: unknown): Promise<T>;
  notify(method: string, params?: unknown): Promise<void>;
  onNotification(listener: NotificationListener): () => void;
};

export type AppServerClientOptions = {
  command?: string;
  args?: string[];
  requestTimeoutMs?: number;
  eventSink?: AppServerEventSink;
  writeLine?: (line: string) => void;
};

type PendingRequest = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
  method: string;
};

const DEFAULT_REQUEST_TIMEOUT_MS = 120_000;

export class AppServerClient implements CodexAppServerClient {
  private readonly command: string;
  private readonly args: string[];
  private readonly requestTimeoutMs: number;
  private readonly eventSink?: AppServerEventSink;
  private readonly externalWriteLine?: (line: string) => void;
  private readonly pending = new Map<JsonRpcId, PendingRequest>();
  private readonly listeners = new Set<NotificationListener>();
  private readonly eventWrites: Promise<void>[] = [];
  private eventWriteChain: Promise<void> = Promise.resolve();
  private reportedEventSinkError = false;
  private nextId = 1;
  private process: ChildProcessWithoutNullStreams | null = null;
  private stdoutBuffer = "";

  constructor(options: AppServerClientOptions = {}) {
    this.command = options.command ?? "codex";
    this.args = options.args ?? ["app-server"];
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.eventSink = options.eventSink;
    this.externalWriteLine = options.writeLine;
  }

  start(): void {
    if (this.process !== null || this.externalWriteLine) {
      return;
    }

    const child = spawn(this.command, this.args, {
      stdio: ["pipe", "pipe", "pipe"]
    });
    this.process = child;

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");

    child.stdout.on("data", (chunk: string) => {
      void this.ingestServerChunk(chunk);
    });
    child.stderr.on("data", (chunk: string) => {
      this.queueEvent({
        type: "app_server_stderr",
        text: chunk
      });
    });
    child.on("exit", (code, signal) => {
      this.queueEvent({
        type: "app_server_exit",
        code,
        signal
      });
      this.rejectAllPending(new Error(`codex app-server exited with code ${code ?? "null"}`));
    });
  }

  async initialize(params = buildInitializeParams()): Promise<unknown> {
    this.start();
    const result = await this.request(APP_SERVER_METHODS.initialize, params);
    await this.notify(APP_SERVER_METHODS.initialized);
    return result;
  }

  async shutdown(): Promise<void> {
    if (this.process) {
      this.process.stdin.end();
      if (!this.process.killed) {
        this.process.kill("SIGTERM");
      }
      this.process = null;
    }
    await this.flushEvents();
  }

  request<T = unknown>(method: string, params?: unknown): Promise<T> {
    this.start();
    const id = this.nextId++;
    const message: JsonRpcRequest = {
      id,
      method,
      params
    };

    const promise = new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`JSON-RPC request timed out: ${method}`));
      }, this.requestTimeoutMs);

      this.pending.set(id, {
        resolve: (value) => resolve(value as T),
        reject,
        timer,
        method
      });
    });

    this.writeMessage(message);
    return promise;
  }

  async notify(method: string, params?: unknown): Promise<void> {
    this.start();
    this.writeMessage({
      method,
      params
    });
  }

  onNotification(listener: NotificationListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async ingestServerChunk(chunk: string): Promise<void> {
    this.stdoutBuffer += chunk;
    let newlineIndex = this.stdoutBuffer.indexOf("\n");

    while (newlineIndex !== -1) {
      const line = this.stdoutBuffer.slice(0, newlineIndex);
      this.stdoutBuffer = this.stdoutBuffer.slice(newlineIndex + 1);
      await this.ingestServerLine(line);
      newlineIndex = this.stdoutBuffer.indexOf("\n");
    }
  }

  async ingestServerLine(line: string): Promise<void> {
    const trimmed = line.trim();
    if (trimmed.length === 0) {
      return;
    }

    this.queueEvent({
      type: "app_server_server_line",
      line: trimmed
    });

    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed) as JsonRpcMessage;
    } catch (error) {
      this.queueEvent({
        type: "app_server_parse_error",
        line: trimmed,
        error: error instanceof Error ? error.message : String(error)
      });
      return;
    }

    if (isJsonRpcResponse(parsed)) {
      this.handleResponse(parsed);
      return;
    }

    if (isJsonRpcRequest(parsed)) {
      this.handleServerRequest(parsed);
      return;
    }

    if (isJsonRpcNotification(parsed)) {
      this.handleNotification(parsed);
    }
  }

  async flushEvents(): Promise<void> {
    await Promise.all(this.eventWrites.splice(0));
    await this.eventWriteChain;
  }

  private writeMessage(message: JsonRpcRequest | JsonRpcNotification): void {
    const line = JSON.stringify(message);
    this.queueEvent({
      type: "app_server_client_request",
      message
    });

    if (this.externalWriteLine) {
      this.externalWriteLine(line);
      return;
    }

    if (!this.process) {
      throw new Error("codex app-server is not started");
    }

    this.process.stdin.write(`${line}\n`);
  }

  private writeResponse(response: JsonRpcResponse): void {
    const line = JSON.stringify(response);
    this.queueEvent({
      type: "app_server_client_response",
      response
    });

    if (this.externalWriteLine) {
      this.externalWriteLine(line);
      return;
    }

    if (!this.process) {
      throw new Error("codex app-server is not started");
    }

    this.process.stdin.write(`${line}\n`);
  }

  private handleResponse(response: JsonRpcResponse): void {
    const pending = this.pending.get(response.id);
    if (!pending) {
      this.queueEvent({
        type: "app_server_unmatched_response",
        response
      });
      return;
    }

    this.pending.delete(response.id);
    clearTimeout(pending.timer);

    if (response.error) {
      pending.reject(jsonRpcErrorToError(response.error, pending.method));
    } else {
      pending.resolve(response.result);
    }
  }

  private handleNotification(notification: JsonRpcNotification): void {
    this.queueEvent({
      type: "app_server_notification",
      notification
    });

    for (const listener of [...this.listeners]) {
      listener(notification);
    }
  }

  private handleServerRequest(request: JsonRpcRequest): void {
    this.queueEvent({
      type: "app_server_server_request",
      request
    });

    this.writeResponse(buildAutomaticServerRequestResponse(request));
  }

  private queueEvent(event: unknown): void {
    if (!this.eventSink) {
      return;
    }

    const write = this.eventWriteChain
      .then(async () => {
        await this.eventSink?.(event);
      })
      .catch((error: unknown) => {
        this.reportEventSinkError(error);
      });
    this.eventWriteChain = write;
    this.eventWrites.push(write);
  }

  private reportEventSinkError(error: unknown): void {
    if (this.reportedEventSinkError) {
      return;
    }

    this.reportedEventSinkError = true;
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`agent-loop: failed to write app-server event log: ${message}\n`);
  }

  private rejectAllPending(error: Error): void {
    for (const [id, pending] of this.pending.entries()) {
      this.pending.delete(id);
      clearTimeout(pending.timer);
      pending.reject(error);
    }
  }
}

function buildAutomaticServerRequestResponse(request: JsonRpcRequest): JsonRpcResponse {
  const result = automaticServerRequestResult(request);
  if (result !== undefined) {
    return {
      id: request.id,
      result
    };
  }

  return {
    id: request.id,
    error: {
      code: -32601,
      message: `Unsupported server request: ${request.method}`
    }
  };
}

function automaticServerRequestResult(request: JsonRpcRequest): unknown {
  switch (request.method) {
    case "item/commandExecution/requestApproval":
      return {
        decision: commandExecutionApprovalDecision(request.params)
      };
    case "item/fileChange/requestApproval":
      return {
        decision: fileChangeApprovalDecision(request.params)
      };
    case "applyPatchApproval":
    case "execCommandApproval":
      return {
        decision: "approved"
      };
    case "item/permissions/requestApproval":
      return {
        permissions: {},
        scope: "turn",
        strictAutoReview: true
      };
    case "item/tool/requestUserInput":
      return buildRequestUserInputResponse(request.params);
    case "mcpServer/elicitation/request":
      return {
        action: "cancel",
        content: null,
        _meta: null
      };
    case "item/tool/call":
      return {
        contentItems: [],
        success: false
      };
    default:
      return undefined;
  }
}

function buildRequestUserInputResponse(params: unknown): unknown {
  if (!isRecord(params) || !Array.isArray(params.questions)) {
    return {
      answers: {}
    };
  }

  return {
    answers: Object.fromEntries(
      params.questions
        .filter((question) => isRecord(question) && typeof question.id === "string")
        .map((question) => [question.id, { answers: [] }])
    )
  };
}

function commandExecutionApprovalDecision(params: unknown): unknown {
  const availableDecisions = extractAvailableDecisions(params);
  if (hasAvailableDecision(availableDecisions, "accept")) {
    return "accept";
  }
  if (hasAvailableDecision(availableDecisions, "acceptForSession")) {
    return "acceptForSession";
  }
  const amendment = availableDecisions.find(
    (decision) => isRecord(decision) && isRecord(decision.acceptWithExecpolicyAmendment)
  );
  if (amendment) {
    return amendment;
  }
  if (hasAvailableDecision(availableDecisions, "decline")) {
    return "decline";
  }
  return "cancel";
}

function fileChangeApprovalDecision(params: unknown): string {
  const availableDecisions = extractAvailableDecisions(params);
  if (hasAvailableDecision(availableDecisions, "accept")) {
    return "accept";
  }
  if (hasAvailableDecision(availableDecisions, "acceptForSession")) {
    return "acceptForSession";
  }
  if (hasAvailableDecision(availableDecisions, "decline")) {
    return "decline";
  }
  return "cancel";
}

function extractAvailableDecisions(params: unknown): unknown[] {
  if (isRecord(params) && Array.isArray(params.availableDecisions)) {
    return params.availableDecisions;
  }
  return [];
}

function hasAvailableDecision(availableDecisions: unknown[], decision: string): boolean {
  return availableDecisions.length === 0 || availableDecisions.includes(decision);
}

function jsonRpcErrorToError(error: JsonRpcError, method: string): Error {
  const wrapped = new Error(`JSON-RPC request failed for ${method}: ${error.message}`);
  if (error.data !== undefined) {
    Object.assign(wrapped, { data: error.data });
  }
  return wrapped;
}
