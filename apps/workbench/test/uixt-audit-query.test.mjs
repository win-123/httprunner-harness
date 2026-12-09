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
  assert.ok(csv.includes('a\\\"""b'));
  assert.ok(csv.includes('"\'+cmd"'));
  assert.ok(csv.endsWith("\r\n"));
});
