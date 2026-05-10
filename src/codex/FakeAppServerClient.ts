import type {
  AppServerEventSink,
  CodexAppServerClient,
  NotificationListener
} from "./AppServerClient.js";
import { APP_SERVER_METHODS, type JsonRpcError, type JsonRpcNotification } from "./protocol.js";

export type FakeRequestRecord = {
  method: string;
  params?: unknown;
};

export type FakeScriptEntry =
  | {
      result?: unknown;
      error?: JsonRpcError;
      notifications?: JsonRpcNotification[];
    }
  | ((request: FakeRequestRecord) => Promise<unknown> | unknown);

export type FakeAppServerClientOptions = {
  script?: Partial<Record<string, FakeScriptEntry[]>>;
  eventSink?: AppServerEventSink;
};

export class FakeAppServerClient implements CodexAppServerClient {
  readonly requests: FakeRequestRecord[] = [];
  readonly notifications: JsonRpcNotification[] = [];
  private readonly script: Map<string, FakeScriptEntry[]>;
  private readonly eventSink?: AppServerEventSink;
  private readonly listeners = new Set<NotificationListener>();
  private threadCounter = 0;
  private turnCounter = 0;

  constructor(options: FakeAppServerClientOptions = {}) {
    this.script = new Map(
      Object.entries(options.script ?? {}).filter(
        (entry): entry is [string, FakeScriptEntry[]] => entry[1] !== undefined
      )
    );
    this.eventSink = options.eventSink;
  }

  async initialize(): Promise<unknown> {
    const result = await this.request(APP_SERVER_METHODS.initialize, {
      clientInfo: {
        name: "agent-loop",
        title: "Agent Loop",
        version: "0.1.0"
      },
      capabilities: {
        experimentalApi: false
      }
    });
    await this.notify(APP_SERVER_METHODS.initialized);
    return result;
  }

  async shutdown(): Promise<void> {
    await this.notify("closed");
  }

  async request<T = unknown>(method: string, params?: unknown): Promise<T> {
    const request = {
      method,
      params
    };
    this.requests.push(request);
    await this.recordEvent({
      type: "app_server_client_request",
      message: {
        method,
        params
      }
    });

    const scripted = this.script.get(method)?.shift();
    if (scripted) {
      return this.resolveScripted<T>(scripted, request);
    }

    return this.defaultResponse<T>(method);
  }

  async notify(method: string, params?: unknown): Promise<void> {
    await this.recordEvent({
      type: "app_server_client_request",
      message: {
        method,
        params
      }
    });
    this.emitNotification({
      jsonrpc: "2.0",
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

  emitNotification(notification: JsonRpcNotification): void {
    this.notifications.push(notification);
    for (const listener of [...this.listeners]) {
      listener(notification);
    }
  }

  private async resolveScripted<T>(entry: FakeScriptEntry, request: FakeRequestRecord): Promise<T> {
    if (typeof entry === "function") {
      return (await entry(request)) as T;
    }

    if (entry.error) {
      throw new Error(entry.error.message);
    }

    for (const notification of entry.notifications ?? []) {
      queueMicrotask(() => this.emitNotification(notification));
    }

    return entry.result as T;
  }

  private defaultResponse<T>(method: string): T {
    if (method === APP_SERVER_METHODS.initialize) {
      return {
        protocolVersion: "jsonrpc-2.0"
      } as T;
    }

    if (method === APP_SERVER_METHODS.threadStart) {
      this.threadCounter += 1;
      return {
        threadId: `thread-${this.threadCounter}`
      } as T;
    }

    if (method === APP_SERVER_METHODS.turnStart) {
      this.turnCounter += 1;
      const turnId = `turn-${this.turnCounter}`;
      queueMicrotask(() => {
        this.emitNotification({
          jsonrpc: "2.0",
          method: APP_SERVER_METHODS.turnCompleted,
          params: {
            turnId,
            structuredOutput: null
          }
        });
      });

      return {
        turnId
      } as T;
    }

    if (method === APP_SERVER_METHODS.reviewStart) {
      return {
        reviewId: "review-1",
        status: "started"
      } as T;
    }

    return {} as T;
  }

  private async recordEvent(event: unknown): Promise<void> {
    await this.eventSink?.(event);
  }
}
