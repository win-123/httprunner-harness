import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HarnessClient } from "@deepseek-ai/dsh-sdk-client";
import { createHarnessApprovalRequestHandler } from "../../../packages/engine-service/src/harness-approval-broker.mjs";

const fakeRuntime = `
import { createInterface } from "node:readline";

const pending = new Map();
let nextId = 0;
const send = frame => process.stdout.write(JSON.stringify(frame) + "\\n");
const reader = createInterface({ input: process.stdin, crlfDelay: Infinity });

reader.on("line", line => {
  let frame;
  try { frame = JSON.parse(line); } catch { return; }

  if (typeof frame.method === "string" && Object.hasOwn(frame, "id")) {
    if (frame.method === "initialize") {
      send({ jsonrpc: "2.0", id: frame.id, result: {
        serverInfo: { name: "approval-fixture", version: "1.0.0" }
      } });
    } else if (frame.method === "approval/test") {
      const id = "approval-" + (++nextId);
      pending.set(id, frame.id);
      send({ jsonrpc: "2.0", id, method: "approval/request", params: {
        sessionId: frame.params.sessionId,
        toolName: frame.params.toolName
      } });
    } else if (frame.method === "approval/hang" || frame.method === "approval/exit") {
      const id = "approval-" + (++nextId);
      pending.set(id, frame.id);
      send({ jsonrpc: "2.0", id, method: "approval/request", params: {
        sessionId: frame.params.sessionId,
        toolName: frame.params.toolName
      } });
      if (frame.method === "approval/exit") setTimeout(() => process.exit(17), 20);
    } else if (frame.method === "shutdown") {
      send({ jsonrpc: "2.0", id: frame.id, result: {} });
    } else {
      send({ jsonrpc: "2.0", id: frame.id, error: { code: -32601, message: "unsupported fixture method" } });
    }
    return;
  }

  if (!Object.hasOwn(frame, "id") || (!Object.hasOwn(frame, "result") && !Object.hasOwn(frame, "error"))) return;
  const parentId = pending.get(frame.id);
  if (parentId === undefined) return;
  pending.delete(frame.id);
  send(Object.hasOwn(frame, "error")
    ? { jsonrpc: "2.0", id: parentId, error: frame.error }
    : { jsonrpc: "2.0", id: parentId, result: frame.result });
});
`;

async function withSdkClient(requestApproval, run, clientOptions = {}) {
  const directory = await mkdtemp(join(tmpdir(), "httprunner-sdk-approval-"));
  const runtimePath = join(directory, "fake-dsh.mjs");
  const client = new HarnessClient({
    dshBin: runtimePath,
    profile: "sdk",
    dshHome: join(directory, "dsh-home"),
    processCwd: directory,
    initializeTimeoutMs: 2_000,
    requestTimeoutMs: clientOptions.requestTimeoutMs ?? 2_000,
    shutdownTimeoutMs: 500,
    disposeEofGraceMs: 100,
    disposeGraceMs: 500
  });

  try {
    await writeFile(runtimePath, fakeRuntime, "utf8");
    client.start();
    client.onRequest(createHarnessApprovalRequestHandler({ requestApproval }));
    await client.initialize({
      cwd: directory,
      provider: "deepseek-official",
      model: "deepseek-v4-flash",
      approvalRequests: true
    });
    return await run(client);
  } finally {
    await client.close();
    await rm(directory, { recursive: true, force: true });
  }
}

test("the real SDK client transports allowed-once, rejected, and cancelled approval outcomes", async () => {
  for (const [decision, expected] of [
    [true, "allowed-once"],
    [false, "rejected"],
    ["cancelled", "cancelled"]
  ]) {
    await withSdkClient(async () => decision, async client => {
      const result = await client.request("approval/test", {
        sessionId: "sdk-approval-session",
        toolName: "httprunner.run_testcase"
      });
      assert.deepEqual(result, { outcome: expected });
    });
  }
});

test("the real SDK client returns host approval callback failures as protocol errors", async () => {
  await withSdkClient(async () => {
    throw new Error("host approval UI unavailable");
  }, async client => {
    await assert.rejects(
      client.request("approval/test", {
        sessionId: "sdk-approval-error-session",
        toolName: "httprunner.run_testcase"
      }),
      /host approval UI unavailable/
    );
  });
});

test("the real SDK client keeps concurrent approval decisions correlated to their requests", async () => {
  await withSdkClient(async approval => approval.toolName === "httprunner.allow" , async client => {
    const [allowed, rejected] = await Promise.all([
      client.request("approval/test", {
        sessionId: "parallel-allow-session",
        toolName: "httprunner.allow"
      }),
      client.request("approval/test", {
        sessionId: "parallel-reject-session",
        toolName: "httprunner.reject"
      })
    ]);
    assert.deepEqual(allowed, { outcome: "allowed-once" });
    assert.deepEqual(rejected, { outcome: "rejected" });
  });
});

test("the real SDK client fails closed when the runtime transport exits during approval", async () => {
  await withSdkClient(() => new Promise(() => {}), async client => {
    const request = client.request("approval/exit", {
      sessionId: "sdk-transport-loss-session",
      toolName: "httprunner.run_testcase"
    });
    await assert.rejects(request, /closed|exited|transport|process/i);
  });
});

test("the real SDK client times out unanswered approval requests without granting them", async () => {
  await withSdkClient(() => new Promise(() => {}), async client => {
    await assert.rejects(
      client.request("approval/hang", {
        sessionId: "sdk-timeout-session",
        toolName: "httprunner.run_testcase"
      }),
      /timed out|timeout/i
    );
  }, { requestTimeoutMs: 150 });
});

test("the real SDK approval protocol gates native plugin_manager operations as one-shot control actions", async () => {
  const requests = [];
  await withSdkClient(async approval => {
    requests.push(approval);
    return approval.toolName === "plugin_manager";
  }, async client => {
    const allowed = await client.request("approval/test", {
      sessionId: "plugin-manager-approval-session",
      toolName: "plugin_manager"
    });
    assert.deepEqual(allowed, { outcome: "allowed-once" });
  });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].toolName, "plugin_manager");
  assert.equal(requests[0].risk, "control");
  assert.equal(requests[0].sessionId, "plugin-manager-approval-session");

  await withSdkClient(async approval => {
    assert.equal(approval.toolName, "plugin_manager");
    return false;
  }, async client => {
    const rejected = await client.request("approval/test", {
      sessionId: "plugin-manager-rejection-session",
      toolName: "plugin_manager"
    });
    assert.deepEqual(rejected, { outcome: "rejected" });
  });
});
