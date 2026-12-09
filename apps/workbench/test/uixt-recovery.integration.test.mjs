import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

test("Workbench restart recovery closes persisted sessions and exposes the recovery timeline over HTTP", async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "uixt-workbench-recovery-"));
  try {
    const sessionId = "a7b3b17a-8d37-4f80-8c8d-4c3b9e4a5f60";
    await mkdir(dataDir, { recursive: true });
    await writeFile(path.join(dataDir, "uixt-workflow-history.json"), JSON.stringify({
      version: 1,
      workflows: [{
        id: "c8d4b17a-8d37-4f80-8c8d-4c3b9e4a5f61",
        name: "restart-recovery",
        status: "running",
        createdAt: "2026-12-08T10:00:00.000Z",
        steps: [{
          id: "step-1",
          toolName: "tap",
          status: "running",
          device: { platform: "android", serial: "emulator-recovery-01" },
          arguments: { x: 10, y: 20 },
        }],
      }],
    }), { mode: 0o600 });
    await writeFile(path.join(dataDir, "uixt-device-sessions.json"), JSON.stringify({
      version: 1,
      sessions: [{
        id: sessionId,
        device: { platform: "android", serial: "emulator-recovery-01" },
        status: "active",
        mcpProcessGeneration: 42,
        openedAt: "2026-12-08T10:00:00.000Z",
        closedAt: null,
        closeReason: null,
        events: [{
          id: "b7b3b17a-8d37-4f80-8c8d-4c3b9e4a5f60",
          type: "session-opened",
          at: "2026-12-08T10:00:00.000Z",
          details: { reason: "device-selected", mcpProcessGeneration: 42 },
        }],
      }],
    }), { mode: 0o600 });

    const script = `
      import assert from "node:assert/strict";
      import { listen, shutdown } from "./apps/workbench/src/server.mjs";
      const server = listen({ port: 0, host: "127.0.0.1" });
      await new Promise((resolve, reject) => {
        server.once("listening", resolve);
        server.once("error", reject);
      });
      const origin = "http://127.0.0.1:" + server.address().port;
      try {
        const listResponse = await fetch(origin + "/api/mcp/uixt/sessions?status=closed&serial=emulator-recovery-01");
        assert.equal(listResponse.status, 200);
        const list = await listResponse.json();
        assert.equal(list.total, 1);
        assert.equal(list.sessions[0].id, "${sessionId}");
        assert.equal(list.sessions[0].status, "closed");
        assert.equal(list.sessions[0].closeReason, "application-restarted");

        const detailResponse = await fetch(origin + "/api/mcp/uixt/sessions/${sessionId}");
        assert.equal(detailResponse.status, 200);
        const detail = await detailResponse.json();
        assert.equal(detail.session.mcpProcessGeneration, 42);

        const timelineResponse = await fetch(origin + "/api/mcp/uixt/sessions/${sessionId}/timeline");
        assert.equal(timelineResponse.status, 200);
        const timeline = await timelineResponse.json();
        assert.deepEqual(timeline.events.map(event => event.type), ["session-opened", "application-restarted"]);
        assert.equal(timeline.events.at(-1).details.reason, "application-restarted");

        const workflowResponse = await fetch(origin + "/api/mcp/uixt/workflows");
        assert.equal(workflowResponse.status, 200);
        const workflowPayload = await workflowResponse.json();
        const recoveredWorkflow = workflowPayload.workflows.find(item => item.id === "c8d4b17a-8d37-4f80-8c8d-4c3b9e4a5f61");
        assert.equal(recoveredWorkflow.status, "interrupted");
        assert.equal(recoveredWorkflow.steps[0].status, "verification_required");
        assert.match(recoveredWorkflow.error, /核实正在执行步骤/);

        const missingResponse = await fetch(origin + "/api/mcp/uixt/sessions/00000000-0000-4000-8000-000000000000");
        assert.equal(missingResponse.status, 404);
        const stopped = await shutdown();
        assert.equal(stopped.stopped, true);
        process.stdout.write("UIXT_RECOVERY_HTTP_OK");
      } catch (error) {
        await shutdown();
        throw error;
      }
    `;
    const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        HTTPRUNNER_HARNESS_DATA_DIR: dataDir,
        HTTPRUNNER_RUNTIME_MANIFEST_URL: "",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", chunk => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", chunk => { stderr += chunk; });
    const exitCode = await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("close", resolve);
    });
    assert.equal(exitCode, 0, stderr || stdout);
    assert.match(stdout, /UIXT_RECOVERY_HTTP_OK/);

    const persisted = JSON.parse(await readFile(path.join(dataDir, "uixt-device-sessions.json"), "utf8"));
    assert.equal(persisted.sessions[0].status, "closed");
    assert.equal(persisted.sessions[0].closeReason, "application-restarted");
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});
