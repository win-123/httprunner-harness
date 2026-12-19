import assert from "node:assert/strict";
import test from "node:test";
import { createHarnessApprovalRequestHandler } from "../src/harness-approval-broker.mjs";

const request = {
  sessionId: "session-1",
  toolName: "httprunner.run_testcase",
  callId: "call-7",
  reason: "Run testcase tests/smoke.yaml",
};

test("maps an explicit host approval to a one-shot SDK grant", async () => {
  const seen = [];
  const handler = createHarnessApprovalRequestHandler({
    requestApproval: async value => { seen.push(value); return true; },
  });
  assert.deepEqual(await handler("approval/request", request), { outcome: "allowed-once" });
  assert.deepEqual(seen, [{
    sessionId: "session-1",
    toolName: "httprunner.run_testcase",
    callId: "call-7",
    reason: "Run testcase tests/smoke.yaml",
    risk: "control",
  }]);
});

test("denies missing, false, and unexpected host decisions by default", async () => {
  for (const decision of [false, undefined, "approve", null]) {
    const handler = createHarnessApprovalRequestHandler({ requestApproval: async () => decision });
    assert.deepEqual(await handler("approval/request", request), { outcome: "rejected" });
  }
});

test("preserves an explicit host cancellation", async () => {
  const handler = createHarnessApprovalRequestHandler({ requestApproval: async () => "cancelled" });
  assert.deepEqual(await handler("approval/request", request), { outcome: "cancelled" });
});

test("rejects malformed requests before opening the host approval UI", async () => {
  let called = false;
  const handler = createHarnessApprovalRequestHandler({
    requestApproval: async () => { called = true; return true; },
  });
  await assert.rejects(handler("approval/request", { toolName: "httprunner.run_testcase" }), {
    code: "INVALID_HARNESS_APPROVAL_REQUEST",
  });
  assert.equal(called, false);
});

test("rejects unsupported server request methods", async () => {
  const handler = createHarnessApprovalRequestHandler({ requestApproval: async () => true });
  await assert.rejects(handler("unknown/request", request), { code: "UNSUPPORTED_HARNESS_REQUEST" });
});

test("only a literal boolean true grants approval; outcome-shaped values fail closed", async () => {
  for (const decision of [
    "allowed-once",
    { outcome: "allowed-once" },
    { approved: true },
    1,
    "true",
    "allow",
    "approved",
  ]) {
    const handler = createHarnessApprovalRequestHandler({ requestApproval: async () => decision });
    assert.deepEqual(
      await handler("approval/request", request),
      { outcome: "rejected" },
      "host adapter values must not be confused with the SDK wire outcome",
    );
  }
});

test("propagates host callback failures instead of converting them into approval", async () => {
  const handler = createHarnessApprovalRequestHandler({
    requestApproval: async () => { throw new Error("renderer disconnected"); },
  });
  await assert.rejects(
    handler("approval/request", request),
    /renderer disconnected/,
  );
});

test("maps an explicit host rejection without granting the operation", async () => {
  const handler = createHarnessApprovalRequestHandler({ requestApproval: async () => false });
  assert.deepEqual(await handler("approval/request", request), { outcome: "rejected" });
});

test("requires a host approval callback", () => {
  assert.throws(() => createHarnessApprovalRequestHandler(), /host approval request callback/);
});
