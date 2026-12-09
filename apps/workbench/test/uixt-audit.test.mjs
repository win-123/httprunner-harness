import test from "node:test";
import assert from "node:assert/strict";
import { classifyUixtRisk, createUixtAuditRecord, finalizeUixtAudit } from "../src/uixt-audit.mjs";

test("classifies read-only and ordinary interaction tools", () => {
  assert.equal(classifyUixtRisk("list_available_devices"), "read_only");
  assert.equal(classifyUixtRisk("get_device_info"), "read_only");
  assert.equal(classifyUixtRisk("tap"), "normal");
  assert.equal(classifyUixtRisk("swipe_screen"), "normal");
});

test("requires confirmation for destructive, sensitive and unknown tools", () => {
  for (const name of ["reset_device", "delete_file", "grant_permission", "unknown_action"]) {
    assert.equal(classifyUixtRisk(name), "high");
  }
  assert.equal(classifyUixtRisk("execute", "This action is irreversible"), "high");
});

test("records immutable operation identity and before/after connection context", () => {
  const record = createUixtAuditRecord({
    operationId: "operation-1", toolName: "tap", riskLevel: "normal",
    device: { platform: "android", serial: "device-1", deviceUUID: "secret-uuid" },
    arguments: { x: 1 }, connection: { mcpGeneration: 2, deviceListStale: false },
    requestedAt: "2026-12-09T00:00:00.000Z",
  });
  assert.deepEqual(record.device, { platform: "android", serial: "device-1" });
  const finished = finalizeUixtAudit(record, {
    outcome: "succeeded", connection: { mcpGeneration: 2, deviceListStale: false },
    finishedAt: "2026-12-09T00:00:01.000Z",
  });
  assert.equal(finished.before.mcpGeneration, 2);
  assert.equal(finished.after.mcpGeneration, 2);
  assert.equal(finished.outcome, "succeeded");
});
