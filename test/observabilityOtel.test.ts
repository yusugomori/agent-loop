import { mkdtemp } from "node:fs/promises";
import { createServer, type IncomingMessage } from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ArtifactStore } from "../src/artifacts/ArtifactStore.js";
import { loadConfig } from "../src/config.js";
import { createRunTelemetry } from "../src/observability/runtime.js";
import { trackFixtureRepo } from "./helpers/gitRepo.js";

describe("OpenTelemetry observability", () => {
  const envSnapshot = snapshotOtelEnv();

  afterEach(() => {
    restoreOtelEnv(envSnapshot);
  });

  it("is disabled by default", async () => {
    delete process.env.AGENT_LOOP_OTEL;
    delete process.env.OTEL_SDK_DISABLED;
    const repoPath = trackFixtureRepo(
      await mkdtemp(path.join(os.tmpdir(), "agent-loop-otel-off-"))
    );
    const config = await loadConfig({ repo: repoPath });

    expect(config.otel.enabled).toBe(false);
  });

  it("exports run and phase spans to a local OTLP HTTP endpoint", async () => {
    const requests: Array<{ method?: string; url?: string; bytes: number }> = [];
    const server = createServer((request, response) => {
      readRequestBody(request)
        .then((body) => {
          requests.push({
            method: request.method,
            url: request.url,
            bytes: body.length
          });
          response.statusCode = 200;
          response.end();
        })
        .catch((error: unknown) => {
          response.statusCode = 500;
          response.end(error instanceof Error ? error.message : String(error));
        });
    });
    await listen(server);

    const address = server.address();
    if (typeof address !== "object" || address === null) {
      throw new Error("test server did not expose a TCP address");
    }

    try {
      const repoPath = trackFixtureRepo(await mkdtemp(path.join(os.tmpdir(), "agent-loop-otel-")));
      const store = await ArtifactStore.create({
        runRoot: path.join(repoPath, ".agent-loop", "runs"),
        runId: "20260507-160500-otel"
      });
      const config = await loadConfig({
        repo: repoPath,
        logLevel: "silent",
        otelEnabled: true,
        otelEndpoint: `http://127.0.0.1:${address.port}`,
        otelServiceName: "agent-loop-test"
      });
      const telemetry = await createRunTelemetry({ store, config, runId: "run-otel" });

      await telemetry.runStarted({ repo: repoPath });
      await telemetry.phaseStarted({
        phase: "requirements",
        status: "requirements_running",
        agent: "agent-loop-requirements"
      });
      await telemetry.phaseCompleted({
        phase: "requirements",
        status: "requirements_ready",
        agent: "agent-loop-requirements"
      });
      await telemetry.runCompleted("dry_run_complete");
      await telemetry.flush();

      expect(requests.length).toBeGreaterThan(0);
      expect(requests.some((request) => request.url === "/v1/traces")).toBe(true);
      expect(requests.reduce((total, request) => total + request.bytes, 0)).toBeGreaterThan(0);
    } finally {
      await close(server);
    }
  });

  it("uses standard OTel environment variables when OTel is enabled", async () => {
    process.env.OTEL_SERVICE_NAME = "agent-loop-env";
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://localhost:4318";
    process.env.OTEL_EXPORTER_OTLP_PROTOCOL = "grpc";
    const repoPath = trackFixtureRepo(
      await mkdtemp(path.join(os.tmpdir(), "agent-loop-otel-env-"))
    );

    const config = await loadConfig({
      repo: repoPath,
      otelEnabled: true,
      otelEndpoint: "http://cli:4318"
    });

    expect(config.otel.enabled).toBe(true);
    expect(config.otel.service_name).toBe("agent-loop-env");
    expect(config.otel.endpoint).toBe("http://cli:4318");
    expect(config.otel.protocol).toBe("grpc");
  });
});

function snapshotOtelEnv(): Record<string, string | undefined> {
  return {
    AGENT_LOOP_OTEL: process.env.AGENT_LOOP_OTEL,
    OTEL_SDK_DISABLED: process.env.OTEL_SDK_DISABLED,
    OTEL_SERVICE_NAME: process.env.OTEL_SERVICE_NAME,
    OTEL_EXPORTER_OTLP_ENDPOINT: process.env.OTEL_EXPORTER_OTLP_ENDPOINT,
    OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT,
    OTEL_EXPORTER_OTLP_PROTOCOL: process.env.OTEL_EXPORTER_OTLP_PROTOCOL,
    OTEL_EXPORTER_OTLP_TRACES_PROTOCOL: process.env.OTEL_EXPORTER_OTLP_TRACES_PROTOCOL
  };
}

function restoreOtelEnv(snapshot: Record<string, string | undefined>): void {
  for (const [key, value] of Object.entries(snapshot)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
}

function readRequestBody(request: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("error", reject);
    request.on("end", () => resolve(Buffer.concat(chunks)));
  });
}

function listen(server: ReturnType<typeof createServer>): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
}

function close(server: ReturnType<typeof createServer>): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => {
      if (error) {
        reject(error);
      } else {
        resolve();
      }
    });
  });
}
