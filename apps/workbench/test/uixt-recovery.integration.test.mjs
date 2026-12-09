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
    await writeFile(path.join(dataDir, "run-history.json"), JSON.stringify({
      version: 1,
      runs: [{
        id: "d9e5c28b-9e50-4f91-9d9c-5d4cae5b6f62",
        command: "uixt:tap",
        kind: "uixt",
        status: "succeeded",
        toolName: "tap",
        device: { platform: "android", serial: "emulator-recovery-01" },
        startedAt: "2026-12-08T10:01:00.000Z",
        finishedAt: "2026-12-08T10:01:01.000Z",
        uixt: {
          audit: {
            operationId: "d9e5c28b-9e50-4f91-9d9c-5d4cae5b6f62",
            action: "tap",
            riskLevel: "normal",
            outcome: "succeeded",
            device: { platform: "android", serial: "emulator-recovery-01" },
            requestedAt: "2026-12-08T10:01:00.000Z",
            finishedAt: "2026-12-08T10:01:01.000Z",
            arguments: { accessToken: "legacy-audit-access-token", label: "preserved" },
            before: { sessionId, workflowId: null, workflowStepId: null },
            after: { sessionId, authorization: "Bearer legacy-audit-authorization" },
          },
          result: { nested: { refreshToken: "legacy-result-refresh-token", state: "ready" } },
        },
      }],
    }), { mode: 0o600 });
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
      import { readFile } from "node:fs/promises";
      import assert from "node:assert/strict";
      import { listen, shutdown, sanitizeUixtData } from "./apps/workbench/src/server.mjs";
      const dataDir = process.env.HTTPRUNNER_HARNESS_DATA_DIR;
      const server = listen({ port: 0, host: "127.0.0.1" });
      await new Promise((resolve, reject) => {
        server.once("listening", resolve);
        server.once("error", reject);
      });
      const origin = "http://127.0.0.1:" + server.address().port;
      try {
        const sensitiveInput = {
          password: "plain-password",
          nested: {
            privateKey: "private-key-value",
            private_key: "private-key-underscore",
            passphrase: "passphrase-value",
            accessKey: "access-key-value",
            signing_key: "signing-key-value",
            encryptionKey: "encryption-key-value",
            api_key: "api-key-value",
            authorization: "Bearer authorization-value",
            safeLabel: "preserved",
          },
          entries: [{ refreshToken: "refresh-token-value", cookie: "session-cookie-value" }],
        };
        const sanitized = sanitizeUixtData(sensitiveInput);
        assert.equal(sanitized.password, "[REDACTED]");
        for (const key of ["privateKey", "private_key", "passphrase", "accessKey", "signing_key", "encryptionKey", "api_key", "authorization"]) {
          assert.equal(sanitized.nested[key], "[REDACTED]", key);
        }
        assert.equal(sanitized.entries[0].refreshToken, "[REDACTED]");
        assert.equal(sanitized.entries[0].cookie, "[REDACTED]");
        assert.equal(sanitized.nested.safeLabel, "preserved");
        assert.equal(sensitiveInput.nested.privateKey, "private-key-value");
        assert.equal(JSON.stringify(sanitized).includes("private-key-value"), false);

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
        assert.deepEqual(timeline.events.map(event => event.type), ["session-opened", "uixt-operation", "application-restarted"]);
        const operationEvent = timeline.events.find(event => event.kind === "operation");
        assert.equal(operationEvent.details.action, "tap");
        assert.equal(operationEvent.details.outcome, "succeeded");
        assert.equal(operationEvent.details.operationId, "d9e5c28b-9e50-4f91-9d9c-5d4cae5b6f62");
        assert.equal(timeline.events.at(-1).details.reason, "application-restarted");

        const historyRecoveryResponse = await fetch(origin + "/api/history/recovery");
        assert.equal(historyRecoveryResponse.status, 200);
        const historyRecovery = await historyRecoveryResponse.json();
        assert.equal(historyRecovery.status, "primary");
        assert.equal(historyRecovery.dataLoss, false);

        const workbenchResponse = await fetch(origin + "/");
        assert.equal(workbenchResponse.status, 200);
        const workbenchHtml = await workbenchResponse.text();
        assert.match(workbenchHtml, /UIXT 恢复与关联诊断/);
        assert.match(workbenchHtml, /uixtRecoverySummary/);
        assert.match(workbenchHtml, /UIXT 审计记录导出/);
        assert.match(workbenchHtml, /uixtAuditExport/);
        assert.match(workbenchHtml, /uixtAuditFrom/);

        const diagnosticsResponse = await fetch(origin + "/api/mcp/uixt/recovery-diagnostics");
        assert.equal(diagnosticsResponse.status, 200);
        const diagnostics = await diagnosticsResponse.json();
        assert.equal(diagnostics.readOnly, true);
        assert.equal(diagnostics.automaticReplay, false);
        assert.equal(diagnostics.summary.operations, 1);
        assert.equal(diagnostics.summary.workflows, 1);
        assert.equal(diagnostics.summary.sessions, 1);
        assert.ok(diagnostics.issues.some(issue => issue.code === "workflow-step-uncertain"
          && issue.workflowStepId === "step-1"));
        const auditResponse = await fetch(origin + "/api/mcp/uixt/audit?tool=tap&limit=10");
        assert.equal(auditResponse.status, 200);
        const auditPayload = await auditResponse.json();
        assert.equal(auditPayload.total, 1);
        assert.equal(auditPayload.records[0].action, "tap");
        assert.equal(auditPayload.records[0].riskLevel, "normal");
        assert.equal(auditPayload.records[0].device.serial, "emulator-recovery-01");
        assert.equal(auditPayload.records[0].arguments.accessToken, "[REDACTED]");
        assert.equal(auditPayload.records[0].arguments.label, "preserved");
        assert.equal(auditPayload.records[0].after.authorization, "[REDACTED]");
        const recoveredRunResponse = await fetch(origin + "/api/runs/d9e5c28b-9e50-4f91-9d9c-5d4cae5b6f62");
        assert.equal(recoveredRunResponse.status, 200);
        const recoveredRun = await recoveredRunResponse.json();
        assert.equal(recoveredRun.uixt.result.nested.refreshToken, "[REDACTED]");
        assert.equal(recoveredRun.uixt.result.nested.state, "ready");
        const persistedHistory = JSON.parse(await readFile(path.join(dataDir, "run-history.json"), "utf8"));
        const persistedAudit = persistedHistory.runs[0].uixt.audit;
        assert.equal(persistedAudit.arguments.accessToken, "[REDACTED]");
        assert.equal(persistedAudit.after.authorization, "[REDACTED]");
        assert.equal(JSON.stringify(persistedHistory).includes("legacy-audit-access-token"), false);
        assert.equal(JSON.stringify(persistedHistory).includes("legacy-result-refresh-token"), false);
        const filteredAuditResponse = await fetch(origin + "/api/mcp/uixt/audit?risk=normal&outcome=succeeded&serial=recovery-01");
        assert.equal(filteredAuditResponse.status, 200);
        const filteredAudit = await filteredAuditResponse.json();
        assert.equal(filteredAudit.total, 1);
        assert.equal(filteredAudit.records[0].operationId, "d9e5c28b-9e50-4f91-9d9c-5d4cae5b6f62");
        const invalidAuditResponse = await fetch(origin + "/api/mcp/uixt/audit?from=not-a-date");
        assert.equal(invalidAuditResponse.status, 400);
        const invertedAuditResponse = await fetch(origin + "/api/mcp/uixt/audit?from=2026-12-10&to=2026-12-09");
        assert.equal(invertedAuditResponse.status, 400);
        const invalidLimitResponse = await fetch(origin + "/api/mcp/uixt/audit?limit=5001");
        assert.equal(invalidLimitResponse.status, 400);


        const auditCsvResponse = await fetch(origin + "/api/mcp/uixt/audit.csv?tool=tap");
        assert.equal(auditCsvResponse.status, 200);
        assert.match(auditCsvResponse.headers.get("content-type"), /text\\/csv/);
        assert.match(auditCsvResponse.headers.get("content-disposition"), /httprunner-harness-uixt-audit\\.csv/);
        assert.equal(auditCsvResponse.headers.get("cache-control"), "no-store");
        assert.equal(auditCsvResponse.headers.get("x-content-type-options"), "nosniff");

        assert.match(await auditCsvResponse.text(), /"tap"/);
        const filteredAuditCsvResponse = await fetch(origin
          + "/api/mcp/uixt/audit.csv?risk=normal&outcome=succeeded&serial=recovery-01");
        assert.equal(filteredAuditCsvResponse.status, 200);
        const filteredAuditCsv = await filteredAuditCsvResponse.text();
        assert.match(filteredAuditCsv, /"d9e5c28b-9e50-4f91-9d9c-5d4cae5b6f62"/);
        assert.match(filteredAuditCsv, /"emulator-recovery-01"/);
        const emptyAuditCsvResponse = await fetch(origin + "/api/mcp/uixt/audit.csv?tool=does-not-exist");
        assert.equal(emptyAuditCsvResponse.status, 200);
        const emptyAuditCsv = await emptyAuditCsvResponse.text();
        assert.equal(emptyAuditCsv.trim().split(String.fromCharCode(13, 10)).length, 1);



        const workflowResponse = await fetch(origin + "/api/mcp/uixt/workflows");
        assert.equal(workflowResponse.status, 200);
        const workflowPayload = await workflowResponse.json();
        const recoveredWorkflow = workflowPayload.workflows.find(item => item.id === "c8d4b17a-8d37-4f80-8c8d-4c3b9e4a5f61");
        assert.equal(recoveredWorkflow.status, "interrupted");
        assert.equal(recoveredWorkflow.steps[0].status, "verification_required");
        assert.match(recoveredWorkflow.error, /核实正在执行步骤/);

        const verificationResponse = await fetch(origin + "/api/mcp/uixt/workflows/c8d4b17a-8d37-4f80-8c8d-4c3b9e4a5f61/steps/step-1/verification", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ decision: "confirmed_succeeded", note: "Checked the device manually after restart." }),
        });
        assert.equal(verificationResponse.status, 200);
        const verificationPayload = await verificationResponse.json();
        assert.equal(verificationPayload.workflow.steps[0].status, "succeeded");
        assert.equal(verificationPayload.workflow.steps[0].verification.decision, "confirmed_succeeded");

        const duplicateVerification = await fetch(origin + "/api/mcp/uixt/workflows/c8d4b17a-8d37-4f80-8c8d-4c3b9e4a5f61/steps/step-1/verification", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ decision: "confirmed_not_applied" }),
        });
        assert.equal(duplicateVerification.status, 409);

        const recoverWithoutFreshMcp = await fetch(origin + "/api/mcp/uixt/workflows/c8d4b17a-8d37-4f80-8c8d-4c3b9e4a5f61/recover", { method: "POST" });
        assert.equal(recoverWithoutFreshMcp.status, 409);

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
