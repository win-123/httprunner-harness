import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import test from "node:test";
import { createAgentApprovalBroker } from "./agent-approval-broker.mjs";
import { createAgentSidecarSupervisor } from "./agent-sidecar-supervisor.mjs";

function createFakeChild() {
  const child = new EventEmitter();
  child.pid = 6789;
  child.exitCode = null;
  child.signalCode = null;
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.kill = () => true;
  child.respond = frame => child.stdout.write(JSON.stringify(frame) + "\n");
  child.close = () => {
    child.exitCode = 0;
    child.emit("close", 0, null);
  };
  child.stdin.on("data", chunk => {
    for (const line of chunk.toString().trim().split("\n").filter(Boolean)) {
      const frame = JSON.parse(line);
      if (frame.method === "initialize") {
        child.respond({ jsonrpc: "2.0", id: frame.id, result: { state: "ready" } });
      } else if (frame.method === "prompt") {
        child.respond({
          jsonrpc: "2.0", id: "sidecar-approval-1", method: "approval/request",
          params: { sessionId: frame.params.sessionId, toolName: "httprunner.run_testcase", reason: "Run the selected test case" },
        });
        child.promptRequestId = frame.id;
      } else if (frame.id === "sidecar-approval-1") {
        child.approvalOutcome = frame.result?.outcome;
        child.respond({ jsonrpc: "2.0", id: child.promptRequestId, result: { finalResponse: "tool decision received" } });
      } else if (frame.method === "close") {
        child.respond({ jsonrpc: "2.0", id: frame.id, result: { state: "closed" } });
        child.close();
      }
    }
  });
  return child;
}

for (const outcome of ["allowed-once", "rejected"]) {
  test("bridges a " + outcome + " decision from the desktop broker back to the sidecar", async () => {
    const child = createFakeChild();
    let rendererApproval;
    const broker = createAgentApprovalBroker({
      sendToRenderer: approval => { rendererApproval = approval; },
      timeoutMs: 5000,
    });
    const supervisor = createAgentSidecarSupervisor({
      resolveNodeRuntime: async () => ({ executable: "/managed/node", version: "24.22.3" }),
      sidecarEntrypoint: "/app/sidecar.mjs",
      spawnImpl: () => child,
      onApprovalRequest: params => broker.request(params),
    });
    await supervisor.start({ workspace: "/workspace", dshHome: "/data/dsh", provider: "deepseek-official", model: "deepseek-v4-flash" });
    const prompt = supervisor.prompt("run the selected case", "session-integration");
    for (let attempt = 0; attempt < 20 && !rendererApproval; attempt += 1) {
      await new Promise(resolve => setImmediate(resolve));
    }
    assert.ok(rendererApproval, "the renderer should receive the tool approval request");
    assert.equal(rendererApproval.toolName, "httprunner.run_testcase");
    assert.equal(rendererApproval.reason, "Run the selected test case");
    assert.equal(broker.respond(rendererApproval.id, outcome), true);
    assert.deepEqual(await prompt, { finalResponse: "tool decision received" });
    assert.equal(child.approvalOutcome, outcome);
    await supervisor.close();
  });
}

test("keeps concurrent tool approvals isolated when decisions arrive out of order", async () => {
  const child = new EventEmitter();
  child.pid = 6790;
  child.exitCode = null;
  child.signalCode = null;
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.kill = () => true;
  child.respond = frame => child.stdout.write(JSON.stringify(frame) + "\\n");
  child.outcomes = new Map();
  child.promptRequestId = null;
  child.stdin.on("data", chunk => {
    for (const line of chunk.toString().trim().split("\\n").filter(Boolean)) {
      const frame = JSON.parse(line);
      if (frame.method === "initialize") {
        child.respond({ jsonrpc: "2.0", id: frame.id, result: { state: "ready" } });
      } else if (frame.method === "prompt") {
        child.promptRequestId = frame.id;
        for (const [id, toolName] of [["approval-a", "httprunner.run_testcase"], ["approval-b", "httprunner.validate_testcase"]]) {
          child.respond({
            jsonrpc: "2.0", id, method: "approval/request",
            params: { sessionId: "parallel-session", toolName, reason: "Confirm " + toolName },
          });
        }
      } else if (frame.id === "approval-a" || frame.id === "approval-b") {
        child.outcomes.set(frame.id, frame.result?.outcome);
        if (child.outcomes.size === 2) {
          child.respond({ jsonrpc: "2.0", id: child.promptRequestId, result: { finalResponse: "both approvals resolved" } });
        }
      } else if (frame.method === "close") {
        child.respond({ jsonrpc: "2.0", id: frame.id, result: { state: "closed" } });
        child.exitCode = 0;
        child.emit("close", 0, null);
      }
    }
  });

  const rendererApprovals = [];
  const broker = createAgentApprovalBroker({
    sendToRenderer: approval => rendererApprovals.push(approval),
    timeoutMs: 5000,
  });
  const supervisor = createAgentSidecarSupervisor({
    resolveNodeRuntime: async () => ({ executable: "/managed/node", version: "24.22.3" }),
    sidecarEntrypoint: "/app/sidecar.mjs",
    spawnImpl: () => child,
    onApprovalRequest: params => broker.request(params),
  });
  await supervisor.start({ workspace: "/workspace", dshHome: "/data/dsh", provider: "deepseek-official", model: "deepseek-v4-flash" });
  const prompt = supervisor.prompt("run two operations", "parallel-session");
  for (let attempt = 0; attempt < 20 && rendererApprovals.length !== 2; attempt += 1) {
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.equal(rendererApprovals.length, 2);
  assert.notEqual(rendererApprovals[0].id, rendererApprovals[1].id);
  assert.equal(broker.getPendingCount(), 2);

  const testcaseApproval = rendererApprovals.find(item => item.toolName === "httprunner.run_testcase");
  const validateApproval = rendererApprovals.find(item => item.toolName === "httprunner.validate_testcase");
  assert.ok(testcaseApproval && validateApproval);
  assert.equal(broker.respond(validateApproval.id, "allowed-once"), true);
  assert.equal(broker.respond(testcaseApproval.id, "rejected"), true);
  assert.equal(broker.respond(validateApproval.id, "rejected"), false, "a settled approval cannot be changed");
  assert.deepEqual(await prompt, { finalResponse: "both approvals resolved" });
  assert.equal(child.outcomes.get("approval-a"), "rejected");
  assert.equal(child.outcomes.get("approval-b"), "allowed-once");
  assert.equal(broker.getPendingCount(), 0);
  await supervisor.close();
});

test("forwards an expired desktop approval as a rejection and blocks late authorization", async () => {
  const child = createFakeChild();
  let rendererApproval;
  const broker = createAgentApprovalBroker({
    sendToRenderer: approval => { rendererApproval = approval; },
    timeoutMs: 1000,
  });
  const supervisor = createAgentSidecarSupervisor({
    resolveNodeRuntime: async () => ({ executable: "/managed/node", version: "24.22.3" }),
    sidecarEntrypoint: "/app/sidecar.mjs",
    spawnImpl: () => child,
    onApprovalRequest: params => broker.request(params),
  });
  await supervisor.start({ workspace: "/workspace", dshHome: "/data/dsh", provider: "deepseek-official", model: "deepseek-v4-flash" });
  const prompt = supervisor.prompt("run the selected case", "session-timeout");
  for (let attempt = 0; attempt < 20 && !rendererApproval; attempt += 1) {
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.ok(rendererApproval);
  assert.deepEqual(await prompt, { finalResponse: "tool decision received" });
  assert.equal(child.approvalOutcome, "rejected");
  assert.equal(broker.respond(rendererApproval.id, "allowed-once"), false);
  assert.equal(broker.getPendingCount(), 0);
  await supervisor.close();
});
