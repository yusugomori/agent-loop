import { afterEach, describe, expect, it, vi } from "vitest";
import { AppServerClient } from "../src/codex/AppServerClient.js";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("AppServerClient", () => {
  it("matches JSON-RPC responses by request id with fake line input", async () => {
    const sent: unknown[] = [];
    const client = new AppServerClient({
      writeLine: (line) => sent.push(JSON.parse(line) as unknown)
    });

    const response = client.request<{ threadId: string }>("thread/start", { name: "test" });
    const request = sent[0] as { id: number; method: string };

    expect(request.method).toBe("thread/start");

    await client.ingestServerLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: request.id,
        result: {
          threadId: "thread-1"
        }
      })
    );

    await expect(response).resolves.toEqual({
      threadId: "thread-1"
    });
  });

  it("appends server lines and notifications to events", async () => {
    const events: unknown[] = [];
    const notifications: unknown[] = [];
    const client = new AppServerClient({
      writeLine: () => {},
      eventSink: (event) => {
        events.push(event);
      }
    });
    client.onNotification((notification) => notifications.push(notification));

    await client.ingestServerLine(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "turn/completed",
        params: {
          turnId: "turn-1",
          structuredOutput: {
            ok: true
          }
        }
      })
    );
    await client.flushEvents();

    expect(notifications).toHaveLength(1);
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "app_server_server_line"
        }),
        expect.objectContaining({
          type: "app_server_notification",
          notification: expect.objectContaining({
            method: "turn/completed"
          })
        })
      ])
    );
  });

  it("does not fail protocol handling when event logging fails", async () => {
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const notifications: unknown[] = [];
    const client = new AppServerClient({
      writeLine: () => {},
      eventSink: () => {
        throw new Error("permission denied");
      }
    });
    client.onNotification((notification) => notifications.push(notification));

    await expect(
      client.ingestServerLine(
        JSON.stringify({
          method: "turn/completed",
          params: {
            turn: {
              id: "turn-1"
            }
          }
        })
      )
    ).resolves.toBeUndefined();
    await expect(client.flushEvents()).resolves.toBeUndefined();

    expect(notifications).toHaveLength(1);
    expect(process.stderr.write).toHaveBeenCalledWith(
      expect.stringContaining("failed to write app-server event log")
    );
  });

  it("automatically approves app-server approval requests", async () => {
    const sent: unknown[] = [];
    const events: unknown[] = [];
    const client = new AppServerClient({
      writeLine: (line) => sent.push(JSON.parse(line) as unknown),
      eventSink: (event) => {
        events.push(event);
      }
    });

    await client.ingestServerLine(
      JSON.stringify({
        id: 9,
        method: "item/commandExecution/requestApproval",
        params: {
          threadId: "thread-1",
          turnId: "turn-1",
          itemId: "item-1",
          command: "git status",
          availableDecisions: ["accept", "cancel"]
        }
      })
    );
    await client.flushEvents();

    expect(sent).toContainEqual({
      id: 9,
      result: {
        decision: "accept"
      }
    });
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "app_server_server_request"
        }),
        expect.objectContaining({
          type: "app_server_client_response"
        })
      ])
    );
  });
});
