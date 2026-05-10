import type { AgentLoopEventAttribute } from "./events.js";

const DEFAULT_MAX_TEXT_LENGTH = 240;
const SECRET_KEY_PATTERN = /(token|api[_-]?key|secret|password|authorization|credential)$/i;
const BEARER_PATTERN = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi;
const ASSIGNMENT_SECRET_PATTERN =
  /\b([A-Z0-9_]*(?:TOKEN|KEY|SECRET|PASSWORD)[A-Z0-9_]*)=([^\s]+)/gi;

export function sanitizeText(value: string, maxLength = DEFAULT_MAX_TEXT_LENGTH): string {
  const redacted = value
    .replace(BEARER_PATTERN, "Bearer [REDACTED]")
    .replace(ASSIGNMENT_SECRET_PATTERN, "$1=[REDACTED]");
  if (redacted.length <= maxLength) {
    return redacted;
  }
  return `${redacted.slice(0, Math.max(0, maxLength - 3))}...`;
}

export function sanitizeAttribute(
  key: string,
  value: AgentLoopEventAttribute | undefined
): AgentLoopEventAttribute | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (value === null || typeof value === "number" || typeof value === "boolean") {
    return value;
  }
  if (SECRET_KEY_PATTERN.test(key)) {
    return "[REDACTED]";
  }
  return sanitizeText(value);
}

export function sanitizeAttributes(
  attributes: Record<string, AgentLoopEventAttribute | undefined> | undefined
): Record<string, AgentLoopEventAttribute> | undefined {
  if (!attributes) {
    return undefined;
  }

  const sanitized = Object.fromEntries(
    Object.entries(attributes)
      .map(([key, value]) => [key, sanitizeAttribute(key, value)] as const)
      .filter((entry): entry is [string, AgentLoopEventAttribute] => entry[1] !== undefined)
  );
  return Object.keys(sanitized).length > 0 ? sanitized : undefined;
}

export function byteLength(value: string): number {
  return Buffer.byteLength(value, "utf8");
}
