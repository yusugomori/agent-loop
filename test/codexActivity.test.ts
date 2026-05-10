import { describe, expect, it } from "vitest";
import { extractCodexActivity } from "../src/codex/activity.js";
import { APP_SERVER_METHODS } from "../src/codex/protocol.js";

describe("Codex activity mapping", () => {
  it("classifies reasoning-only items as debug", () => {
    const activity = extractCodexActivity({
      jsonrpc: "2.0",
      method: APP_SERVER_METHODS.itemCompleted,
      params: {
        item: {
          id: "rs-1",
          type: "reasoning"
        }
      }
    });

    expect(activity).toMatchObject({
      level: "debug",
      message: "item completed reasoning",
      attributes: {
        action: "item_completed",
        item_type: "reasoning",
        item_id: "rs-1"
      }
    });
  });

  it("keeps command activity at info", () => {
    const activity = extractCodexActivity({
      jsonrpc: "2.0",
      method: APP_SERVER_METHODS.itemStarted,
      params: {
        item: {
          id: "cmd-1",
          type: "tool_call",
          command: "npm test"
        }
      }
    });

    expect(activity).toMatchObject({
      level: "info",
      message: "item started npm test",
      attributes: {
        action: "item_started",
        item_type: "tool_call",
        item_id: "cmd-1",
        command: "npm test"
      }
    });
  });
});
