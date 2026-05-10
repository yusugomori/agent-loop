import { describe, expect, it } from "vitest";
import { CodexRunner } from "../src/codex/CodexRunner.js";
import { FakeAppServerClient, type FakeScriptEntry } from "../src/codex/FakeAppServerClient.js";
import {
  APP_SERVER_METHODS,
  readOnlySandbox,
  workspaceWriteSandbox
} from "../src/codex/protocol.js";

const OutputSchema = {
  type: "object",
  additionalProperties: false,
  required: ["title"],
  properties: {
    title: {
      type: "string"
    }
  }
} as const;

describe("CodexRunner", () => {
  it("starts threads through the app-server client", async () => {
    const client = new FakeAppServerClient();
    const runner = new CodexRunner({ client });

    await expect(runner.startThread({ cwd: "/repo", name: "requirements" })).resolves.toEqual({
      id: "thread-1"
    });
    expect(client.requests[0]).toEqual({
      method: APP_SERVER_METHODS.threadStart,
      params: {
        cwd: "/repo",
        name: "requirements"
      }
    });
  });

  it("validates output schema and sends repair turns on invalid output", async () => {
    const client = new FakeAppServerClient({
      script: {
        [APP_SERVER_METHODS.turnStart]: [
          {
            result: {
              turnId: "turn-1"
            },
            notifications: [
              {
                jsonrpc: "2.0",
                method: APP_SERVER_METHODS.turnCompleted,
                params: {
                  turnId: "turn-1",
                  structuredOutput: {
                    title: 123
                  }
                }
              }
            ]
          },
          {
            result: {
              turnId: "turn-2"
            },
            notifications: [
              {
                jsonrpc: "2.0",
                method: APP_SERVER_METHODS.turnCompleted,
                params: {
                  turnId: "turn-2",
                  structuredOutput: {
                    title: "fixed"
                  }
                }
              }
            ]
          }
        ]
      }
    });
    const runner = new CodexRunner({ client, defaultTurnTimeoutMs: 1_000 });

    await expect(
      runner.runTurn<{ title: string }>({
        threadId: "thread-1",
        cwd: "/repo",
        sandboxPolicy: readOnlySandbox(),
        input: "Return a title",
        outputSchema: OutputSchema,
        maxRepairAttempts: 2
      })
    ).resolves.toEqual({
      title: "fixed"
    });

    const turnRequests = client.requests.filter(
      (request) => request.method === APP_SERVER_METHODS.turnStart
    );
    expect(turnRequests).toHaveLength(2);
    expect(JSON.stringify(turnRequests[1]?.params)).toContain("previous turn output did not match");
  });

  it("emits schema repair events without changing retry behavior", async () => {
    const events: unknown[] = [];
    const client = new FakeAppServerClient({
      script: {
        [APP_SERVER_METHODS.turnStart]: [
          turnResult("turn-1", { title: 123 }),
          turnResult("turn-2", { title: "fixed" })
        ]
      }
    });
    const runner = new CodexRunner({
      client,
      defaultTurnTimeoutMs: 1_000,
      eventSink: (event) => {
        events.push(event);
      }
    });

    await expect(
      runner.runTurn<{ title: string }>({
        threadId: "thread-1",
        cwd: "/repo",
        sandboxPolicy: readOnlySandbox(),
        input: "Return a title",
        outputSchema: OutputSchema
      })
    ).resolves.toEqual({
      title: "fixed"
    });

    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "agent_turn_started",
          threadId: "thread-1",
          turnId: "turn-1"
        }),
        expect.objectContaining({
          type: "agent_turn_completed",
          threadId: "thread-1",
          turnId: "turn-1"
        }),
        expect.objectContaining({
          type: "agent_turn_started",
          threadId: "thread-1",
          turnId: "turn-2"
        }),
        expect.objectContaining({
          type: "agent_turn_completed",
          threadId: "thread-1",
          turnId: "turn-2"
        }),
        expect.objectContaining({
          type: "schema_validation_failed",
          threadId: "thread-1",
          cwd: "/repo",
          turnAttempt: 1,
          maxRepairAttempts: 2
        }),
        expect.objectContaining({
          type: "schema_repair_turn_started",
          threadId: "thread-1",
          cwd: "/repo",
          repairAttempt: 1,
          maxRepairAttempts: 2
        })
      ])
    );
    expect(
      client.requests.filter((request) => request.method === APP_SERVER_METHODS.turnStart)
    ).toHaveLength(2);
  });

  it("emits turn lifecycle and sanitized activity events with phase context", async () => {
    const events: unknown[] = [];
    let client: FakeAppServerClient;
    client = new FakeAppServerClient({
      script: {
        [APP_SERVER_METHODS.turnStart]: [
          () => {
            setImmediate(() => {
              client.emitNotification({
                jsonrpc: "2.0",
                method: APP_SERVER_METHODS.itemStarted,
                params: {
                  threadId: "thread-1",
                  turnId: "turn-activity",
                  item: {
                    type: "toolCall",
                    id: "item-1",
                    command: "API_KEY=secret-value npm test"
                  }
                }
              });
              client.emitNotification({
                jsonrpc: "2.0",
                method: APP_SERVER_METHODS.turnCompleted,
                params: {
                  threadId: "thread-1",
                  turnId: "turn-activity",
                  structuredOutput: {
                    title: "done"
                  }
                }
              });
            });
            return {
              turnId: "turn-activity"
            };
          }
        ]
      }
    });
    const runner = new CodexRunner({
      client,
      defaultTurnTimeoutMs: 1_000,
      eventSink: (event) => {
        events.push(event);
      }
    });

    await expect(
      runner.runTurn<{ title: string }>({
        threadId: "thread-1",
        cwd: "/repo",
        sandboxPolicy: readOnlySandbox(),
        input: "Return a title",
        outputSchema: OutputSchema,
        phase: "implementer",
        agent: "agent-loop-implementer",
        workflowAttempt: 2,
        planAttempt: 3
      })
    ).resolves.toEqual({
      title: "done"
    });

    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "agent_turn_started",
          threadId: "thread-1",
          turnId: "turn-activity",
          phase: "implementer",
          agent: "agent-loop-implementer",
          workflowAttempt: 2,
          planAttempt: 3
        }),
        expect.objectContaining({
          type: "agent_activity",
          threadId: "thread-1",
          turnId: "turn-activity",
          phase: "implementer",
          agent: "agent-loop-implementer",
          message: "item started API_KEY=[REDACTED] npm test",
          attributes: expect.objectContaining({
            command: "API_KEY=[REDACTED] npm test"
          })
        }),
        expect.objectContaining({
          type: "agent_turn_completed",
          threadId: "thread-1",
          turnId: "turn-activity",
          phase: "implementer",
          agent: "agent-loop-implementer"
        })
      ])
    );
  });

  it("emits schema repair exhausted and keeps event sink failures nonfatal", async () => {
    const events: unknown[] = [];
    const failingEvents: unknown[] = [];
    const client = new FakeAppServerClient({
      script: {
        [APP_SERVER_METHODS.turnStart]: [
          turnResult("turn-1", { title: 123 }),
          turnResult("turn-2", { title: 456 }),
          turnResult("turn-3", { title: false })
        ]
      }
    });
    const runner = new CodexRunner({
      client,
      defaultTurnTimeoutMs: 1_000,
      eventSink: (event) => {
        events.push(event);
      }
    });

    await expect(
      runner.runTurn<{ title: string }>({
        threadId: "thread-1",
        cwd: "/repo",
        sandboxPolicy: readOnlySandbox(),
        input: "Return a title",
        outputSchema: OutputSchema
      })
    ).rejects.toThrow(/must be string/);

    expect(events.map((event) => (event as { type: string }).type)).toEqual([
      "agent_turn_started",
      "agent_turn_completed",
      "schema_validation_failed",
      "schema_repair_turn_started",
      "agent_turn_started",
      "agent_turn_completed",
      "schema_validation_failed",
      "schema_repair_turn_started",
      "agent_turn_started",
      "agent_turn_completed",
      "schema_validation_failed",
      "schema_repair_exhausted"
    ]);

    const nonfatalClient = new FakeAppServerClient({
      script: {
        [APP_SERVER_METHODS.turnStart]: [
          turnResult("turn-1", { title: 123 }),
          turnResult("turn-2", { title: "fixed" })
        ]
      }
    });
    const nonfatalRunner = new CodexRunner({
      client: nonfatalClient,
      defaultTurnTimeoutMs: 1_000,
      eventSink: (event) => {
        failingEvents.push(event);
        throw new Error("event sink unavailable");
      }
    });

    await expect(
      nonfatalRunner.runTurn<{ title: string }>({
        threadId: "thread-1",
        cwd: "/repo",
        sandboxPolicy: readOnlySandbox(),
        input: "Return a title",
        outputSchema: OutputSchema
      })
    ).resolves.toEqual({
      title: "fixed"
    });
    expect(failingEvents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "agent_turn_started" }),
        expect.objectContaining({ type: "schema_validation_failed" }),
        expect.objectContaining({ type: "schema_repair_turn_started" })
      ])
    );
  });

  it("reads turn ids and final outputs from current app-server notifications", async () => {
    const client = new FakeAppServerClient({
      script: {
        [APP_SERVER_METHODS.turnStart]: [
          {
            result: {
              turn: {
                id: "turn-1",
                items: [],
                status: "running",
                error: null,
                startedAt: null,
                completedAt: null,
                durationMs: null
              }
            },
            notifications: [
              {
                jsonrpc: "2.0",
                method: APP_SERVER_METHODS.itemCompleted,
                params: {
                  threadId: "thread-1",
                  turnId: "turn-1",
                  item: {
                    type: "agentMessage",
                    id: "item-1",
                    text: '{"title":"done"}',
                    phase: "final_answer",
                    memoryCitation: null
                  }
                }
              },
              {
                jsonrpc: "2.0",
                method: APP_SERVER_METHODS.turnCompleted,
                params: {
                  threadId: "thread-1",
                  turn: {
                    id: "turn-1",
                    items: [],
                    status: "completed",
                    error: null,
                    startedAt: null,
                    completedAt: null,
                    durationMs: null
                  }
                }
              }
            ]
          }
        ]
      }
    });
    const runner = new CodexRunner({ client, defaultTurnTimeoutMs: 1_000 });

    await expect(
      runner.runTurn<{ title: string }>({
        threadId: "thread-1",
        cwd: "/repo",
        sandboxPolicy: readOnlySandbox(),
        input: "Return a title",
        outputSchema: OutputSchema
      })
    ).resolves.toEqual({
      title: "done"
    });
  });

  it("reads final outputs from raw response message notifications", async () => {
    const client = new FakeAppServerClient({
      script: {
        [APP_SERVER_METHODS.turnStart]: [
          {
            result: {
              turn: {
                id: "turn-1",
                items: [],
                status: "running",
                error: null,
                startedAt: null,
                completedAt: null,
                durationMs: null
              }
            },
            notifications: [
              {
                jsonrpc: "2.0",
                method: APP_SERVER_METHODS.rawResponseItemCompleted,
                params: {
                  threadId: "thread-1",
                  turnId: "turn-1",
                  item: {
                    type: "message",
                    role: "assistant",
                    phase: "final_answer",
                    content: [
                      {
                        type: "output_text",
                        text: '{"title":"raw"}'
                      }
                    ]
                  }
                }
              },
              {
                jsonrpc: "2.0",
                method: APP_SERVER_METHODS.turnCompleted,
                params: {
                  threadId: "thread-1",
                  turn: {
                    id: "turn-1",
                    items: [],
                    status: "completed",
                    error: null,
                    startedAt: null,
                    completedAt: null,
                    durationMs: null
                  }
                }
              }
            ]
          }
        ]
      }
    });
    const runner = new CodexRunner({ client, defaultTurnTimeoutMs: 1_000 });

    await expect(
      runner.runTurn<{ title: string }>({
        threadId: "thread-1",
        cwd: "/repo",
        sandboxPolicy: readOnlySandbox(),
        input: "Return a title",
        outputSchema: OutputSchema
      })
    ).resolves.toEqual({
      title: "raw"
    });
  });

  it("accepts JSON outputs even when app-server marks the message as commentary", async () => {
    const client = new FakeAppServerClient({
      script: {
        [APP_SERVER_METHODS.turnStart]: [
          {
            result: {
              turn: {
                id: "turn-1",
                items: [],
                status: "running",
                error: null,
                startedAt: null,
                completedAt: null,
                durationMs: null
              }
            },
            notifications: [
              {
                jsonrpc: "2.0",
                method: APP_SERVER_METHODS.itemCompleted,
                params: {
                  threadId: "thread-1",
                  turnId: "turn-1",
                  item: {
                    type: "agentMessage",
                    id: "item-1",
                    text: '{"title":"commentary-json"}',
                    phase: "commentary",
                    memoryCitation: null
                  }
                }
              },
              {
                jsonrpc: "2.0",
                method: APP_SERVER_METHODS.turnCompleted,
                params: {
                  threadId: "thread-1",
                  turn: {
                    id: "turn-1",
                    items: [],
                    status: "completed",
                    error: null,
                    startedAt: null,
                    completedAt: null,
                    durationMs: null
                  }
                }
              }
            ]
          }
        ]
      }
    });
    const runner = new CodexRunner({ client, defaultTurnTimeoutMs: 1_000 });

    await expect(
      runner.runTurn<{ title: string }>({
        threadId: "thread-1",
        cwd: "/repo",
        sandboxPolicy: readOnlySandbox(),
        input: "Return a title",
        outputSchema: OutputSchema
      })
    ).resolves.toEqual({
      title: "commentary-json"
    });
  });

  it("reads streamed agent message deltas when no completed message item is emitted", async () => {
    const client = new FakeAppServerClient({
      script: {
        [APP_SERVER_METHODS.turnStart]: [
          {
            result: {
              turn: {
                id: "turn-1",
                items: [],
                status: "running",
                error: null,
                startedAt: null,
                completedAt: null,
                durationMs: null
              }
            },
            notifications: [
              {
                jsonrpc: "2.0",
                method: APP_SERVER_METHODS.itemStarted,
                params: {
                  threadId: "thread-1",
                  turnId: "turn-1",
                  item: {
                    type: "agentMessage",
                    id: "item-1",
                    text: "",
                    phase: "final_answer",
                    memoryCitation: null
                  }
                }
              },
              {
                jsonrpc: "2.0",
                method: APP_SERVER_METHODS.agentMessageDelta,
                params: {
                  threadId: "thread-1",
                  turnId: "turn-1",
                  itemId: "item-1",
                  delta: '{"title":'
                }
              },
              {
                jsonrpc: "2.0",
                method: APP_SERVER_METHODS.agentMessageDelta,
                params: {
                  threadId: "thread-1",
                  turnId: "turn-1",
                  itemId: "item-1",
                  delta: '"streamed"}'
                }
              },
              {
                jsonrpc: "2.0",
                method: APP_SERVER_METHODS.turnCompleted,
                params: {
                  threadId: "thread-1",
                  turn: {
                    id: "turn-1",
                    items: [],
                    status: "completed",
                    error: null,
                    startedAt: null,
                    completedAt: null,
                    durationMs: null
                  }
                }
              }
            ]
          }
        ]
      }
    });
    const runner = new CodexRunner({ client, defaultTurnTimeoutMs: 1_000 });

    await expect(
      runner.runTurn<{ title: string }>({
        threadId: "thread-1",
        cwd: "/repo",
        sandboxPolicy: readOnlySandbox(),
        input: "Return a title",
        outputSchema: OutputSchema
      })
    ).resolves.toEqual({
      title: "streamed"
    });
  });

  it("surfaces app-server turn failures before reporting missing output", async () => {
    const client = new FakeAppServerClient({
      script: {
        [APP_SERVER_METHODS.turnStart]: [
          {
            result: {
              turn: {
                id: "turn-1",
                items: [],
                status: "running",
                error: null,
                startedAt: null,
                completedAt: null,
                durationMs: null
              }
            },
            notifications: [
              {
                jsonrpc: "2.0",
                method: APP_SERVER_METHODS.turnCompleted,
                params: {
                  threadId: "thread-1",
                  turn: {
                    id: "turn-1",
                    items: [],
                    status: "failed",
                    error: {
                      message: "Invalid schema for response_format"
                    },
                    startedAt: null,
                    completedAt: null,
                    durationMs: null
                  }
                }
              }
            ]
          }
        ]
      }
    });
    const runner = new CodexRunner({ client, defaultTurnTimeoutMs: 1_000 });

    await expect(
      runner.runTurn<{ title: string }>({
        threadId: "thread-1",
        cwd: "/repo",
        sandboxPolicy: readOnlySandbox(),
        input: "Return a title",
        outputSchema: OutputSchema
      })
    ).rejects.toThrow(/Turn failed: turn-1: Invalid schema for response_format/);
  });

  it("passes sandbox policy and outputSchema through each turn", async () => {
    const client = new FakeAppServerClient({
      script: {
        [APP_SERVER_METHODS.turnStart]: [
          {
            result: {
              turnId: "turn-1"
            },
            notifications: [
              {
                jsonrpc: "2.0",
                method: APP_SERVER_METHODS.turnCompleted,
                params: {
                  turnId: "turn-1",
                  structuredOutput: {
                    title: "done"
                  }
                }
              }
            ]
          }
        ]
      }
    });
    const runner = new CodexRunner({ client, defaultTurnTimeoutMs: 1_000 });
    const sandboxPolicy = workspaceWriteSandbox({
      writableRoots: ["/repo"],
      networkAccess: false
    });

    await runner.runTurn<{ title: string }>({
      threadId: "thread-1",
      cwd: "/repo",
      sandboxPolicy,
      input: "Return a title",
      outputSchema: OutputSchema,
      model: "test-model"
    });

    const request = client.requests.find((item) => item.method === APP_SERVER_METHODS.turnStart);
    expect(request?.params).toEqual(
      expect.objectContaining({
        threadId: "thread-1",
        cwd: "/repo",
        sandboxPolicy,
        approvalPolicy: "never",
        outputSchema: OutputSchema,
        model: "test-model"
      })
    );
  });

  it("starts detached reviews", async () => {
    const client = new FakeAppServerClient();
    const runner = new CodexRunner({ client });

    await expect(
      runner.startReview({
        threadId: "thread-1",
        delivery: "detached",
        target: {
          type: "uncommittedChanges"
        }
      })
    ).resolves.toEqual({
      reviewId: "review-1",
      status: "started"
    });
  });
});

function turnResult(turnId: string, structuredOutput: unknown): FakeScriptEntry {
  return {
    result: {
      turnId
    },
    notifications: [
      {
        jsonrpc: "2.0",
        method: APP_SERVER_METHODS.turnCompleted,
        params: {
          turnId,
          structuredOutput
        }
      }
    ]
  };
}
