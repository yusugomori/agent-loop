import {
  type AgentLoopEventAttribute,
  type AgentLoopEventLevel,
  eventAttributes
} from "../observability/events.js";
import { sanitizeText } from "../observability/redaction.js";
import { APP_SERVER_METHODS, isRecord, type JsonRpcNotification } from "./protocol.js";

export type CodexActivity = {
  level: AgentLoopEventLevel;
  message: string;
  attributes: Record<string, AgentLoopEventAttribute>;
};

export function extractCodexActivity(notification: JsonRpcNotification): CodexActivity | null {
  if (!isRecord(notification.params)) {
    return null;
  }

  if (notification.method === APP_SERVER_METHODS.itemStarted) {
    return itemActivity("item_started", notification.params.item);
  }

  if (
    notification.method === APP_SERVER_METHODS.itemCompleted ||
    notification.method === APP_SERVER_METHODS.rawResponseItemCompleted
  ) {
    return itemActivity("item_completed", notification.params.item);
  }

  return null;
}

function itemActivity(action: string, item: unknown): CodexActivity | null {
  if (!isRecord(item)) {
    return null;
  }

  const itemType = stringField(item, "type") ?? "unknown";
  const subagentRole =
    stringField(item, "subagent_role") ??
    stringField(item, "subagentRole") ??
    nestedString(item, ["subagent", "role"]) ??
    nestedString(item, ["agent", "role"]);
  if (/subagent/i.test(itemType) || subagentRole) {
    const status =
      /fail|error/i.test(action) || /fail|error/i.test(itemType)
        ? "failed"
        : action === "item_started" || /start/i.test(itemType)
          ? "started"
          : "completed";
    return {
      level: status === "failed" ? "warn" : "info",
      message: `Subagent ${status}${subagentRole ? `: ${sanitizeText(subagentRole, 100)}` : ""}`,
      attributes: eventAttributes({
        action,
        item_type: itemType,
        item_id: stringField(item, "id"),
        subagent_event: status,
        subagent_role: subagentRole ? sanitizeText(subagentRole, 100) : undefined,
        duration_ms: numberField(item, "duration_ms") ?? numberField(item, "durationMs")
      })
    };
  }
  if (itemType === "agentMessage" || itemType === "message") {
    return {
      level: "debug",
      message: action === "item_started" ? "Agent message started" : "Agent message completed",
      attributes: eventAttributes({
        action,
        item_type: itemType,
        item_id: stringField(item, "id"),
        phase: stringField(item, "phase")
      })
    };
  }

  const tool =
    stringField(item, "tool") ??
    stringField(item, "toolName") ??
    stringField(item, "name") ??
    nestedString(item, ["call", "name"]) ??
    nestedString(item, ["tool", "name"]);
  const command =
    stringField(item, "command") ??
    stringField(item, "cmd") ??
    nestedString(item, ["input", "command"]) ??
    nestedString(item, ["input", "cmd"]) ??
    nestedString(item, ["arguments", "command"]) ??
    nestedString(item, ["arguments", "cmd"]);
  const filePath =
    stringField(item, "path") ??
    nestedString(item, ["file", "path"]) ??
    nestedString(item, ["input", "path"]) ??
    nestedString(item, ["arguments", "path"]);
  const label = tool ?? command ?? filePath ?? itemType;
  const meaningful = Boolean(tool ?? command ?? filePath) || isMeaningfulItemType(itemType);
  return {
    level: meaningful ? "info" : "debug",
    message: `${humanizeAction(action)} ${sanitizeText(label, 100)}`,
    attributes: eventAttributes({
      action,
      item_type: itemType,
      item_id: stringField(item, "id"),
      tool: tool ? sanitizeText(tool, 100) : undefined,
      command: command ? sanitizeText(command, 160) : undefined,
      path: filePath ? sanitizeText(filePath, 160) : undefined
    })
  };
}

function isMeaningfulItemType(itemType: string): boolean {
  return /approval|command|file|function|patch|tool/i.test(itemType);
}

function humanizeAction(action: string): string {
  return action.replace(/_/g, " ");
}

function stringField(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function nestedString(record: Record<string, unknown>, path: string[]): string | undefined {
  let current: unknown = record;
  for (const part of path) {
    if (!isRecord(current)) {
      return undefined;
    }
    current = current[part];
  }
  return typeof current === "string" && current.length > 0 ? current : undefined;
}

function numberField(record: Record<string, unknown>, key: string): number | undefined {
  const value = record[key];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}
