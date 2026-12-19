import assert from "node:assert/strict";
import test from "node:test";
import { createAgentApprovalBroker } from "./agent-approval-broker.mjs";

test("sanitizes approval metadata and resolves a matching one-time decision", async () => {
  let approval;
  const broker = createAgentApprovalBroker({ sendToRenderer: value => { approval = value; } });
  const result = broker.request({ toolName: "shell\ncommand", reason: "needs\naccess" });
  assert.equal(approval.toolName, "shell command");
  assert.equal(approval.reason, "needs access");
  assert.equal(broker.respond(approval.id, "allowed-once"), true);
  assert.deepEqual(await result, { outcome: "allowed-once" });
  assert.equal(broker.respond(approval.id, "allowed-once"), false);
});

test("defaults to rejection when the window closes or event delivery fails", async () => {
  const broker = createAgentApprovalBroker({ sendToRenderer: () => {} });
  const result = broker.request({});
  broker.rejectAll();
  assert.deepEqual(await result, { outcome: "rejected" });
  const unavailable = createAgentApprovalBroker({ sendToRenderer: () => { throw new Error("closed"); } });
  assert.deepEqual(await unavailable.request({}), { outcome: "rejected" });
});

test("rejects invalid timeout and approval outcomes", async () => {
  assert.throws(() => createAgentApprovalBroker({ sendToRenderer: () => {}, timeoutMs: 10 }), /timeout/);
  let approval;
  const broker = createAgentApprovalBroker({ sendToRenderer: value => { approval = value; } });
  const result = broker.request({});
  assert.equal(broker.respond(approval.id, "allow-all"), false);
  assert.equal(broker.respond(approval.id, "rejected"), true);
  assert.deepEqual(await result, { outcome: "rejected" });
});

test("automatically rejects an approval that is not answered before its deadline", async () => {
  let approval;
  const broker = createAgentApprovalBroker({ sendToRenderer: value => { approval = value; }, timeoutMs: 1000 });
  const startedAt = Date.now();
  const result = await broker.request({ toolName: "long-running-tool" });
  assert.deepEqual(result, { outcome: "rejected" });
  assert.ok(Date.now() - startedAt >= 950);
  assert.equal(broker.getPendingCount(), 0);
  assert.equal(broker.respond(approval.id, "allowed-once"), false);
});
