import { readFile } from "node:fs/promises";
import type { AppServerEventSink } from "./AppServerClient.js";
import { FakeAppServerClient, type FakeScriptEntry } from "./FakeAppServerClient.js";
import { APP_SERVER_METHODS } from "./protocol.js";

export type FakeAppServerTurn = {
  output: unknown;
  inputIncludes?: string | string[];
  input_includes?: string | string[];
};

export type FakeAppServerScript = {
  turns: Array<FakeAppServerTurn | unknown>;
};

export async function loadFakeAppServerClientFromScript(
  scriptPath: string,
  options: { eventSink?: AppServerEventSink } = {}
): Promise<FakeAppServerClient> {
  const parsed = JSON.parse(await readFile(scriptPath, "utf8")) as FakeAppServerScript | unknown[];
  const remaining = (Array.isArray(parsed) ? parsed : parsed.turns).map(normalizeTurn);
  let index = 0;
  const script = remaining.map((): FakeScriptEntry => {
    return (request) => {
      const turnIndex = findMatchingTurn(remaining, request);
      const [turn] = remaining.splice(turnIndex, 1);
      index += 1;
      return {
        turnId: `fake-turn-${index}`,
        structuredOutput: turn?.output
      };
    };
  });

  return new FakeAppServerClient({
    eventSink: options.eventSink,
    script: {
      [APP_SERVER_METHODS.turnStart]: script
    }
  });
}

function normalizeTurn(value: FakeAppServerTurn | unknown): FakeAppServerTurn {
  return isTurnObject(value) ? value : { output: value };
}

function isTurnObject(value: unknown): value is FakeAppServerTurn {
  return typeof value === "object" && value !== null && "output" in value;
}

function findMatchingTurn(turns: FakeAppServerTurn[], request: { params?: unknown }): number {
  const prompt = promptText(request.params);
  const matched = turns.findIndex((turn) => {
    const includes = turn.inputIncludes ?? turn.input_includes;
    if (!includes) {
      return false;
    }
    const values = Array.isArray(includes) ? includes : [includes];
    return values.every((value) => prompt.includes(value));
  });
  return matched === -1 ? 0 : matched;
}

function promptText(params: unknown): string {
  if (typeof params !== "object" || params === null || !("input" in params)) {
    return "";
  }
  const input = (params as { input?: unknown }).input;
  if (!Array.isArray(input)) {
    return "";
  }
  return input
    .map((item) =>
      typeof item === "object" && item !== null && "text" in item
        ? String((item as { text?: unknown }).text ?? "")
        : ""
    )
    .join("\n");
}
