import test from "node:test";
import assert from "node:assert/strict";
import { classifyUixtRisk, createUixtAuditRecord, finalizeUixtAudit, getUixtAuditOutcome, persistUixtRunHistory, requiresUixtRiskConfirmation } from "../src/uixt-audit.mjs";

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
  assert.equal(classifyUixtRisk("list_records", "This action is destructive"), "high");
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

test("requires explicit confirmation for high-risk tools", () => {
  assert.equal(requiresUixtRiskConfirmation("tap", "", false), false);
  assert.equal(requiresUixtRiskConfirmation("list_available_devices", "", false), false);
  assert.equal(requiresUixtRiskConfirmation("reset_device", "", false), true);
  assert.equal(requiresUixtRiskConfirmation("reset_device", "", true), false);
  assert.equal(requiresUixtRiskConfirmation("run_action", "irreversible action", false), true);
});


test("records uncertain device outcomes as verification_required in the audit trail", () => {
  assert.equal(getUixtAuditOutcome({ requiresVerification: true }), "verification_required");
  assert.equal(getUixtAuditOutcome({ requiresVerification: false }), "failed");
  assert.equal(getUixtAuditOutcome(null), "failed");
});


test("strict UIXT history persistence propagates write failures without swallowing them", async () => {
  const failure = new Error("disk full");
  await assert.rejects(
    persistUixtRunHistory(async () => { throw failure; }, [{ id: "operation-1" }]),
    error => error === failure && error.runHistoryPersistenceFailure === true,
  );
});

test("strict UIXT history persistence resolves only after the snapshot is saved", async () => {
  let saved;
  const result = await persistUixtRunHistory(async snapshot => { saved = snapshot; }, [{ id: "operation-2" }]);
  assert.deepEqual(saved, [{ id: "operation-2" }]);
  assert.deepEqual(result, { persisted: true });
});
