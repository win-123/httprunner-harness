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
