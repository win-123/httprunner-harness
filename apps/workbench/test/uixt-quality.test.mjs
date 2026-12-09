import test from "node:test";
import assert from "node:assert/strict";
import { summarizeUixtQuality } from "../src/uixt-quality.mjs";

test("summarizes UIXT success, failure categories, durations and devices", () => {
  const quality = summarizeUixtQuality([
    { kind: "uixt", finishedAt: "2026-01-01", status: "succeeded", durationMs: 100, device: { platform: "android", serial: "A" } },
    { kind: "uixt", finishedAt: "2026-01-02", status: "failed", durationMs: 300, device: { platform: "android", serial: "A" }, uixt: { failureCategory: "timeout" } },
    { kind: "uixt", finishedAt: "2026-01-03", status: "failed", durationMs: null, device: { platform: "ios", serial: "B" }, uixt: { failureCategory: "device_disconnected" } },
    { kind: "httprunner", finishedAt: "2026-01-04", status: "failed", durationMs: 999 },
    { kind: "uixt", status: "running", durationMs: 10 },
  ]);
  assert.equal(quality.total, 3);
  assert.equal(quality.successful, 1);
  assert.equal(quality.failed, 2);
  assert.equal(quality.successRate, 33.3);
  assert.equal(quality.averageDurationMs, 200);
  assert.equal(quality.failureCategories.timeout, 1);
  assert.equal(quality.failureCategories.device_disconnected, 1);
  assert.equal(quality.devices[0].serial, "A");
  assert.equal(quality.devices[0].total, 2);
});

test("counts UIXT operations that need device-side verification", () => {
  const quality = summarizeUixtQuality([
    { kind: "uixt", finishedAt: "now", status: "failed", uixt: { verification: { status: "verification_required" } } },
    { kind: "uixt", finishedAt: "now", status: "failed", uixt: { verification: { status: "confirmed_succeeded" } } },
    { kind: "uixt", finishedAt: "now", status: "failed", uixt: { verification: { status: "confirmed_not_applied" } } },
    { kind: "uixt", finishedAt: "now", status: "failed", uixt: { verification: { status: "unresolved" } } },
  ]);
  assert.equal(quality.verificationRequired, 2);
  assert.equal(quality.verifiedSucceeded, 1);
  assert.equal(quality.verifiedNotApplied, 1);
});
test("returns null rates and durations for empty or incomplete history", () => {
  const quality = summarizeUixtQuality([{ kind: "uixt", finishedAt: "2026-01-01", status: "interrupted" }]);
  assert.equal(quality.total, 1);
  assert.equal(quality.successRate, null);
  assert.equal(quality.averageDurationMs, null);
  assert.equal(quality.failureCategories.unknown, 0);
  assert.deepEqual(quality.devices, []);
});
