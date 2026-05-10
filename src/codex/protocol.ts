export const APP_SERVER_METHODS = {
  initialize: "initialize",
  initialized: "initialized",
  threadStart: "thread/start",
  turnStart: "turn/start",
  turnCompleted: "turn/completed",
  itemStarted: "item/started",
  itemCompleted: "item/completed",
  agentMessageDelta: "item/agentMessage/delta",
  rawResponseItemCompleted: "rawResponseItem/completed",
  reviewStart: "review/start"
} as const;

export type JsonRpcId = number | string;

export type JsonRpcRequest = {
  jsonrpc?: "2.0";
  id: JsonRpcId;
  method: string;
  params?: unknown;
};

export type JsonRpcNotification = {
  jsonrpc?: "2.0";
  method: string;
  params?: unknown;
};

export type JsonRpcResponse<T = unknown> = {
  jsonrpc?: "2.0";
  id: JsonRpcId;
  result?: T;
  error?: JsonRpcError;
};

export type JsonRpcMessage<T = unknown> = JsonRpcRequest | JsonRpcNotification | JsonRpcResponse<T>;

export type JsonRpcError = {
  code: number;
  message: string;
  data?: unknown;
};

export type TextInputItem = {
  type: "text";
  text: string;
};

export type CodexInputItem = TextInputItem;

export type SandboxPolicy =
  | {
      type: "dangerFullAccess";
    }
  | {
      type: "readOnly";
      networkAccess?: boolean;
    }
  | {
      type: "externalSandbox";
      networkAccess: "restricted" | "enabled";
    }
  | {
      type: "workspaceWrite";
      writableRoots?: string[];
      networkAccess?: boolean;
      excludeTmpdirEnvVar?: boolean;
      excludeSlashTmp?: boolean;
    };

export type ApprovalPolicy =
  | "untrusted"
  | "on-failure"
  | "on-request"
  | "never"
  | {
      granular: {
        sandbox_approval: boolean;
        rules: boolean;
        skill_approval: boolean;
        request_permissions: boolean;
        mcp_elicitations: boolean;
      };
    };

export type ApprovalsReviewer = "user" | "auto_review" | "guardian_subagent";

export type ThreadRef = {
  id: string;
};

export type InitializeParams = {
  clientInfo: {
    name: string;
    title: string | null;
    version: string;
  };
  capabilities: {
    experimentalApi: boolean;
    optOutNotificationMethods?: string[] | null;
  } | null;
};

export type ThreadStartParams = {
  cwd?: string;
  name?: string;
  metadata?: Record<string, unknown>;
};

export type TurnStartParams = {
  threadId: string;
  cwd: string;
  sandboxPolicy: SandboxPolicy;
  approvalPolicy?: ApprovalPolicy | null;
  approvalsReviewer?: ApprovalsReviewer | null;
  input: CodexInputItem[];
  outputSchema?: object;
  model?: string;
};

export type ReviewStartParams = {
  threadId: string;
  delivery: "detached";
  target: {
    type: "uncommittedChanges";
  };
};

export type TurnStartResult = {
  turnId?: string;
  turn_id?: string;
  id?: string;
  turn?: {
    id?: string;
    turnId?: string;
    turn_id?: string;
    items?: unknown[];
    [key: string]: unknown;
  };
  output?: unknown;
  structuredOutput?: unknown;
  structured_output?: unknown;
  result?: unknown;
};

export type RawReviewResult = unknown;

export function buildInitializeParams(): InitializeParams {
  return {
    clientInfo: {
      name: "agent-loop",
      title: "Agent Loop",
      version: "0.1.0"
    },
    capabilities: {
      experimentalApi: false
    }
  };
}

export function buildThreadStartParams(params: ThreadStartParams): ThreadStartParams {
  return params;
}

export function buildTurnStartParams(params: TurnStartParams): TurnStartParams {
  return params;
}

export function buildReviewStartParams(params: ReviewStartParams): ReviewStartParams {
  return params;
}

export function textInput(text: string): TextInputItem {
  return {
    type: "text",
    text
  };
}

export function readOnlySandbox(options: { networkAccess?: boolean } = {}): SandboxPolicy {
  const policy: SandboxPolicy = {
    type: "readOnly"
  };
  if (options.networkAccess !== undefined) {
    policy.networkAccess = options.networkAccess;
  }
  return policy;
}

export function externalSandbox(options: { networkAccess?: boolean } = {}): SandboxPolicy {
  return {
    type: "externalSandbox",
    networkAccess: options.networkAccess ? "enabled" : "restricted"
  };
}

export function dangerFullAccessSandbox(): SandboxPolicy {
  return {
    type: "dangerFullAccess"
  };
}

export function workspaceWriteSandbox(options: {
  writableRoots?: string[];
  networkAccess?: boolean;
}): SandboxPolicy {
  return {
    type: "workspaceWrite",
    writableRoots: options.writableRoots ?? [],
    networkAccess: options.networkAccess ?? false,
    excludeTmpdirEnvVar: false,
    excludeSlashTmp: false
  };
}

export function isJsonRpcResponse(value: unknown): value is JsonRpcResponse {
  return (
    isRecord(value) &&
    (value.jsonrpc === undefined || value.jsonrpc === "2.0") &&
    (typeof value.id === "number" || typeof value.id === "string") &&
    ("result" in value || "error" in value)
  );
}

export function isJsonRpcRequest(value: unknown): value is JsonRpcRequest {
  return (
    isRecord(value) &&
    (value.jsonrpc === undefined || value.jsonrpc === "2.0") &&
    (typeof value.id === "number" || typeof value.id === "string") &&
    typeof value.method === "string" &&
    !("result" in value) &&
    !("error" in value)
  );
}

export function isJsonRpcNotification(value: unknown): value is JsonRpcNotification {
  return (
    isRecord(value) &&
    (value.jsonrpc === undefined || value.jsonrpc === "2.0") &&
    typeof value.method === "string" &&
    !("id" in value)
  );
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
