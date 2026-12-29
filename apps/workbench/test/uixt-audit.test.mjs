import test from "node:test";
import assert from "node:assert/strict";
import { applyUixtHistoryPersistenceFailure, classifyUixtRisk, createUixtAuditRecord, finalizeUixtAudit, getUixtAuditOutcome, persistUixtRunHistory, createUixtVerificationSnapshot, requiresUixtRiskConfirmation } from "../src/uixt-audit.mjs";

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

test("strict UIXT history persistence rolls back an unstarted operation when the intent snapshot fails", async () => {
  const failure = new Error("disk full");
  let rolledBack = false;
  await assert.rejects(
    persistUixtRunHistory(async () => { throw failure; }, [{ id: "operation-rollback" }], () => { rolledBack = true; }),
    error => error === failure,
  );
  assert.equal(rolledBack, true);
});

test("strict UIXT history persistence rejects a terminal snapshot failure instead of reporting it durable", async () => {
  const failure = new Error("disk full while writing terminal audit");
  await assert.rejects(
    persistUixtRunHistory(async () => { throw failure; }, [{ id: "operation-terminal" }]),
    error => error === failure,
  );
});

test("strict UIXT history persistence does not roll back after a successful intent snapshot", async () => {
  let rolledBack = false;
  await persistUixtRunHistory(async () => {}, [{ id: "operation-committed" }], () => { rolledBack = true; });
  assert.equal(rolledBack, false);
});

test("strict UIXT history persistence resolves only after the snapshot is saved", async () => {
  let saved;
  const result = await persistUixtRunHistory(async snapshot => { saved = snapshot; }, [{ id: "operation-2" }]);
  assert.deepEqual(saved, [{ id: "operation-2" }]);
  assert.deepEqual(result, { persisted: true });
});

test("redacts sensitive nested arguments and connection fields at the audit boundary", () => {
  const record = createUixtAuditRecord({
    operationId: "operation-secret", toolName: "tap", riskLevel: "normal",
    arguments: {
      username: "tester",
      password: "top-secret",
      nested: [{ authorization: "Bearer abc123", note: "token=inline-secret" }],
    },
    connection: { state: "ready", credentials: { api_key: "key-value" } },
  });
  assert.equal(record.arguments.username, "tester");
  assert.equal(record.arguments.password, "[REDACTED]");
  assert.equal(record.arguments.nested[0].authorization, "[REDACTED]");
  assert.equal(record.arguments.nested[0].note, "token=[REDACTED]");
  assert.equal(record.before.credentials, "[REDACTED]");
  const finalized = finalizeUixtAudit(record, {
    outcome: "succeeded",
    connection: { state: "ready", private_key: "private-value" },
  });
  assert.equal(finalized.after.private_key, "[REDACTED]");
});

test("rejects malformed audit records and invalid terminal states", () => {
  assert.throws(() => createUixtAuditRecord({ toolName: "tap", riskLevel: "normal" }), /operationId/);
  assert.throws(() => createUixtAuditRecord({ operationId: "op", toolName: "tap", riskLevel: "unknown" }), /riskLevel/);
  assert.throws(() => createUixtAuditRecord({ operationId: "op", toolName: "tap", riskLevel: "normal", requestedAt: "not-a-date" }), /requestedAt/);
  const record = createUixtAuditRecord({ operationId: "op", toolName: "tap", riskLevel: "normal" });
  assert.throws(() => finalizeUixtAudit(record, { outcome: "running" }), /outcome/);
  assert.throws(() => finalizeUixtAudit(null, { outcome: "failed" }), /record/);
});

test("preserves frozen storage errors when annotating a persistence failure", async () => {
  const failure = Object.freeze(new Error("read-only filesystem"));
  await assert.rejects(
    persistUixtRunHistory(async () => { throw failure; }, []),
    error => error === failure,
  );
});

test("builds a durable verification candidate without mutating live run history", async () => {
  const original = { id: "operation-verify", kind: "uixt", uixt: { outcomeAssessment: { requiresVerification: true } } };
  const unrelated = { id: "operation-other", status: "succeeded" };
  const verification = { decision: "confirmed_succeeded", note: "Checked device." };
  const candidate = createUixtVerificationSnapshot([original, unrelated], original.id, verification);
  assert.notEqual(candidate, null);
  assert.notEqual(candidate[0], original);
  assert.notEqual(candidate[0].uixt, original.uixt);
  assert.deepEqual(candidate[0].uixt.verification, verification);
  assert.equal(original.uixt.verification, undefined);
  assert.equal(candidate[1], unrelated);
  assert.equal(createUixtVerificationSnapshot([original], "missing", verification), null);
});


test("downgrades a UIXT operation to verification-required when terminal history cannot be saved", () => {
  const audit = createUixtAuditRecord({
    operationId: "operation-persist-failure",
    toolName: "tap",
    riskLevel: "normal",
    connection: { mcpState: "ready", mcpProcessGeneration: 3 },
  });
  const run = {
    id: "operation-persist-failure",
    startedAt: "2026-12-29T10:00:00.000Z",
    status: "succeeded",
    uixt: { audit, result: { content: [{ type: "text", text: "tap completed" }] } },
  };
  const error = new Error("disk full");
  const assessment = applyUixtHistoryPersistenceFailure(run, error, { finishedAt: "2026-12-29T10:00:01.000Z" });
  assert.equal(run.status, "failed");
  assert.equal(run.uixt.failureCategory, "history_persistence");
  assert.equal(run.uixt.outcomeAssessment.requiresVerification, true);
  assert.equal(run.uixt.verification.status, "verification_required");
  assert.equal(run.uixt.audit.outcome, "verification_required");
  assert.equal(run.uixt.result.content[0].text, "tap completed", "the returned MCP result must remain available");
  assert.equal(run.uixt.historyPersistenceError, "disk full");
  assert.equal(error.uixtOutcomeAssessment, assessment);
  assert.equal(run.finishedAt, "2026-12-29T10:00:01.000Z");
});

test("does not erase an original UIXT operation error when the fallback history write also fails", () => {
  const run = {
    id: "operation-double-failure",
    startedAt: "2026-12-29T10:00:00.000Z",
    status: "failed",
    uixt: { error: "MCP call timed out" },
  };
  applyUixtHistoryPersistenceFailure(run, new Error("disk full"), { finishedAt: "2026-12-29T10:00:02.000Z" });
  assert.equal(run.uixt.error, "MCP call timed out");
  assert.equal(run.uixt.historyPersistenceError, "disk full");
  assert.equal(run.uixt.outcomeAssessment.requiresVerification, true);
});
