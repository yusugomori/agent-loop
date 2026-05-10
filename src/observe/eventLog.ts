import { readFile, stat } from "node:fs/promises";
import { ArtifactStore } from "../artifacts/ArtifactStore.js";
import type { ObservedRunEvent, RunEventCursor } from "./types.js";

export type ReadRunEventLogOptions = {
  after?: RunEventCursor;
  limit?: number;
};

export type ReadRunEventLogWarning = {
  type: "events.truncated";
  message: string;
};

export type ReadRunEventLogResult = {
  eventsPath: string;
  events: ObservedRunEvent[];
  cursor: RunEventCursor;
  truncated: boolean;
  warnings: ReadRunEventLogWarning[];
};

const INITIAL_CURSOR: RunEventCursor = {
  nextLine: 0,
  byteOffset: 0
};

export async function readRunEventLog(
  runDir: string,
  options: ReadRunEventLogOptions = {}
): Promise<ReadRunEventLogResult> {
  const eventsPath = ArtifactStore.open(runDir).paths.eventsFile;
  const requestedCursor = normalizeCursor(options.after);
  const limit = normalizeLimit(options.limit);
  let size: number;

  try {
    size = (await stat(eventsPath)).size;
  } catch (error) {
    if (isNotFound(error)) {
      return missingEventLogResult(eventsPath, requestedCursor);
    }
    throw error;
  }

  let startCursor = requestedCursor;
  let truncated = false;
  const warnings: ReadRunEventLogWarning[] = [];

  if (requestedCursor.byteOffset > size) {
    truncated = true;
    startCursor = { ...INITIAL_CURSOR };
    warnings.push(truncationWarning(eventsPath, requestedCursor.byteOffset, size));
  }

  if (limit === 0) {
    return {
      eventsPath,
      events: [],
      cursor: startCursor,
      truncated,
      warnings
    };
  }

  let buffer: Buffer;
  try {
    buffer = await readFile(eventsPath);
  } catch (error) {
    if (isNotFound(error)) {
      return missingEventLogResult(eventsPath, requestedCursor);
    }
    throw error;
  }

  if (startCursor.byteOffset > buffer.length) {
    truncated = true;
    startCursor = { ...INITIAL_CURSOR };
    warnings.push(truncationWarning(eventsPath, requestedCursor.byteOffset, buffer.length));
  }

  const { events, cursor } = readEventsFromBuffer(buffer, startCursor, limit);

  return {
    eventsPath,
    events,
    cursor,
    truncated,
    warnings
  };
}

function readEventsFromBuffer(
  buffer: Buffer,
  startCursor: RunEventCursor,
  limit: number
): { events: ObservedRunEvent[]; cursor: RunEventCursor } {
  const events: ObservedRunEvent[] = [];
  let cursor = { ...startCursor };
  let lineStart = startCursor.byteOffset;
  let nextLine = startCursor.nextLine;

  while (lineStart < buffer.length && events.length < limit) {
    const newlineIndex = buffer.indexOf(0x0a, lineStart);
    const hasNewline = newlineIndex !== -1;
    const lineEnd = hasNewline ? newlineIndex : buffer.length;
    const nextOffset = hasNewline ? newlineIndex + 1 : buffer.length;
    const rawWithPossibleCarriageReturn = buffer.toString("utf8", lineStart, lineEnd);
    const raw = rawWithPossibleCarriageReturn.endsWith("\r")
      ? rawWithPossibleCarriageReturn.slice(0, -1)
      : rawWithPossibleCarriageReturn;
    const nextCursor = {
      nextLine: nextLine + 1,
      byteOffset: nextOffset
    };

    cursor = nextCursor;

    if (raw.trim().length > 0) {
      events.push({
        index: nextLine + 1,
        cursor: nextCursor,
        event: parseEvent(raw),
        raw
      });
    }

    nextLine += 1;
    lineStart = nextOffset;
  }

  return {
    events,
    cursor
  };
}

function parseEvent(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

function normalizeCursor(cursor: RunEventCursor | undefined): RunEventCursor {
  if (!cursor) {
    return { ...INITIAL_CURSOR };
  }
  return {
    nextLine: normalizeNonNegativeInteger(cursor.nextLine),
    byteOffset: normalizeNonNegativeInteger(cursor.byteOffset)
  };
}

function normalizeLimit(limit: number | undefined): number {
  if (limit === undefined || limit === Number.POSITIVE_INFINITY) {
    return Number.POSITIVE_INFINITY;
  }
  if (!Number.isFinite(limit) || limit <= 0) {
    return 0;
  }
  return Math.floor(limit);
}

function normalizeNonNegativeInteger(value: number): number {
  if (!Number.isFinite(value) || value <= 0) {
    return 0;
  }
  return Math.floor(value);
}

function missingEventLogResult(
  eventsPath: string,
  requestedCursor: RunEventCursor
): ReadRunEventLogResult {
  const hadCursor = requestedCursor.byteOffset > 0 || requestedCursor.nextLine > 0;
  return {
    eventsPath,
    events: [],
    cursor: { ...INITIAL_CURSOR },
    truncated: hadCursor,
    warnings: hadCursor ? [truncationWarning(eventsPath, requestedCursor.byteOffset, 0)] : []
  };
}

function truncationWarning(
  eventsPath: string,
  requestedByteOffset: number,
  currentSize: number
): ReadRunEventLogWarning {
  return {
    type: "events.truncated",
    message: `Event log was truncated while reading ${eventsPath}; restarting from the beginning. Requested byte offset ${requestedByteOffset}, current size ${currentSize}.`
  };
}

function isNotFound(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}
