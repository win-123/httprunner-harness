import test from "node:test";
import assert from "node:assert/strict";
import { queryUixtAuditRecords, renderUixtAuditCsv } from "../src/uixt-audit-query.mjs";

const runs = [
  { id: "1", kind: "uixt", status: "succeeded", startedAt: "2026-12-09T10:00:00.000Z", uixt: { audit: {
    operationId: "op-1", requestId: "req-000001", action: "tap", riskLevel: "normal",
    outcome: "succeeded", requestedAt: "2026-12-09T10:00:00.000Z",
    device: { platform: "android", serial: "device-01" }, arguments: { x: 10 }, before: { state: "ready" }, after: { state: "ready" },
  } } },
  { id: "2", kind: "uixt", status: "failed", startedAt: "2026-12-09T11:00:00.000Z", uixt: { audit: {
    operationId: "op-2", action: "reset_device", riskLevel: "high", outcome: "failed",
    requestedAt: "2026-12-09T11:00:00.000Z", device: { platform: "ios", serial: "phone-02" },
  } } },
  { id: "3", kind: "command", status: "succeeded", startedAt: "2026-12-09T12:00:00.000Z" },
];

test("lists only UIXT audit records newest first with stable fallbacks", () => {
  const result = queryUixtAuditRecords(runs);
  assert.equal(result.total, 2);
  assert.equal(result.records[0].operationId, "op-2");
  assert.equal(result.records[1].operationId, "op-1");
  assert.equal(result.records[0].finishedAt, null);
});

test("filters audit records by date, tool, risk, outcome and device serial", () => {
  assert.equal(queryUixtAuditRecords(runs, { tool: "reset" }).total, 1);
  assert.equal(queryUixtAuditRecords(runs, { risk: "high" }).records[0].operationId, "op-2");
  assert.equal(queryUixtAuditRecords(runs, { outcome: "succeeded", serial: "device" }).total, 1);
  assert.equal(queryUixtAuditRecords(runs, { from: "2026-12-09T10:30:00Z" }).total, 1);
  assert.equal(queryUixtAuditRecords(runs, { to: "2026-12-09T10:30:00Z" }).total, 1);
});

test("paginates with bounded limits and offsets", () => {
  const page = queryUixtAuditRecords(runs, { limit: 1, offset: 1 });
  assert.equal(page.total, 2);
  assert.equal(page.records.length, 1);
  assert.equal(page.records[0].operationId, "op-1");
  assert.throws(() => queryUixtAuditRecords(runs, { limit: 5001 }), /limit/);
  assert.throws(() => queryUixtAuditRecords(runs, { offset: -1 }), /offset/);
});

test("rejects malformed or inverted date ranges", () => {
  assert.throws(() => queryUixtAuditRecords(runs, { from: "yesterday-ish" }), /valid ISO date/);
  assert.throws(() => queryUixtAuditRecords(runs, { from: "2026-12-10", to: "2026-12-09" }), /earlier/);
});

test("exports quoted CSV and neutralizes spreadsheet formulas", () => {
  const csv = renderUixtAuditCsv([{
    operationId: "=HYPERLINK(\"https://example.invalid\")",
    action: "tap,screen",
    arguments: { note: "a\"b" },
    device: { platform: "android", serial: "+cmd" },
  }]);
  assert.match(csv, /'=HYPERLINK/);
  assert.match(csv, /"tap,screen"/);
  assert.ok(csv.includes('""note""'));
  assert.ok(csv.includes('"\'+cmd"'));
  assert.ok(csv.endsWith("\r\n"));
});


test("validates ISO date input types and rejects impossible calendar dates", () => {
  assert.throws(() => queryUixtAuditRecords(runs, { from: 123 }), /valid ISO date/);
  assert.throws(() => queryUixtAuditRecords(runs, { from: "2026-02-30" }), /valid ISO date/);
  assert.throws(() => queryUixtAuditRecords(runs, { to: "Dec 9, 2026" }), /valid ISO date/);
  assert.equal(queryUixtAuditRecords(runs, { from: "2026-12-09" }).total, 2);
  assert.equal(queryUixtAuditRecords(runs, { to: "2026-12-09T10:00:00.000Z" }).total, 1);
});

test("orders equal-timestamp audit records deterministically by operation ID", () => {
  const sameTime = [
    { id: "z", kind: "uixt", startedAt: "2026-12-09T10:00:00.000Z", uixt: { audit: { operationId: "op-z", requestedAt: "2026-12-09T10:00:00.000Z" } } },
    { id: "a", kind: "uixt", startedAt: "2026-12-09T10:00:00.000Z", uixt: { audit: { operationId: "op-a", requestedAt: "2026-12-09T10:00:00.000Z" } } },
  ];
  assert.deepEqual(queryUixtAuditRecords(sameTime).records.map(item => item.operationId), ["op-a", "op-z"]);
  assert.deepEqual(queryUixtAuditRecords([...sameTime].reverse()).records.map(item => item.operationId), ["op-a", "op-z"]);
});

test("keeps sparse audit records queryable with explicit stable fallback values", () => {
  const result = queryUixtAuditRecords([
    { id: "sparse-operation", kind: "uixt", uixt: { audit: {} } },
    { id: "invalid-audit", kind: "uixt", uixt: { audit: "not-an-object" } },
    { id: "other-kind", kind: "command", uixt: { audit: { operationId: "ignored" } } },
  ]);
  assert.equal(result.total, 1);
  assert.equal(result.records[0].operationId, "sparse-operation");
  assert.equal(result.records[0].action, null);
  assert.equal(result.records[0].requestedAt, null);
  assert.equal(result.records[0].finishedAt, null);
  assert.equal(result.records[0].outcome, "running");
});

test("redacts legacy audit payloads again at query and CSV export boundaries", () => {
  const legacyRuns = [{
    id: "legacy", kind: "uixt", status: "succeeded",
    uixt: { audit: {
      operationId: "legacy-op", action: "tap", outcome: "succeeded",
      requestedAt: "2026-12-09T10:00:00.000Z",
      arguments: { password: "old-password", nested: [{ note: "token=old-token" }] },
      before: { credentials: { api_key: "old-key" } },
    } },
  }];
  const result = queryUixtAuditRecords(legacyRuns);
  assert.equal(result.records[0].arguments.password, "[REDACTED]");
  assert.equal(result.records[0].arguments.nested[0].note, "token=[REDACTED]");
  assert.equal(result.records[0].before.credentials, "[REDACTED]");
  const csv = renderUixtAuditCsv([{
    operationId: "legacy-csv",
    arguments: { password: "csv-password", note: "secret=csv-secret" },
  }]);
  assert.ok(!csv.includes("csv-password"));
  assert.ok(!csv.includes("csv-secret"));
  assert.ok(csv.includes("[REDACTED]"));
});

test("ignores array-shaped malformed audit records and tolerates non-array run input", () => {
  const result = queryUixtAuditRecords([
    { id: "array-audit", kind: "uixt", uixt: { audit: [] } },
    { id: "object-audit", kind: "uixt", uixt: { audit: {} } },
  ]);
  assert.equal(result.total, 1);
  assert.equal(queryUixtAuditRecords({ malformed: true }).total, 0);
});


test("joins historical workflow verification to its operation audit record", () => {
  const workflowRuns = [{
    id: "workflow-operation",
    kind: "uixt",
    status: "succeeded",
    startedAt: "2026-12-29T10:00:00.000Z",
    uixt: { audit: {
      operationId: "workflow-operation",
      action: "tap",
      riskLevel: "normal",
      outcome: "succeeded",
      requestedAt: "2026-12-29T10:00:00.000Z",
      before: { workflowId: "wf-1", workflowStepId: "step-1" },
    } },
  }];
  const workflows = [{
    id: "wf-1",
    status: "interrupted",
    steps: [
      {
        id: "step-1",
        status: "succeeded",
        verification: {
          decision: "confirmed_succeeded",
          note: "Observed completed state.",
          verifiedAt: "2026-12-29T10:05:00.000Z",
        },
      },
      {
        id: "step-2",
        status: "pending",
      },
    ],
  }];

  const result = queryUixtAuditRecords(workflowRuns, { workflows });
  assert.equal(result.total, 1);
  assert.equal(result.records[0].workflowId, "wf-1");
  assert.equal(result.records[0].workflowStepId, "step-1");
  assert.equal(result.records[0].workflowStepStatus, "succeeded");
  assert.deepEqual(result.records[0].verification, {
    decision: "confirmed_succeeded",
    note: "Observed completed state.",
    verifiedAt: "2026-12-29T10:05:00.000Z",
  });

  const csv = renderUixtAuditCsv(result.records);
  assert.match(csv, /workflowStepId/);
  assert.match(csv, /confirmed_succeeded/);
  assert.match(csv, /Observed completed state/);
});

test("does not attach a verification from a different workflow or step", () => {
  const workflowRuns = [{
    id: "operation-unmatched",
    kind: "uixt",
    uixt: { audit: { operationId: "operation-unmatched", before: { workflowId: "wf-1", workflowStepId: "step-9" } } },
  }];
  const workflows = [{
    id: "wf-1",
    status: "interrupted",
    steps: [{ id: "step-1", status: "succeeded", verification: { decision: "confirmed_succeeded", note: "other step" } }],
  }];
  const [record] = queryUixtAuditRecords(workflowRuns, { workflows }).records;
  assert.equal(record.verification, null);
  assert.equal(record.workflowStepStatus, null);
});
